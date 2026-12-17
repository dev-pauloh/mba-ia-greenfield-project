import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { StorageService } from '../src/storage/storage.service';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import {
  createE2eApp,
  registerConfirmAndLogin,
  resetRateLimits,
} from './helpers/e2e-app';

const FILE_BYTES = 6000;
const FILENAME = 'aula ção.mp4';
const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

interface InitiateBody {
  public_id: string;
  parts: { part_number: number; url: string }[];
}

interface VideoBody {
  public_id: string;
  title: string;
  description: string | null;
  status: string;
  failure_reason: string | null;
  original_filename: string;
  size_bytes: number;
  mime_type: string;
  duration: number | null;
  metadata: object | null;
  created_at: string;
  updated_at: string;
}

interface MediaUrlBody {
  url: string;
  expires_at: string;
}

interface ErrorBody {
  error?: string;
}

describe('GET /videos/:publicId and media URLs (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let storage: StorageService;
  let ownerToken: string;
  let publicId: string;

  const get = (path: string, token = ownerToken) =>
    request(app.getHttpServer())
      .get(path)
      .set('Authorization', `Bearer ${token}`);

  const setStatus = (status: VideoStatus) =>
    dataSource.getRepository(Video).update({ public_id: publicId }, { status });

  /** Puts the file in storage and completes the multipart upload without the API. */
  async function storeOriginal(upload: InitiateBody): Promise<void> {
    const put = await fetch(upload.parts[0].url, {
      method: 'PUT',
      body: new Uint8Array(FILE_BYTES),
    });
    await put.arrayBuffer();
    expect(put.status).toBe(200);

    const video = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ public_id: upload.public_id });
    const parts = await storage.listParts(video.storage_key, video.upload_id!);
    await storage.completeMultipartUpload(
      video.storage_key,
      video.upload_id!,
      parts,
    );
  }

  beforeAll(async () => {
    app = await createE2eApp();
    dataSource = app.get(DataSource);
    storage = app.get(StorageService);
  });

  afterAll(async () => {
    await storage.deletePrefix('videos/');
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await storage.deletePrefix('videos/');
    resetRateLimits(app);
    ({ access_token: ownerToken } = await registerConfirmAndLogin(
      app,
      'owner@example.com',
    ));
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({
        filename: FILENAME,
        size: FILE_BYTES,
        content_type: 'video/mp4',
      })
      .expect(201);
    const upload = res.body as InitiateBody;
    publicId = upload.public_id;
    await storeOriginal(upload);
  });

  // 1.1 dono-consulta-o-video
  describe('GET /videos/:publicId', () => {
    it('should return the video with its state and expose no internal field', async () => {
      const res = await get(`/videos/${publicId}`);

      expect(res.status).toBe(200);
      const body = res.body as VideoBody;
      expect(body).toEqual({
        public_id: publicId,
        title: 'aula ção',
        description: null,
        status: 'draft',
        failure_reason: null,
        original_filename: FILENAME,
        size_bytes: FILE_BYTES,
        mime_type: 'video/mp4',
        duration: null,
        metadata: null,
        created_at: expect.stringMatching(ISO_8601) as string,
        updated_at: expect.stringMatching(ISO_8601) as string,
      });
      expect(typeof body.size_bytes).toBe('number');
      for (const hidden of [
        'id',
        'upload_id',
        'storage_key',
        'thumbnail_key',
      ]) {
        expect(body).not.toHaveProperty(hidden);
      }
    });
  });

  describe('with a ready video', () => {
    beforeEach(() => setStatus(VideoStatus.Ready));

    // 2.1 stream-url-serve-range-206
    it('should return a stream URL on the public endpoint that serves byte ranges with 206', async () => {
      const res = await get(`/videos/${publicId}/stream-url`);

      expect(res.status).toBe(200);
      const { url, expires_at } = res.body as MediaUrlBody;
      expect(expires_at).toMatch(ISO_8601);
      expect(new Date(expires_at).getTime()).toBeGreaterThan(Date.now());
      expect(new URL(url).origin).toBe(
        new URL(process.env.S3_PUBLIC_ENDPOINT!).origin,
      );

      const ranged = await fetch(url, { headers: { Range: 'bytes=0-1023' } });
      const bytes = await ranged.arrayBuffer();
      expect(ranged.status).toBe(206);
      expect(bytes.byteLength).toBe(1024);
    });

    // 2.2 download-url-forca-anexo-com-nome-original
    it('should return a download URL that forces an attachment with the original name', async () => {
      const res = await get(`/videos/${publicId}/download-url`);

      expect(res.status).toBe(200);
      const { url, expires_at } = res.body as MediaUrlBody;
      expect(expires_at).toMatch(ISO_8601);

      const download = await fetch(url);
      const bytes = await download.arrayBuffer();
      expect(download.status).toBe(200);
      const disposition = download.headers.get('content-disposition')!;
      expect(disposition).toContain('attachment');
      expect(disposition).toContain(
        "filename*=UTF-8''aula%20%C3%A7%C3%A3o.mp4",
      );
      expect(bytes.byteLength).toBe(FILE_BYTES);
    });
  });

  // 2.3 urls-de-midia-exigem-ready
  describe('media URLs of a video that is not ready', () => {
    it.each([VideoStatus.Draft, VideoStatus.Processing, VideoStatus.Failed])(
      'should answer 409 VIDEO_NOT_READY on both URLs while the video is %s',
      async (status) => {
        await setStatus(status);

        for (const route of ['stream-url', 'download-url']) {
          const res = await get(`/videos/${publicId}/${route}`);

          expect(res.status).toBe(409);
          expect((res.body as ErrorBody).error).toBe('VIDEO_NOT_READY');
        }
      },
    );
  });

  // 3.1 nao-dono-inexistente-e-malformado-retornam-404
  describe('ownership and identifiers', () => {
    const routes = (id: string) => [
      `/videos/${id}`,
      `/videos/${id}/stream-url`,
      `/videos/${id}/download-url`,
    ];

    beforeEach(() => setStatus(VideoStatus.Ready));

    it('should answer 404 VIDEO_NOT_FOUND on all three routes to a non-owner', async () => {
      const { access_token: otherToken } = await registerConfirmAndLogin(
        app,
        'other@example.com',
      );

      for (const route of routes(publicId)) {
        const res = await get(route, otherToken);

        expect(res.status).toBe(404);
        expect((res.body as ErrorBody).error).toBe('VIDEO_NOT_FOUND');
      }
    });

    it.each([
      ['a well-formed unknown public id', 'AAAAAAAAAAA'],
      ['a malformed public id', 'abc'],
    ])(
      'should answer 404 VIDEO_NOT_FOUND, not 400, for %s',
      async (_name, id) => {
        for (const route of routes(id)) {
          const res = await get(route);

          expect(res.status).toBe(404);
          expect((res.body as ErrorBody).error).toBe('VIDEO_NOT_FOUND');
        }
      },
    );

    it('should answer 401 on all three routes without a token', async () => {
      for (const route of routes(publicId)) {
        const res = await request(app.getHttpServer()).get(route);

        expect(res.status).toBe(401);
      }
    });
  });
});
