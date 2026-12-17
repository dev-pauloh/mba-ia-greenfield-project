import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { VIDEO_PROCESSING_QUEUE } from '../src/queue/queue.constants';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';
import { NO_VIDEO_STREAM_REASON } from '../src/worker/video.processor';
import { WorkerModule } from '../src/worker/worker.module';
import {
  createE2eApp,
  registerConfirmAndLogin,
  resetRateLimits,
} from './helpers/e2e-app';
import { generateTestVideo, type TestVideo } from './helpers/video-fixture';
import { waitFor } from './helpers/wait-for';

/** Processing waits on a real worker, so tests may outlast Jest's 5 s default. */
jest.setTimeout(60000);

/** Queue prefix of the Compose `video-worker`, i.e. of the dev environment. */
const DEV_QUEUE_PREFIX = 'streamtube';

interface InitiateBody {
  public_id: string;
  part_size: number;
  part_count: number;
  parts: { part_number: number; url: string }[];
}

interface VideoBody {
  public_id: string;
  status: string;
  failure_reason: string | null;
  duration: number | null;
  metadata: { width: number | null; height: number | null } | null;
}

interface MediaUrlBody {
  url: string;
  expires_at: string;
}

interface ErrorBody {
  error?: string;
}

describe('Video flow: upload, processing and streaming (e2e)', () => {
  let app: INestApplication<App>;
  let worker: TestingModule;
  let dataSource: DataSource;
  let storage: StorageService;
  let queue: Queue;
  let redis: IORedis;
  let token: string;
  let video: TestVideo;

  const authed = (req: request.Test) =>
    req.set('Authorization', `Bearer ${token}`);

  async function initiate(
    filename: string,
    bytes: Buffer,
  ): Promise<InitiateBody> {
    const res = await authed(request(app.getHttpServer()).post('/videos'))
      .send({ filename, size: bytes.length, content_type: 'video/mp4' })
      .expect(201);
    return res.body as InitiateBody;
  }

  /** PUTs each part of `bytes` to the URL planned for it, straight to storage. */
  async function uploadParts(
    upload: InitiateBody,
    bytes: Buffer,
  ): Promise<void> {
    for (const { part_number, url } of upload.parts) {
      const start = (part_number - 1) * upload.part_size;
      const part = bytes.subarray(start, start + upload.part_size);
      const res = await fetch(url, {
        method: 'PUT',
        body: new Uint8Array(part),
      });
      await res.arrayBuffer();
      expect(res.status).toBe(200);
    }
  }

  const getVideo = async (publicId: string) =>
    (await authed(request(app.getHttpServer()).get(`/videos/${publicId}`)))
      .body as VideoBody;

  const waitForTerminalStatus = (publicId: string) =>
    waitFor(async () => {
      const body = await getVideo(publicId);
      return ['ready', 'failed'].includes(body.status) ? body : null;
    }, `video ${publicId} to be processed`);

  async function wipe(): Promise<void> {
    await queue.obliterate({ force: true });
    await cleanAllTables(dataSource);
    await storage.deletePrefix('videos/');
  }

  beforeAll(async () => {
    video = await generateTestVideo();
    app = await createE2eApp();
    // The worker runs in this process, on the test queue prefix and bucket, so
    // the Compose `video-worker` (dev prefix) never sees these jobs.
    worker = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    await worker.init();

    dataSource = app.get(DataSource);
    storage = app.get(StorageService);
    queue = app.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
    // A plain connection: reading must not create anything in the dev namespace.
    redis = new IORedis(
      queue.opts.connection as { host: string; port: number },
    );
  }, 60000);

  afterAll(async () => {
    await wipe();
    redis.disconnect();
    await worker.close();
    await app.close();
  });

  beforeEach(async () => {
    await wipe();
    resetRateLimits(app);
    ({ access_token: token } = await registerConfirmAndLogin(
      app,
      'uploader@example.com',
    ));
  });

  it('should take a multipart upload to ready and serve it for streaming and download', async () => {
    const upload = await initiate('aula ção.mp4', video.bytes);
    expect(upload.part_count).toBeGreaterThanOrEqual(2);
    await uploadParts(upload, video.bytes);

    await authed(
      request(app.getHttpServer()).post(`/videos/${upload.public_id}/complete`),
    )
      .expect(202)
      .expect({ public_id: upload.public_id, status: 'processing' });

    const ready = await waitForTerminalStatus(upload.public_id);
    expect(ready.status).toBe('ready');
    expect(ready.failure_reason).toBeNull();
    expect(ready.duration).toBeGreaterThan(0);
    expect(ready.duration).toBeCloseTo(video.duration, 0);
    expect(ready.metadata).toMatchObject({
      width: video.width,
      height: video.height,
    });

    // Streaming: the storage answers a byte range with 206, not the whole file.
    const stream = await authed(
      request(app.getHttpServer()).get(
        `/videos/${upload.public_id}/stream-url`,
      ),
    ).expect(200);
    const ranged = await fetch((stream.body as MediaUrlBody).url, {
      headers: { Range: 'bytes=0-1023' },
    });
    const rangedBytes = await ranged.arrayBuffer();
    expect(ranged.status).toBe(206);
    expect(rangedBytes.byteLength).toBe(1024);
    expect(ranged.headers.get('content-range')).toBe(
      `bytes 0-1023/${video.bytes.length}`,
    );

    // Download: an attachment with the original name and the whole file.
    const download = await authed(
      request(app.getHttpServer()).get(
        `/videos/${upload.public_id}/download-url`,
      ),
    ).expect(200);
    const file = await fetch((download.body as MediaUrlBody).url);
    const fileBytes = Buffer.from(await file.arrayBuffer());
    expect(file.status).toBe(200);
    const disposition = file.headers.get('content-disposition')!;
    expect(disposition).toContain('attachment');
    expect(disposition).toContain("filename*=UTF-8''aula%20%C3%A7%C3%A3o.mp4");
    expect(fileBytes.equals(video.bytes)).toBe(true);
  });

  it('should keep the job on the test prefix, away from the Compose worker', async () => {
    const upload = await initiate('aula.mp4', video.bytes);
    await uploadParts(upload, video.bytes);
    await authed(
      request(app.getHttpServer()).post(`/videos/${upload.public_id}/complete`),
    ).expect(202);
    await waitForTerminalStatus(upload.public_id);

    const { id } = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ public_id: upload.public_id });
    expect(queue.opts.prefix).not.toBe(DEV_QUEUE_PREFIX);
    expect(await queue.getJob(id)).toBeDefined();
    const jobKey = (prefix: string) =>
      `${prefix}:${VIDEO_PROCESSING_QUEUE}:${id}`;
    expect(await redis.exists(jobKey(queue.opts.prefix!))).toBe(1);
    expect(await redis.exists(jobKey(DEV_QUEUE_PREFIX))).toBe(0);
  });

  it('should end failed, with a curated reason and no media URLs, when the file is not a video', async () => {
    const notAVideo = Buffer.from('this is not a video\n');
    const upload = await initiate('fake.mp4', notAVideo);
    await uploadParts(upload, notAVideo);
    await authed(
      request(app.getHttpServer()).post(`/videos/${upload.public_id}/complete`),
    ).expect(202);

    const failed = await waitForTerminalStatus(upload.public_id);

    expect(failed.status).toBe('failed');
    expect(failed.failure_reason).toBe(NO_VIDEO_STREAM_REASON);
    expect(failed.duration).toBeNull();
    for (const route of ['stream-url', 'download-url']) {
      const res = await authed(
        request(app.getHttpServer()).get(
          `/videos/${upload.public_id}/${route}`,
        ),
      );
      expect(res.status).toBe(409);
      expect((res.body as ErrorBody).error).toBe('VIDEO_NOT_READY');
    }
  });
});
