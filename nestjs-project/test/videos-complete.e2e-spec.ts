import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication, Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { cleanAllTables } from '../src/test/create-test-data-source';
import {
  VIDEO_PROCESS_JOB,
  VIDEO_PROCESSING_QUEUE,
} from '../src/queue/queue.constants';
import { StorageService } from '../src/storage/storage.service';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import {
  createE2eApp,
  registerConfirmAndLogin,
  resetRateLimits,
} from './helpers/e2e-app';

const MIB = 1024 * 1024;
const PART_SIZES = [5 * MIB, 5 * MIB, 2 * MIB];
const ACTIVE_JOB_STATES = ['waiting', 'delayed', 'active'] as const;

interface InitiateBody {
  public_id: string;
  parts: { part_number: number; url: string }[];
}

interface CompleteBody {
  public_id?: string;
  status?: string;
  error?: string;
}

/** Real storage, except that the final object reports one byte more than uploaded. */
@Injectable()
class WrongFinalSizeStorage extends StorageService {
  override async headObject(key: string): Promise<{ contentLength: number }> {
    const { contentLength } = await super.headObject(key);
    return { contentLength: contentLength + 1 };
  }
}

describe('POST /videos/:publicId/complete (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let storage: StorageService;
  let queue: Queue;
  let ownerToken: string;

  async function prepare(): Promise<void> {
    await cleanAllTables(dataSource);
    await storage.deletePrefix('videos/');
    await queue.obliterate({ force: true });
    resetRateLimits(app);
    ({ access_token: ownerToken } = await registerConfirmAndLogin(
      app,
      'owner@example.com',
    ));
  }

  async function initiateUpload(): Promise<InitiateBody> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ filename: 'aula.mp4', size: 12 * MIB, content_type: 'video/mp4' })
      .expect(201);
    return res.body as InitiateBody;
  }

  async function putPart(url: string, partNumber: number): Promise<void> {
    const res = await fetch(url, {
      method: 'PUT',
      body: new Uint8Array(PART_SIZES[partNumber - 1]),
    });
    await res.arrayBuffer();
    expect(res.status).toBe(200);
  }

  /** Initiates an upload and sends the given parts (1-based part numbers). */
  async function startUpload(
    partNumbers: number[] = [1, 2, 3],
  ): Promise<InitiateBody> {
    const upload = await initiateUpload();
    for (const partNumber of partNumbers) {
      await putPart(upload.parts[partNumber - 1].url, partNumber);
    }
    return upload;
  }

  const complete = (publicId: string, token = ownerToken) =>
    request(app.getHttpServer())
      .post(`/videos/${publicId}/complete`)
      .set('Authorization', `Bearer ${token}`);

  const activeJobs = () => queue.getJobs([...ACTIVE_JOB_STATES]);
  const findVideo = (publicId: string) =>
    dataSource.getRepository(Video).findOneByOrFail({ public_id: publicId });

  async function bootstrap(
    customize?: Parameters<typeof createE2eApp>[0],
  ): Promise<void> {
    app = await createE2eApp(customize);
    dataSource = app.get(DataSource);
    storage = app.get(StorageService);
    queue = app.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
  }

  async function teardown(): Promise<void> {
    await queue.obliterate({ force: true });
    await storage.deletePrefix('videos/');
    await app.close();
  }

  describe('with the real storage', () => {
    beforeAll(async () => {
      await bootstrap();
    });

    afterAll(teardown);

    beforeEach(prepare);

    // 1.1 concluir-upload-enfileira-processamento
    it('should answer 202 processing and enqueue one job keyed by the internal video id', async () => {
      const { public_id } = await startUpload();

      const res = await complete(public_id);

      expect(res.status).toBe(202);
      expect(res.body).toEqual({ public_id, status: 'processing' });
      const video = await findVideo(public_id);
      expect(video.status).toBe(VideoStatus.Processing);
      const jobs = await activeJobs();
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({
        id: video.id,
        name: VIDEO_PROCESS_JOB,
        data: { videoId: video.id },
      });
    });

    // 1.2 conclusao-repetida-e-idempotente
    it('should answer 202 again and keep a single job when completed twice', async () => {
      const { public_id } = await startUpload();
      await complete(public_id).expect(202);

      const second = await complete(public_id);

      expect(second.status).toBe(202);
      expect((second.body as CompleteBody).status).toBe('processing');
      expect(await activeJobs()).toHaveLength(1);
    });

    // 2.1 parte-faltando-retorna-409-e-permite-retomar
    it('should answer 409 UPLOAD_INCOMPLETE for a missing part and succeed after sending it', async () => {
      const upload = await startUpload([1, 2]);

      const incomplete = await complete(upload.public_id);

      expect(incomplete.status).toBe(409);
      expect((incomplete.body as CompleteBody).error).toBe('UPLOAD_INCOMPLETE');
      expect((await findVideo(upload.public_id)).status).toBe(
        VideoStatus.Draft,
      );
      expect(await activeJobs()).toHaveLength(0);

      await putPart(upload.parts[2].url, 3);
      const retry = await complete(upload.public_id);

      expect(retry.status).toBe(202);
      expect((retry.body as CompleteBody).status).toBe('processing');
    });

    // 3.1 status-terminal-retorna-409
    it.each([VideoStatus.Ready, VideoStatus.Failed])(
      'should answer 409 INVALID_VIDEO_STATUS for a %s video',
      async (status) => {
        const { public_id } = await initiateUpload();
        await dataSource.getRepository(Video).update({ public_id }, { status });

        const res = await complete(public_id);

        expect(res.status).toBe(409);
        expect((res.body as CompleteBody).error).toBe('INVALID_VIDEO_STATUS');
      },
    );

    // 3.2 nao-dono-e-inexistente-retornam-404
    it('should answer the same 404 VIDEO_NOT_FOUND to a non-owner and for an unknown public id', async () => {
      const { public_id } = await initiateUpload();
      const { access_token: otherToken } = await registerConfirmAndLogin(
        app,
        'other@example.com',
      );

      const nonOwner = await complete(public_id, otherToken);
      const unknown = await complete('AAAAAAAAAAA');

      expect(nonOwner.status).toBe(404);
      expect((nonOwner.body as CompleteBody).error).toBe('VIDEO_NOT_FOUND');
      expect(unknown.status).toBe(404);
      expect(unknown.body).toEqual(nonOwner.body);
      expect((await findVideo(public_id)).status).toBe(VideoStatus.Draft);
    });

    it('should answer 401 without a token', async () => {
      const { public_id } = await initiateUpload();

      const res = await request(app.getHttpServer()).post(
        `/videos/${public_id}/complete`,
      );

      expect(res.status).toBe(401);
    });
  });

  // 2.2 tamanho-final-divergente-apaga-objeto-e-rascunho
  describe('when the final object size differs from the declared one', () => {
    beforeAll(async () => {
      await bootstrap((builder) =>
        builder
          .overrideProvider(StorageService)
          .useClass(WrongFinalSizeStorage),
      );
    });

    afterAll(teardown);

    beforeEach(prepare);

    it('should answer 409 UPLOAD_INCOMPLETE and remove the object and the draft', async () => {
      const { public_id } = await startUpload();
      const video = await findVideo(public_id);

      const res = await complete(public_id);

      expect(res.status).toBe(409);
      expect((res.body as CompleteBody).error).toBe('UPLOAD_INCOMPLETE');
      expect(await dataSource.getRepository(Video).count()).toBe(0);
      await expect(storage.headObject(video.storage_key)).rejects.toMatchObject(
        { name: 'NotFound' },
      );
      expect(await activeJobs()).toHaveLength(0);
    });
  });
});
