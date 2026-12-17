import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import {
  InvalidVideoStatusException,
  UploadIncompleteException,
  VideoNotFoundException,
  VideoNotReadyException,
} from '../common/exceptions/domain.exception';
import {
  VIDEO_PROCESS_JOB,
  VIDEO_PROCESSING_QUEUE,
} from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { VideosModule } from './videos.module';
import { VideosService } from './videos.service';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const MIB = 1024 * 1024;

describe('VideosService (integration, real DB and MinIO)', () => {
  let module: TestingModule;
  let service: VideosService;
  let storage: StorageService;
  let queue: Queue;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let user: User;
  let channel: Channel;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        VideosModule,
      ],
    }).compile();
    await module.init();
    service = module.get(VideosService);
    storage = module.get(StorageService);
    queue = module.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await storage.deletePrefix('videos/');
    await module.close();
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    await cleanAllTables(dataSource);
    await storage.deletePrefix('videos/');
    await queue.obliterate({ force: true });
    user = await dataSource
      .getRepository(User)
      .save({ email: 'uploader@example.com', password: 'hashed' });
    channel = await dataSource
      .getRepository(Channel)
      .save({ name: 'Uploader', nickname: 'uploader', user_id: user.id });
  });

  describe('initiate', () => {
    const dto = {
      filename: 'aula.mp4',
      size: 12 * MIB,
      content_type: 'video/mp4',
    };

    it('should persist the draft with its upload id and open the multipart upload', async () => {
      const result = await service.initiate(user.id, dto);

      const video = await videoRepository.findOneByOrFail({
        public_id: result.public_id,
      });
      expect(video).toMatchObject({
        status: VideoStatus.Draft,
        title: 'aula',
        original_filename: 'aula.mp4',
        size_bytes: dto.size,
        mime_type: 'video/mp4',
        channel_id: channel.id,
        storage_key: `videos/${video.id}/original`,
      });
      expect(video.upload_id).toBeTruthy();
      // The multipart upload is open in storage: listing its parts succeeds.
      await expect(
        storage.listParts(video.storage_key, video.upload_id!),
      ).resolves.toEqual([]);
    });

    it('should return a part plan with one URL per part', async () => {
      const result = await service.initiate(user.id, dto);

      expect(result.part_size).toBe(5 * MIB);
      expect(result.part_count).toBe(3);
      expect(result.parts.map((p) => p.part_number)).toEqual([1, 2, 3]);
      expect(new Set(result.parts.map((p) => p.url)).size).toBe(3);
      for (const { url } of result.parts) {
        expect(new URL(url).searchParams.get('uploadId')).toBeTruthy();
      }
    });

    it('should leave no draft behind when the storage call fails', async () => {
      jest
        .spyOn(storage, 'createMultipartUpload')
        .mockRejectedValue(new Error('S3 down'));

      await expect(service.initiate(user.id, dto)).rejects.toThrow('S3 down');

      expect(await videoRepository.count()).toBe(0);
    });

    it('should abort the multipart upload and remove the draft when presigning fails', async () => {
      const createSpy = jest.spyOn(storage, 'createMultipartUpload');
      jest
        .spyOn(storage, 'presignUploadPart')
        .mockRejectedValue(new Error('sign failed'));

      await expect(service.initiate(user.id, dto)).rejects.toThrow(
        'sign failed',
      );

      expect(await videoRepository.count()).toBe(0);
      const uploadId = await (createSpy.mock.results[0]
        .value as Promise<string>);
      const key = createSpy.mock.calls[0][0];
      await expect(storage.listParts(key, uploadId)).rejects.toMatchObject({
        name: 'NoSuchUpload',
      });
    });
  });

  describe('complete', () => {
    const SIZE = 12 * MIB;
    const PART_SIZES = [5 * MIB, 5 * MIB, 2 * MIB];

    /** Starts an upload and PUTs the given parts (1-based numbers) to storage. */
    async function startUpload(
      partNumbers: number[] = [1, 2, 3],
      size = SIZE,
    ): Promise<{ publicId: string; urls: Map<number, string> }> {
      const initiated = await service.initiate(user.id, {
        filename: 'aula.mp4',
        size,
        content_type: 'video/mp4',
      });
      const urls = new Map(initiated.parts.map((p) => [p.part_number, p.url]));
      for (const partNumber of partNumbers) {
        await putPart(urls.get(partNumber)!, PART_SIZES[partNumber - 1]);
      }
      return { publicId: initiated.public_id, urls };
    }

    async function putPart(url: string, bytes: number): Promise<void> {
      const res = await fetch(url, {
        method: 'PUT',
        body: new Uint8Array(bytes),
      });
      await res.arrayBuffer();
      expect(res.status).toBe(200);
    }

    async function loadVideo(publicId: string): Promise<Video> {
      return videoRepository.findOneByOrFail({ public_id: publicId });
    }

    it('should assemble the final object, flip to processing and enqueue one job', async () => {
      const { publicId } = await startUpload();

      const result = await service.complete(user.id, publicId);

      expect(result).toEqual({ public_id: publicId, status: 'processing' });
      const video = await loadVideo(publicId);
      expect(video.status).toBe(VideoStatus.Processing);
      await expect(storage.headObject(video.storage_key)).resolves.toEqual({
        contentLength: SIZE,
      });
      const jobs = await queue.getJobs(['waiting', 'delayed', 'active']);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({
        id: video.id,
        name: VIDEO_PROCESS_JOB,
        data: { videoId: video.id },
      });
    });

    it('should keep a single job when called repeatedly', async () => {
      const { publicId } = await startUpload();

      await service.complete(user.id, publicId);
      const again = await service.complete(user.id, publicId);

      expect(again.status).toBe('processing');
      expect(
        await queue.getJobs(['waiting', 'delayed', 'active']),
      ).toHaveLength(1);
    });

    it('should re-enqueue a processing video whose job is gone', async () => {
      const { publicId } = await startUpload();
      await service.complete(user.id, publicId);
      await queue.obliterate({ force: true });

      await service.complete(user.id, publicId);

      expect(
        await queue.getJobs(['waiting', 'delayed', 'active']),
      ).toHaveLength(1);
    });

    it('should reject a missing part, keep the draft open and succeed once the part is sent', async () => {
      const { publicId, urls } = await startUpload([1, 2]);

      await expect(service.complete(user.id, publicId)).rejects.toBeInstanceOf(
        UploadIncompleteException,
      );
      expect((await loadVideo(publicId)).status).toBe(VideoStatus.Draft);
      expect(await queue.getJobs(['waiting', 'delayed', 'active'])).toEqual([]);

      await putPart(urls.get(3)!, PART_SIZES[2]);
      const result = await service.complete(user.id, publicId);

      expect(result.status).toBe('processing');
    });

    it('should reject a part of the wrong size without completing the upload', async () => {
      const initiated = await service.initiate(user.id, {
        filename: 'aula.mp4',
        size: SIZE,
        content_type: 'video/mp4',
      });
      const [first, second, third] = initiated.parts;
      await putPart(first.url, 5 * MIB);
      await putPart(second.url, 4 * MIB);
      await putPart(third.url, 2 * MIB);

      await expect(
        service.complete(user.id, initiated.public_id),
      ).rejects.toBeInstanceOf(UploadIncompleteException);

      const video = await loadVideo(initiated.public_id);
      expect(video.status).toBe(VideoStatus.Draft);
      await expect(
        storage.listParts(video.storage_key, video.upload_id!),
      ).resolves.toHaveLength(3);
    });

    it('should remove the object and the draft when the final size differs from the declared one', async () => {
      const { publicId } = await startUpload();
      const video = await loadVideo(publicId);
      jest
        .spyOn(storage, 'headObject')
        .mockResolvedValue({ contentLength: SIZE - 1 });

      await expect(service.complete(user.id, publicId)).rejects.toBeInstanceOf(
        UploadIncompleteException,
      );

      expect(await videoRepository.count()).toBe(0);
      jest.restoreAllMocks();
      await expect(storage.headObject(video.storage_key)).rejects.toMatchObject(
        { name: 'NotFound' },
      );
      expect(await queue.getJobs(['waiting', 'delayed', 'active'])).toEqual([]);
    });

    it.each([VideoStatus.Ready, VideoStatus.Failed])(
      'should refuse a %s video',
      async (status) => {
        const { publicId } = await startUpload([]);
        await videoRepository.update({ public_id: publicId }, { status });

        await expect(
          service.complete(user.id, publicId),
        ).rejects.toBeInstanceOf(InvalidVideoStatusException);
        expect((await loadVideo(publicId)).status).toBe(status);
      },
    );

    it('should answer as not found to another user and to an unknown public id', async () => {
      const { publicId } = await startUpload([]);
      const other = await dataSource
        .getRepository(User)
        .save({ email: 'other@example.com', password: 'hashed' });
      await dataSource
        .getRepository(Channel)
        .save({ name: 'Other', nickname: 'other', user_id: other.id });

      await expect(service.complete(other.id, publicId)).rejects.toBeInstanceOf(
        VideoNotFoundException,
      );
      await expect(
        service.complete(user.id, 'AAAAAAAAAAA'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      expect((await loadVideo(publicId)).status).toBe(VideoStatus.Draft);
    });
  });

  describe('cancelUpload', () => {
    async function startUpload(): Promise<{
      publicId: string;
      partUrls: string[];
    }> {
      const initiated = await service.initiate(user.id, {
        filename: 'aula.mp4',
        size: 12 * MIB,
        content_type: 'video/mp4',
      });
      // Parts 1 and 2 are stored; part 3 is still to be sent.
      for (const { url } of initiated.parts.slice(0, 2)) {
        const res = await fetch(url, {
          method: 'PUT',
          body: new Uint8Array(5 * MIB),
        });
        await res.arrayBuffer();
        expect(res.status).toBe(200);
      }
      return {
        publicId: initiated.public_id,
        partUrls: initiated.parts.map((p) => p.url),
      };
    }

    it('should abort the multipart upload, leave no objects and remove the row', async () => {
      const { publicId, partUrls } = await startUpload();
      const video = await videoRepository.findOneByOrFail({
        public_id: publicId,
      });

      await service.cancelUpload(user.id, publicId);

      expect(await videoRepository.count()).toBe(0);
      await expect(
        storage.listParts(video.storage_key, video.upload_id!),
      ).rejects.toMatchObject({ name: 'NoSuchUpload' });
      const lateUpload = await fetch(partUrls[2], {
        method: 'PUT',
        body: new Uint8Array(2 * MIB),
      });
      await lateUpload.arrayBuffer();
      expect(lateUpload.status).toBe(404);
    });

    it('should delete objects already stored under the video prefix', async () => {
      const { publicId } = await startUpload();
      const video = await videoRepository.findOneByOrFail({
        public_id: publicId,
      });
      await storage.putObject(
        `videos/${video.id}/thumbnail.jpg`,
        Buffer.from('x'),
        'image/jpeg',
      );

      await service.cancelUpload(user.id, publicId);

      await expect(
        storage.headObject(`videos/${video.id}/thumbnail.jpg`),
      ).rejects.toMatchObject({ name: 'NotFound' });
    });

    it.each([VideoStatus.Processing, VideoStatus.Ready, VideoStatus.Failed])(
      'should refuse a %s video and leave it intact',
      async (status) => {
        const { publicId } = await startUpload();
        await videoRepository.update({ public_id: publicId }, { status });

        await expect(
          service.cancelUpload(user.id, publicId),
        ).rejects.toBeInstanceOf(InvalidVideoStatusException);

        const video = await videoRepository.findOneByOrFail({
          public_id: publicId,
        });
        expect(video.status).toBe(status);
        await expect(
          storage.listParts(video.storage_key, video.upload_id!),
        ).resolves.toHaveLength(2);
      },
    );

    it('should answer as not found to another user and keep the upload open', async () => {
      const { publicId } = await startUpload();
      const other = await dataSource
        .getRepository(User)
        .save({ email: 'other@example.com', password: 'hashed' });
      await dataSource
        .getRepository(Channel)
        .save({ name: 'Other', nickname: 'other', user_id: other.id });

      await expect(
        service.cancelUpload(other.id, publicId),
      ).rejects.toBeInstanceOf(VideoNotFoundException);

      const video = await videoRepository.findOneByOrFail({
        public_id: publicId,
      });
      expect(video.status).toBe(VideoStatus.Draft);
      await expect(
        storage.listParts(video.storage_key, video.upload_id!),
      ).resolves.toHaveLength(2);
    });
  });

  describe('read and media URLs', () => {
    const FILE_BYTES = 6000;
    const FILENAME = 'aula ção.mp4';

    /** A `ready` video whose original is a real object of FILE_BYTES bytes. */
    async function createReadyVideo(): Promise<Video> {
      const initiated = await service.initiate(user.id, {
        filename: FILENAME,
        size: FILE_BYTES,
        content_type: 'video/mp4',
      });
      const put = await fetch(initiated.parts[0].url, {
        method: 'PUT',
        body: new Uint8Array(FILE_BYTES),
      });
      await put.arrayBuffer();
      expect(put.status).toBe(200);

      const video = await videoRepository.findOneByOrFail({
        public_id: initiated.public_id,
      });
      const parts = await storage.listParts(
        video.storage_key,
        video.upload_id!,
      );
      await storage.completeMultipartUpload(
        video.storage_key,
        video.upload_id!,
        parts,
      );
      await videoRepository.update(video.id, { status: VideoStatus.Ready });
      return videoRepository.findOneByOrFail({ id: video.id });
    }

    it('should return the video with its processing state', async () => {
      const initiated = await service.initiate(user.id, {
        filename: FILENAME,
        size: FILE_BYTES,
        content_type: 'video/mp4',
      });

      const result = await service.getVideo(user.id, initiated.public_id);

      expect(result).toMatchObject({
        public_id: initiated.public_id,
        title: 'aula ção',
        status: 'draft',
        size_bytes: FILE_BYTES,
        duration: null,
        metadata: null,
      });
      expect(new Date(result.created_at).toISOString()).toBe(result.created_at);
    });

    it('should sign a stream URL for the public endpoint that serves byte ranges with 206', async () => {
      const video = await createReadyVideo();

      const { url, expires_at } = await service.getStreamUrl(
        user.id,
        video.public_id,
      );

      expect(new URL(url).origin).toBe(
        new URL(process.env.S3_PUBLIC_ENDPOINT!).origin,
      );
      expect(new Date(expires_at).getTime()).toBeGreaterThan(Date.now());
      const res = await fetch(url, { headers: { Range: 'bytes=0-1023' } });
      const body = await res.arrayBuffer();
      expect(res.status).toBe(206);
      expect(body.byteLength).toBe(1024);
    });

    it('should sign a download URL that answers an attachment named after the original file', async () => {
      const video = await createReadyVideo();

      const { url, expires_at } = await service.getDownloadUrl(
        user.id,
        video.public_id,
      );

      expect(new Date(expires_at).getTime()).toBeGreaterThan(Date.now());
      const res = await fetch(url);
      const body = await res.arrayBuffer();
      expect(res.status).toBe(200);
      const disposition = res.headers.get('content-disposition')!;
      expect(disposition).toContain('attachment');
      expect(disposition).toContain(
        "filename*=UTF-8''aula%20%C3%A7%C3%A3o.mp4",
      );
      expect(body.byteLength).toBe(FILE_BYTES);
    });

    it('should not force a download on the stream URL', async () => {
      const video = await createReadyVideo();

      const { url } = await service.getStreamUrl(user.id, video.public_id);
      const res = await fetch(url, { headers: { Range: 'bytes=0-9' } });
      await res.arrayBuffer();

      expect(res.headers.get('content-disposition')).toBeNull();
    });

    it.each([VideoStatus.Draft, VideoStatus.Processing, VideoStatus.Failed])(
      'should refuse both media URLs while the video is %s',
      async (status) => {
        const video = await createReadyVideo();
        await videoRepository.update(video.id, { status });

        await expect(
          service.getStreamUrl(user.id, video.public_id),
        ).rejects.toBeInstanceOf(VideoNotReadyException);
        await expect(
          service.getDownloadUrl(user.id, video.public_id),
        ).rejects.toBeInstanceOf(VideoNotReadyException);
      },
    );

    it('should answer as not found to another user on all three reads', async () => {
      const video = await createReadyVideo();
      const other = await dataSource
        .getRepository(User)
        .save({ email: 'other@example.com', password: 'hashed' });
      await dataSource
        .getRepository(Channel)
        .save({ name: 'Other', nickname: 'other', user_id: other.id });

      // Lazy calls: eager promises would reject unobserved while earlier ones are awaited.
      const reads = [
        () => service.getVideo(other.id, video.public_id),
        () => service.getStreamUrl(other.id, video.public_id),
        () => service.getDownloadUrl(other.id, video.public_id),
      ];
      for (const read of reads) {
        await expect(read()).rejects.toBeInstanceOf(VideoNotFoundException);
      }
    });
  });

  describe('findById and terminal transitions', () => {
    const result = {
      duration: 12.5,
      metadata: {
        width: 320,
        height: 240,
        video_codec: 'h264',
        container_format: 'mov,mp4,m4a,3gp,3g2,mj2',
        bitrate: 128000,
      },
      thumbnailKey: 'videos/x/thumbnail.jpg',
    };

    async function videoIn(status: VideoStatus): Promise<Video> {
      const initiated = await service.initiate(user.id, {
        filename: 'aula.mp4',
        size: 12 * MIB,
        content_type: 'video/mp4',
      });
      const video = await videoRepository.findOneByOrFail({
        public_id: initiated.public_id,
      });
      await videoRepository.update(video.id, { status });
      return videoRepository.findOneByOrFail({ id: video.id });
    }

    const reload = (id: string) => videoRepository.findOneByOrFail({ id });

    describe('findById', () => {
      it('should return the video by its internal id', async () => {
        const video = await videoIn(VideoStatus.Processing);

        const found = await service.findById(video.id);

        expect(found).toMatchObject({
          id: video.id,
          public_id: video.public_id,
        });
      });

      it('should return null for an id that does not exist', async () => {
        await expect(
          service.findById('00000000-0000-4000-8000-000000000000'),
        ).resolves.toBeNull();
      });
    });

    describe('markReady', () => {
      it('should persist status, duration, metadata and thumbnail key from processing', async () => {
        const video = await videoIn(VideoStatus.Processing);

        const changed = await service.markReady(video.id, result);

        expect(changed).toBe(true);
        expect(await reload(video.id)).toMatchObject({
          status: VideoStatus.Ready,
          duration: 12.5,
          metadata: result.metadata,
          thumbnail_key: 'videos/x/thumbnail.jpg',
          failure_reason: null,
        });
      });

      it('should move updated_at forward', async () => {
        const video = await videoIn(VideoStatus.Processing);

        await service.markReady(video.id, result);

        expect((await reload(video.id)).updated_at.getTime()).toBeGreaterThan(
          video.updated_at.getTime(),
        );
      });

      it('should accept a null duration when the container declares none', async () => {
        const video = await videoIn(VideoStatus.Processing);

        await service.markReady(video.id, { ...result, duration: null });

        expect(await reload(video.id)).toMatchObject({
          status: VideoStatus.Ready,
          duration: null,
        });
      });

      it.each([VideoStatus.Draft, VideoStatus.Ready, VideoStatus.Failed])(
        'should leave a %s video untouched and report that nothing changed',
        async (status) => {
          const video = await videoIn(status);

          const changed = await service.markReady(video.id, result);

          expect(changed).toBe(false);
          expect(await reload(video.id)).toMatchObject({
            status,
            duration: null,
            metadata: null,
            thumbnail_key: null,
          });
        },
      );

      it('should report that nothing changed for an unknown id', async () => {
        await expect(
          service.markReady('00000000-0000-4000-8000-000000000000', result),
        ).resolves.toBe(false);
      });
    });

    describe('markFailed', () => {
      it('should persist status and failure reason from processing', async () => {
        const video = await videoIn(VideoStatus.Processing);

        const changed = await service.markFailed(video.id, 'No video stream');

        expect(changed).toBe(true);
        expect(await reload(video.id)).toMatchObject({
          status: VideoStatus.Failed,
          failure_reason: 'No video stream',
          duration: null,
          thumbnail_key: null,
        });
      });

      it.each([VideoStatus.Draft, VideoStatus.Ready, VideoStatus.Failed])(
        'should leave a %s video untouched and report that nothing changed',
        async (status) => {
          const video = await videoIn(status);

          const changed = await service.markFailed(video.id, 'late failure');

          expect(changed).toBe(false);
          expect(await reload(video.id)).toMatchObject({
            status,
            failure_reason: null,
          });
        },
      );
    });

    it('should let exactly one of two racing terminal transitions win', async () => {
      const video = await videoIn(VideoStatus.Processing);

      const [ready, failed] = await Promise.all([
        service.markReady(video.id, result),
        service.markFailed(video.id, 'racing failure'),
      ]);

      expect([ready, failed].filter(Boolean)).toHaveLength(1);
      const row = await reload(video.id);
      expect(row.status).toBe(ready ? VideoStatus.Ready : VideoStatus.Failed);
      // The loser wrote none of its fields.
      if (ready) expect(row.failure_reason).toBeNull();
      else expect(row.thumbnail_key).toBeNull();
    });

    it('should keep a ready video ready when a failure arrives later', async () => {
      const video = await videoIn(VideoStatus.Processing);
      await service.markReady(video.id, result);

      await expect(service.markFailed(video.id, 'late')).resolves.toBe(false);

      expect(await reload(video.id)).toMatchObject({
        status: VideoStatus.Ready,
        failure_reason: null,
        thumbnail_key: 'videos/x/thumbnail.jpg',
      });
    });
  });
});
