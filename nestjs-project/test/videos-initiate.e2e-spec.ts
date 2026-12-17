import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Channel } from '../src/channels/entities/channel.entity';
import { StorageService } from '../src/storage/storage.service';
import { Video } from '../src/videos/entities/video.entity';
import {
  createE2eApp,
  registerConfirmAndLogin,
  resetRateLimits,
} from './helpers/e2e-app';

const MIB = 1024 * 1024;

interface InitiateBody {
  public_id: string;
  status: string;
  part_size: number;
  part_count: number;
  parts: { part_number: number; url: string }[];
  error?: string;
}

const validBody = {
  filename: 'aula.mp4',
  size: 12 * MIB,
  content_type: 'video/mp4',
};

describe('POST /videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let storage: StorageService;
  let token: string;

  async function prepareUser(): Promise<void> {
    await cleanAllTables(dataSource);
    await storage.deletePrefix('videos/');
    resetRateLimits(app);
    ({ access_token: token } = await registerConfirmAndLogin(
      app,
      'uploader@example.com',
    ));
  }

  const initiate = (body: object = validBody) =>
    request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${token}`)
      .send(body);

  describe('initiating an upload', () => {
    beforeAll(async () => {
      app = await createE2eApp();
      dataSource = app.get(DataSource);
      storage = app.get(StorageService);
    });

    afterAll(async () => {
      await storage.deletePrefix('videos/');
      await app.close();
    });

    beforeEach(prepareUser);

    // 1.1 iniciar-upload-retorna-plano-de-partes
    it('should return the part plan, persist the draft and accept every part upload', async () => {
      const res = await initiate().expect(201);
      const body = res.body as InitiateBody;

      expect(body.public_id).toMatch(/^[A-Za-z0-9_-]{11}$/);
      expect(body).toMatchObject({
        status: 'draft',
        part_size: 5 * MIB,
        part_count: 3,
      });
      expect(body.parts.map((p) => p.part_number)).toEqual([1, 2, 3]);

      const video = await dataSource
        .getRepository(Video)
        .findOneByOrFail({ public_id: body.public_id });
      const channel = await dataSource
        .getRepository(Channel)
        .findOneByOrFail({ nickname: 'uploader' });
      expect(video).toMatchObject({
        status: 'draft',
        title: 'aula',
        original_filename: 'aula.mp4',
        size_bytes: 12 * MIB,
        mime_type: 'video/mp4',
        channel_id: channel.id,
      });
      expect(video.upload_id).toBeTruthy();

      const partSizes = [5 * MIB, 5 * MIB, 2 * MIB];
      for (const [index, part] of body.parts.entries()) {
        const put = await fetch(part.url, {
          method: 'PUT',
          body: new Uint8Array(partSizes[index]),
        });
        await put.arrayBuffer();
        expect(put.status).toBe(200);
      }
    });

    // 2.1 corpo-invalido-retorna-400
    it('should reject an invalid body with 400 VALIDATION_ERROR and create no draft', async () => {
      const tooBig = await initiate({ ...validBody, size: 10_737_418_241 });
      const notAVideo = await initiate({
        ...validBody,
        content_type: 'image/png',
      });

      expect(tooBig.status).toBe(400);
      expect((tooBig.body as InitiateBody).error).toBe('VALIDATION_ERROR');
      expect(notAVideo.status).toBe(400);
      expect((notAVideo.body as InitiateBody).error).toBe('VALIDATION_ERROR');
      expect(await dataSource.getRepository(Video).count()).toBe(0);
    });

    // 3.1 sem-token-retorna-401
    it('should reject a request without a token with 401 and create no draft', async () => {
      const res = await request(app.getHttpServer())
        .post('/videos')
        .send(validBody);

      expect(res.status).toBe(401);
      expect(await dataSource.getRepository(Video).count()).toBe(0);
    });
  });

  // 1.2 falha-no-storage-compensa-o-rascunho
  describe('when the storage cannot open the multipart upload', () => {
    beforeAll(async () => {
      app = await createE2eApp((builder) =>
        builder.overrideProvider(StorageService).useValue({
          onModuleInit: () => Promise.resolve(),
          deletePrefix: () => Promise.resolve(),
          createMultipartUpload: () => Promise.reject(new Error('S3 down')),
        }),
      );
      dataSource = app.get(DataSource);
      storage = app.get(StorageService);
    });

    afterAll(async () => {
      await app.close();
    });

    beforeEach(prepareUser);

    it('should answer 500 and leave no draft row', async () => {
      const res = await initiate();

      expect(res.status).toBe(500);
      expect(await dataSource.getRepository(Video).count()).toBe(0);
    });
  });
});
