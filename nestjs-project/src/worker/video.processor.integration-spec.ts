import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Queue } from 'bullmq';
import { DataSource, type Repository } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { TransientMediaError } from '../media/media.errors';
import { MediaService } from '../media/media.service';
import {
  VIDEO_PROCESS_ATTEMPTS,
  VIDEO_PROCESSING_QUEUE,
} from '../queue/queue.constants';
import { VideoProcessingProducer } from '../queue/video-processing.producer';
import { StorageService } from '../storage/storage.service';
import { cleanAllTables } from '../test/create-test-data-source';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { generatePublicId } from '../videos/public-id.util';
import { VideosService } from '../videos/videos.service';
import {
  ATTEMPTS_EXHAUSTED_REASON,
  NO_VIDEO_STREAM_REASON,
} from './video.processor';
import { WorkerModule } from './worker.module';

const execFileAsync = promisify(execFile);
const SIGNED_URL_IN_ERROR =
  'http://minio:9000/streamtube-media-test/videos/x/original?X-Amz-Signature=secret';

/** Real media service whose next `failures` calls to `probe` fail transiently. */
class ControllableMediaService extends MediaService {
  failures = 0;
  probeCalls = 0;

  override probe(url: string) {
    this.probeCalls += 1;
    if (this.failures > 0) {
      this.failures -= 1;
      return Promise.reject(
        new TransientMediaError(
          `ffprobe failed: ${SIGNED_URL_IN_ERROR}: Connection reset`,
        ),
      );
    }
    return super.probe(url);
  }
}

async function generateFixture(
  directory: string,
  filename: string,
  ffmpegArgs: string[],
): Promise<Buffer> {
  const path = join(directory, filename);
  await execFileAsync('ffmpeg', ['-v', 'error', '-y', ...ffmpegArgs, path]);
  return readFile(path);
}

async function waitFor<T>(
  read: () => Promise<T | undefined | null | false>,
  description: string,
  timeoutMs = 20000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${description}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

describe('VideoProcessor (integration, real DB, MinIO, Redis and ffmpeg)', () => {
  let module: TestingModule;
  let storage: StorageService;
  let videosService: VideosService;
  let producer: VideoProcessingProducer;
  let media: ControllableMediaService;
  let queue: Queue;
  let dataSource: DataSource;
  let videos: Repository<Video>;
  let channel: Channel;
  let workDir: string;
  let mp4: Buffer;
  let audioOnly: Buffer;
  const notMedia = Buffer.from('this is not a video\n');

  beforeAll(async () => {
    module = await Test.createTestingModule({ imports: [WorkerModule] })
      .overrideProvider(MediaService)
      .useClass(ControllableMediaService)
      .compile();
    await module.init();
    storage = module.get(StorageService);
    videosService = module.get(VideosService);
    producer = module.get(VideoProcessingProducer);
    media = module.get<ControllableMediaService>(MediaService);
    queue = module.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    dataSource = module.get(DataSource);
    videos = dataSource.getRepository(Video);

    workDir = await mkdtemp(join(tmpdir(), 'processor-spec-'));
    mp4 = await generateFixture(workDir, 'video.mp4', [
      '-f',
      'lavfi',
      '-i',
      'testsrc=duration=2:size=320x240:rate=25',
      '-f',
      'lavfi',
      '-i',
      'sine=duration=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
    ]);
    audioOnly = await generateFixture(workDir, 'audio.m4a', [
      '-f',
      'lavfi',
      '-i',
      'sine=duration=2',
      '-c:a',
      'aac',
    ]);
  }, 60000);

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await storage.deletePrefix('videos/');
    await rm(workDir, { recursive: true, force: true });
    await module.close();
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    media.failures = 0;
    media.probeCalls = 0;
    await queue.obliterate({ force: true });
    await cleanAllTables(dataSource);
    await storage.deletePrefix('videos/');
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'uploader@example.com', password: 'hashed' });
    channel = await dataSource
      .getRepository(Channel)
      .save({ name: 'Uploader', nickname: 'uploader', user_id: user.id });
  });

  /** A video in `status` whose original (`body`) is already in storage. */
  async function createVideo(
    status: VideoStatus,
    body: Buffer = mp4,
  ): Promise<Video> {
    const video = await videos.save(
      videos.create({
        public_id: generatePublicId(),
        channel_id: channel.id,
        title: 'aula',
        status,
        original_filename: 'aula.mp4',
        size_bytes: body.length,
        mime_type: 'video/mp4',
        storage_key: 'unset',
      }),
    );
    video.storage_key = `videos/${video.id}/original`;
    await videos.update(video.id, { storage_key: video.storage_key });
    await storage.putObject(video.storage_key, body, 'video/mp4');
    return video;
  }

  const reload = (id: string) => videos.findOneByOrFail({ id });

  const waitForStatus = (id: string, ...wanted: VideoStatus[]) =>
    waitFor(
      async () => {
        const video = await reload(id);
        return wanted.includes(video.status) ? video : null;
      },
      `video ${id} to become ${wanted.join(' or ')}`,
    );

  const waitForJobToFinish = (id: string) =>
    waitFor(async () => {
      const job = await queue.getJob(id);
      return job?.finishedOn ? job : null;
    }, `job ${id} to finish`);

  describe('a valid video', () => {
    it('should become ready with duration, metadata and a stored JPEG thumbnail', async () => {
      const video = await createVideo(VideoStatus.Processing);

      await producer.enqueue(video.id);
      const ready = await waitForStatus(video.id, VideoStatus.Ready);

      expect(ready.duration).toBeCloseTo(2, 0);
      expect(ready.metadata).toMatchObject({
        width: 320,
        height: 240,
        video_codec: 'h264',
      });
      expect(ready.thumbnail_key).toBe(`videos/${video.id}/thumbnail.jpg`);
      expect(ready.failure_reason).toBeNull();

      const url = await storage.presignInternalGetObject(
        ready.thumbnail_key!,
        60,
      );
      const thumbnail = Buffer.from(await (await fetch(url)).arrayBuffer());
      expect(
        thumbnail.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
      ).toBe(true);
    });

    it('should leave the original object untouched', async () => {
      const video = await createVideo(VideoStatus.Processing);

      await producer.enqueue(video.id);
      await waitForStatus(video.id, VideoStatus.Ready);

      await expect(storage.headObject(video.storage_key)).resolves.toEqual({
        contentLength: mp4.length,
      });
    });
  });

  describe('a file without a video stream', () => {
    it.each([
      ['audio-only', () => audioOnly],
      ['not media at all', () => notMedia],
    ])(
      'should fail after a single attempt with a curated reason when it is %s',
      async (_name, body) => {
        const video = await createVideo(VideoStatus.Processing, body());

        await producer.enqueue(video.id);
        const failed = await waitForStatus(video.id, VideoStatus.Failed);

        expect(failed.failure_reason).toBe(NO_VIDEO_STREAM_REASON);
        expect(failed.thumbnail_key).toBeNull();
        expect(failed.duration).toBeNull();
        const job = (await queue.getJob(video.id))!;
        expect(job.attemptsMade).toBe(1);
        expect(media.probeCalls).toBe(1);
        // Nothing sensitive reaches the row or the job kept in Redis.
        for (const text of [failed.failure_reason!, job.failedReason]) {
          expect(text).not.toMatch(/https?:|minio|X-Amz|ffprobe|ffmpeg/i);
        }
      },
    );
  });

  describe('transient failures', () => {
    it('should retry a single failure and end ready without ever failing', async () => {
      const markFailed = jest.spyOn(videosService, 'markFailed');
      media.failures = 1;
      const video = await createVideo(VideoStatus.Processing);

      await producer.enqueue(video.id);
      const ready = await waitForStatus(video.id, VideoStatus.Ready);

      expect(ready.failure_reason).toBeNull();
      expect(media.probeCalls).toBe(2);
      expect(markFailed).not.toHaveBeenCalled();
      // `attemptsMade` counts the failed attempt and the successful one.
      expect((await waitForJobToFinish(video.id)).attemptsMade).toBe(2);
    });

    it('should fail with a curated reason once every attempt is spent', async () => {
      media.failures = VIDEO_PROCESS_ATTEMPTS;
      const video = await createVideo(VideoStatus.Processing);

      await producer.enqueue(video.id);
      const failed = await waitForStatus(video.id, VideoStatus.Failed);

      expect(failed.failure_reason).toBe(ATTEMPTS_EXHAUSTED_REASON);
      expect(media.probeCalls).toBe(VIDEO_PROCESS_ATTEMPTS);
      const job = (await queue.getJob(video.id))!;
      expect(job.attemptsMade).toBe(VIDEO_PROCESS_ATTEMPTS);
      // The signed URL of the underlying error is redacted in the job too.
      expect(job.failedReason).toContain('Connection reset');
      expect(job.failedReason).not.toMatch(/https?:|X-Amz/);
    });
  });

  describe('redelivery', () => {
    it.each([VideoStatus.Ready, VideoStatus.Failed, VideoStatus.Draft])(
      'should finish a job for a %s video without changing the row',
      async (status) => {
        const video = await createVideo(status);
        const before = await reload(video.id);

        await producer.enqueue(video.id);
        const job = await waitForJobToFinish(video.id);

        expect(await job.isCompleted()).toBe(true);
        expect(await reload(video.id)).toEqual(before);
        expect(media.probeCalls).toBe(0);
      },
    );

    it('should finish a job whose video no longer exists', async () => {
      const video = await createVideo(VideoStatus.Processing);
      await videos.delete({ id: video.id });

      await producer.enqueue(video.id);
      const job = await waitForJobToFinish(video.id);

      expect(await job.isCompleted()).toBe(true);
      expect(media.probeCalls).toBe(0);
    });
  });
});
