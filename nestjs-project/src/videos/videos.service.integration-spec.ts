import { Test, type TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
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
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await storage.deletePrefix('videos/');
    await module.close();
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    await cleanAllTables(dataSource);
    await storage.deletePrefix('videos/');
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
});
