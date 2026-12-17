import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import videosConfig from '../config/videos.config';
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
