import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import {
  InvalidVideoStatusException,
  UploadIncompleteException,
  VideoNotFoundException,
} from '../common/exceptions/domain.exception';
import videosConfig from '../config/videos.config';
import { VideoProcessingProducer } from '../queue/video-processing.producer';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from './entities/video.entity';
import { VideosService } from './videos.service';

const USER_ID = 'user-1';
const CHANNEL_ID = 'channel-1';
const PART_SIZE = 5 * 1024 * 1024;

function uniqueViolation(column: string): QueryFailedError {
  const error = new QueryFailedError('INSERT', [], new Error('duplicate'));
  Object.assign(error, {
    code: '23505',
    detail: `Key (${column})=(x) already exists.`,
  });
  return error;
}

describe('VideosService.initiate', () => {
  let service: VideosService;
  const repository = {
    create: jest.fn((data: Partial<Video>) => data as Video),
    save: jest.fn((video: Video) => Promise.resolve(video)),
    update: jest.fn(),
    delete: jest.fn(),
  };
  const storage = {
    createMultipartUpload: jest.fn(),
    abortMultipartUpload: jest.fn(),
    presignUploadPart: jest.fn(),
  };
  const channels = { findByUserId: jest.fn() };

  const dto = {
    filename: 'aula.mp4',
    size: 12 * 1024 * 1024,
    content_type: 'video/mp4',
  };

  beforeEach(async () => {
    jest.resetAllMocks();
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    repository.create.mockImplementation((data) => data as Video);
    repository.save.mockImplementation((video: Video) =>
      Promise.resolve(video),
    );
    repository.update.mockResolvedValue(undefined);
    repository.delete.mockResolvedValue(undefined);
    channels.findByUserId.mockResolvedValue({ id: CHANNEL_ID });
    storage.createMultipartUpload.mockResolvedValue('upload-1');
    storage.abortMultipartUpload.mockResolvedValue(undefined);
    storage.presignUploadPart.mockImplementation(
      (_key: string, _uploadId: string, partNumber: number) =>
        Promise.resolve(`https://storage.test/part-${partNumber}`),
    );

    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: ChannelsService, useValue: channels },
        { provide: StorageService, useValue: storage },
        { provide: VideoProcessingProducer, useValue: { enqueue: jest.fn() } },
        {
          provide: videosConfig.KEY,
          useValue: {
            ...videosConfig(),
            uploadPartSize: PART_SIZE,
            partUrlTtlSeconds: 600,
          },
        },
      ],
    }).compile();
    service = module.get(VideosService);
  });

  describe('title derivation', () => {
    it.each([
      ['aula.mp4', 'aula'],
      ['my.holiday.video.mkv', 'my.holiday.video'],
      ['sem-extensao', 'sem-extensao'],
      ['.mp4', '.mp4'],
      ['trailing.', 'trailing'],
    ])('should title %s as %s', async (filename, title) => {
      await service.initiate(USER_ID, { ...dto, filename });

      expect(repository.save).toHaveBeenCalledWith(
        expect.objectContaining({ title, original_filename: filename }),
      );
    });
  });

  it('should save a draft in the channel of the user with the storage key of its id', async () => {
    await service.initiate(USER_ID, dto);

    const saved = repository.save.mock.calls[0][0];
    expect(channels.findByUserId).toHaveBeenCalledWith(USER_ID);
    expect(saved).toMatchObject({
      channel_id: CHANNEL_ID,
      status: VideoStatus.Draft,
      size_bytes: dto.size,
      mime_type: 'video/mp4',
    });
    expect(saved.public_id).toMatch(/^[A-Za-z0-9_-]{11}$/);
    expect(saved.storage_key).toBe(`videos/${saved.id}/original`);
  });

  it('should open the multipart upload with the declared content type and store its id', async () => {
    await service.initiate(USER_ID, dto);

    const saved = repository.save.mock.calls[0][0];
    expect(storage.createMultipartUpload).toHaveBeenCalledWith(
      saved.storage_key,
      'video/mp4',
    );
    expect(repository.update).toHaveBeenCalledWith(saved.id, {
      upload_id: 'upload-1',
    });
  });

  it('should return one presigned URL per part using the configured TTL', async () => {
    const result = await service.initiate(USER_ID, dto);

    expect(result).toMatchObject({
      status: 'draft',
      part_size: PART_SIZE,
      part_count: 3,
    });
    expect(result.parts).toEqual([
      { part_number: 1, url: 'https://storage.test/part-1' },
      { part_number: 2, url: 'https://storage.test/part-2' },
      { part_number: 3, url: 'https://storage.test/part-3' },
    ]);
    expect(storage.presignUploadPart).toHaveBeenCalledWith(
      expect.any(String),
      'upload-1',
      3,
      600,
    );
  });

  describe('public_id collisions', () => {
    it('should retry with a new public_id and keep the same video id', async () => {
      repository.save
        .mockRejectedValueOnce(uniqueViolation('public_id'))
        .mockImplementation((video: Video) => Promise.resolve(video));

      await service.initiate(USER_ID, dto);

      expect(repository.save).toHaveBeenCalledTimes(2);
      const [first, second] = repository.save.mock.calls.map(([v]) => v);
      expect(second.public_id).not.toBe(first.public_id);
      expect(second.id).toBe(first.id);
    });

    it('should give up and propagate after five collisions in a row', async () => {
      repository.save.mockRejectedValue(uniqueViolation('public_id'));

      await expect(service.initiate(USER_ID, dto)).rejects.toBeInstanceOf(
        QueryFailedError,
      );
      expect(repository.save).toHaveBeenCalledTimes(5);
      expect(storage.createMultipartUpload).not.toHaveBeenCalled();
    });

    it('should not retry other database errors', async () => {
      repository.save.mockRejectedValue(new Error('connection lost'));

      await expect(service.initiate(USER_ID, dto)).rejects.toThrow(
        'connection lost',
      );
      expect(repository.save).toHaveBeenCalledTimes(1);
    });

    it('should not retry a unique violation on another column', async () => {
      repository.save.mockRejectedValue(uniqueViolation('id'));

      await expect(service.initiate(USER_ID, dto)).rejects.toBeInstanceOf(
        QueryFailedError,
      );
      expect(repository.save).toHaveBeenCalledTimes(1);
    });
  });

  describe('compensation', () => {
    it('should delete the draft and propagate the error when the storage call fails', async () => {
      storage.createMultipartUpload.mockRejectedValue(new Error('S3 down'));

      await expect(service.initiate(USER_ID, dto)).rejects.toThrow('S3 down');

      const saved = repository.save.mock.calls[0][0];
      expect(repository.delete).toHaveBeenCalledWith({ id: saved.id });
      expect(storage.abortMultipartUpload).not.toHaveBeenCalled();
    });

    it('should abort the multipart upload and delete the draft when presigning fails', async () => {
      storage.presignUploadPart.mockRejectedValue(new Error('sign failed'));

      await expect(service.initiate(USER_ID, dto)).rejects.toThrow(
        'sign failed',
      );

      const saved = repository.save.mock.calls[0][0];
      expect(storage.abortMultipartUpload).toHaveBeenCalledWith(
        saved.storage_key,
        'upload-1',
      );
      expect(repository.delete).toHaveBeenCalledWith({ id: saved.id });
    });

    it('should still raise the original error when the compensation itself fails', async () => {
      storage.createMultipartUpload.mockRejectedValue(new Error('S3 down'));
      repository.delete.mockRejectedValue(new Error('db gone'));

      await expect(service.initiate(USER_ID, dto)).rejects.toThrow('S3 down');
    });
  });

  it('should fail loudly when the user has no channel', async () => {
    channels.findByUserId.mockResolvedValue(null);

    await expect(service.initiate(USER_ID, dto)).rejects.toThrow(
      'has no channel',
    );
    expect(repository.save).not.toHaveBeenCalled();
  });
});

describe('VideosService.findOwnedByPublicId / complete', () => {
  let service: VideosService;
  const repository = {
    findOne: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  };
  const storage = {
    listParts: jest.fn(),
    abortMultipartUpload: jest.fn(),
    completeMultipartUpload: jest.fn(),
    headObject: jest.fn(),
    deletePrefix: jest.fn(),
  };
  const producer = { enqueue: jest.fn() };

  const PUBLIC_ID = 'dBjftJeZ4CV';
  const SIZE = 12 * 1024 * 1024;
  const fullUpload = [
    { partNumber: 1, etag: '"a"', size: PART_SIZE },
    { partNumber: 2, etag: '"b"', size: PART_SIZE },
    { partNumber: 3, etag: '"c"', size: 2 * 1024 * 1024 },
  ];

  function videoWith(overrides: Partial<Video> = {}): Video {
    return {
      id: 'video-1',
      public_id: PUBLIC_ID,
      status: VideoStatus.Draft,
      size_bytes: SIZE,
      upload_id: 'upload-1',
      storage_key: 'videos/video-1/original',
      ...overrides,
    } as Video;
  }

  beforeEach(async () => {
    jest.resetAllMocks();
    repository.findOne.mockResolvedValue(videoWith());
    repository.update.mockResolvedValue({ affected: 1 });
    repository.delete.mockResolvedValue(undefined);
    storage.listParts.mockResolvedValue(fullUpload);
    storage.abortMultipartUpload.mockResolvedValue(undefined);
    storage.completeMultipartUpload.mockResolvedValue(undefined);
    storage.headObject.mockResolvedValue({ contentLength: SIZE });
    storage.deletePrefix.mockResolvedValue(undefined);
    producer.enqueue.mockResolvedValue(undefined);

    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: ChannelsService, useValue: {} },
        { provide: StorageService, useValue: storage },
        { provide: VideoProcessingProducer, useValue: producer },
        {
          provide: videosConfig.KEY,
          useValue: { ...videosConfig(), uploadPartSize: PART_SIZE },
        },
      ],
    }).compile();
    service = module.get(VideosService);
  });

  describe('findOwnedByPublicId', () => {
    it('should look the video up by public id restricted to the user channel', async () => {
      const video = await service.findOwnedByPublicId(PUBLIC_ID, USER_ID);

      expect(video.public_id).toBe(PUBLIC_ID);
      expect(repository.findOne).toHaveBeenCalledWith({
        where: { public_id: PUBLIC_ID, channel: { user_id: USER_ID } },
      });
    });

    it('should throw VideoNotFoundException when no owned video matches', async () => {
      repository.findOne.mockResolvedValue(null);

      await expect(
        service.findOwnedByPublicId(PUBLIC_ID, 'someone-else'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it.each(['short', 'has space!!', 'waytoolongpublicid', ''])(
      'should throw VideoNotFoundException for the malformed id "%s" without querying',
      async (publicId) => {
        await expect(
          service.findOwnedByPublicId(publicId, USER_ID),
        ).rejects.toBeInstanceOf(VideoNotFoundException);
        expect(repository.findOne).not.toHaveBeenCalled();
      },
    );
  });

  describe('complete', () => {
    it('should complete the multipart upload, flip draft to processing and enqueue the job', async () => {
      const result = await service.complete(USER_ID, PUBLIC_ID);

      expect(result).toEqual({ public_id: PUBLIC_ID, status: 'processing' });
      expect(storage.completeMultipartUpload).toHaveBeenCalledWith(
        'videos/video-1/original',
        'upload-1',
        [
          { partNumber: 1, etag: '"a"' },
          { partNumber: 2, etag: '"b"' },
          { partNumber: 3, etag: '"c"' },
        ],
      );
      expect(repository.update).toHaveBeenCalledWith(
        { id: 'video-1', status: VideoStatus.Draft },
        { status: VideoStatus.Processing },
      );
      expect(producer.enqueue).toHaveBeenCalledWith('video-1');
    });

    it('should enqueue only after the status flip', async () => {
      const order: string[] = [];
      repository.update.mockImplementation(() => {
        order.push('update');
        return Promise.resolve({ affected: 1 });
      });
      producer.enqueue.mockImplementation(() => {
        order.push('enqueue');
        return Promise.resolve();
      });

      await service.complete(USER_ID, PUBLIC_ID);

      expect(order).toEqual(['update', 'enqueue']);
    });

    it('should only re-enqueue when the video is already processing', async () => {
      repository.findOne.mockResolvedValue(
        videoWith({ status: VideoStatus.Processing }),
      );

      const result = await service.complete(USER_ID, PUBLIC_ID);

      expect(result).toEqual({ public_id: PUBLIC_ID, status: 'processing' });
      expect(producer.enqueue).toHaveBeenCalledWith('video-1');
      expect(storage.listParts).not.toHaveBeenCalled();
      expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
      expect(repository.update).not.toHaveBeenCalled();
    });

    it.each([VideoStatus.Ready, VideoStatus.Failed])(
      'should throw InvalidVideoStatusException when the video is %s',
      async (status) => {
        repository.findOne.mockResolvedValue(videoWith({ status }));

        await expect(
          service.complete(USER_ID, PUBLIC_ID),
        ).rejects.toBeInstanceOf(InvalidVideoStatusException);
        expect(storage.listParts).not.toHaveBeenCalled();
        expect(producer.enqueue).not.toHaveBeenCalled();
      },
    );

    it('should propagate VideoNotFoundException for a video the user does not own', async () => {
      repository.findOne.mockResolvedValue(null);

      await expect(service.complete(USER_ID, PUBLIC_ID)).rejects.toBeInstanceOf(
        VideoNotFoundException,
      );
      expect(storage.listParts).not.toHaveBeenCalled();
    });

    describe('when the uploaded parts differ from the part plan', () => {
      it.each([
        ['a part is missing', fullUpload.slice(0, 2)],
        [
          'there is an extra part',
          [...fullUpload, { ...fullUpload[0], partNumber: 4 }],
        ],
        [
          'a middle part has the wrong size',
          [fullUpload[0], { ...fullUpload[1], size: 1024 }, fullUpload[2]],
        ],
        [
          'the last part has the wrong size',
          [fullUpload[0], fullUpload[1], { ...fullUpload[2], size: 1 }],
        ],
        ['the first part is missing', fullUpload.slice(1)],
        ['nothing was uploaded', []],
      ])(
        'should throw UploadIncompleteException and keep the upload open when %s',
        async (_name, uploaded) => {
          storage.listParts.mockResolvedValue(uploaded);

          await expect(
            service.complete(USER_ID, PUBLIC_ID),
          ).rejects.toBeInstanceOf(UploadIncompleteException);
          expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
          expect(storage.deletePrefix).not.toHaveBeenCalled();
          expect(repository.delete).not.toHaveBeenCalled();
          expect(repository.update).not.toHaveBeenCalled();
          expect(producer.enqueue).not.toHaveBeenCalled();
        },
      );
    });

    it('should throw UploadIncompleteException for a draft whose upload was never opened', async () => {
      repository.findOne.mockResolvedValue(videoWith({ upload_id: null }));

      await expect(service.complete(USER_ID, PUBLIC_ID)).rejects.toBeInstanceOf(
        UploadIncompleteException,
      );
      expect(storage.listParts).not.toHaveBeenCalled();
    });

    it('should delete the object and the draft when the final size differs from the declared one', async () => {
      storage.headObject.mockResolvedValue({ contentLength: SIZE - 1 });

      await expect(service.complete(USER_ID, PUBLIC_ID)).rejects.toBeInstanceOf(
        UploadIncompleteException,
      );

      expect(storage.deletePrefix).toHaveBeenCalledWith('videos/video-1/');
      expect(repository.delete).toHaveBeenCalledWith({ id: 'video-1' });
      expect(repository.update).not.toHaveBeenCalled();
      expect(producer.enqueue).not.toHaveBeenCalled();
    });

    it('should throw InvalidVideoStatusException and not enqueue when the conditional update matches no row', async () => {
      repository.update.mockResolvedValue({ affected: 0 });

      await expect(service.complete(USER_ID, PUBLIC_ID)).rejects.toBeInstanceOf(
        InvalidVideoStatusException,
      );
      expect(producer.enqueue).not.toHaveBeenCalled();
    });

    it('should propagate a storage failure without touching the row', async () => {
      storage.completeMultipartUpload.mockRejectedValue(new Error('S3 down'));

      await expect(service.complete(USER_ID, PUBLIC_ID)).rejects.toThrow(
        'S3 down',
      );
      expect(repository.update).not.toHaveBeenCalled();
      expect(repository.delete).not.toHaveBeenCalled();
    });

    it('should leave the video processing and surface the error when enqueueing fails', async () => {
      producer.enqueue.mockRejectedValue(new Error('redis down'));

      await expect(service.complete(USER_ID, PUBLIC_ID)).rejects.toThrow(
        'redis down',
      );
      expect(repository.update).toHaveBeenCalled();
      expect(repository.delete).not.toHaveBeenCalled();
    });
  });

  describe('cancelUpload', () => {
    it('should abort the multipart upload, delete the prefix and remove the draft row', async () => {
      await service.cancelUpload(USER_ID, PUBLIC_ID);

      expect(storage.abortMultipartUpload).toHaveBeenCalledWith(
        'videos/video-1/original',
        'upload-1',
      );
      expect(storage.deletePrefix).toHaveBeenCalledWith('videos/video-1/');
      expect(repository.delete).toHaveBeenCalledWith({ id: 'video-1' });
    });

    it('should abort first, then delete objects, then the row', async () => {
      const order: string[] = [];
      storage.abortMultipartUpload.mockImplementation(() => {
        order.push('abort');
        return Promise.resolve();
      });
      storage.deletePrefix.mockImplementation(() => {
        order.push('prefix');
        return Promise.resolve();
      });
      repository.delete.mockImplementation(() => {
        order.push('row');
        return Promise.resolve();
      });

      await service.cancelUpload(USER_ID, PUBLIC_ID);

      expect(order).toEqual(['abort', 'prefix', 'row']);
    });

    it('should skip the abort for a draft whose upload was never opened', async () => {
      repository.findOne.mockResolvedValue(videoWith({ upload_id: null }));

      await service.cancelUpload(USER_ID, PUBLIC_ID);

      expect(storage.abortMultipartUpload).not.toHaveBeenCalled();
      expect(storage.deletePrefix).toHaveBeenCalledWith('videos/video-1/');
      expect(repository.delete).toHaveBeenCalledWith({ id: 'video-1' });
    });

    it.each([VideoStatus.Processing, VideoStatus.Ready, VideoStatus.Failed])(
      'should throw InvalidVideoStatusException and touch nothing when the video is %s',
      async (status) => {
        repository.findOne.mockResolvedValue(videoWith({ status }));

        await expect(
          service.cancelUpload(USER_ID, PUBLIC_ID),
        ).rejects.toBeInstanceOf(InvalidVideoStatusException);
        expect(storage.abortMultipartUpload).not.toHaveBeenCalled();
        expect(storage.deletePrefix).not.toHaveBeenCalled();
        expect(repository.delete).not.toHaveBeenCalled();
      },
    );

    it('should throw VideoNotFoundException for a video the user does not own', async () => {
      repository.findOne.mockResolvedValue(null);

      await expect(
        service.cancelUpload(USER_ID, PUBLIC_ID),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      expect(storage.abortMultipartUpload).not.toHaveBeenCalled();
      expect(repository.delete).not.toHaveBeenCalled();
    });

    it('should keep the draft row when the storage cleanup fails', async () => {
      storage.deletePrefix.mockRejectedValue(new Error('S3 down'));

      await expect(service.cancelUpload(USER_ID, PUBLIC_ID)).rejects.toThrow(
        'S3 down',
      );
      expect(repository.delete).not.toHaveBeenCalled();
    });
  });
});
