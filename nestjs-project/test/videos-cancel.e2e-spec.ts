import { ListObjectsV2Command, type S3Client } from '@aws-sdk/client-s3';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { cleanAllTables } from '../src/test/create-test-data-source';
import storageConfig from '../src/config/storage.config';
import { INTERNAL_S3_CLIENT } from '../src/storage/storage.constants';
import { StorageService } from '../src/storage/storage.service';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import {
  createE2eApp,
  registerConfirmAndLogin,
  resetRateLimits,
} from './helpers/e2e-app';

const MIB = 1024 * 1024;
const PART_SIZES = [5 * MIB, 5 * MIB, 2 * MIB];

interface InitiateBody {
  public_id: string;
  parts: { part_number: number; url: string }[];
}

interface ErrorBody {
  error?: string;
}

describe('DELETE /videos/:publicId/upload (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let storage: StorageService;
  let ownerToken: string;
  let upload: InitiateBody;

  async function putPart(url: string, partNumber: number): Promise<Response> {
    const res = await fetch(url, {
      method: 'PUT',
      body: new Uint8Array(PART_SIZES[partNumber - 1]),
    });
    await res.arrayBuffer();
    return res;
  }

  const cancel = (publicId: string, token = ownerToken) =>
    request(app.getHttpServer())
      .delete(`/videos/${publicId}/upload`)
      .set('Authorization', `Bearer ${token}`);

  async function objectKeysUnder(prefix: string): Promise<string[]> {
    const page = await app.get<S3Client>(INTERNAL_S3_CLIENT).send(
      new ListObjectsV2Command({
        Bucket: storageConfig().bucket,
        Prefix: prefix,
      }),
    );
    return (page.Contents ?? []).map(({ Key }) => Key!);
  }

  const findVideo = (publicId: string) =>
    dataSource.getRepository(Video).findOneBy({ public_id: publicId });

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
      .send({ filename: 'aula.mp4', size: 12 * MIB, content_type: 'video/mp4' })
      .expect(201);
    upload = res.body as InitiateBody;
  });

  // 1.1 cancelar-rascunho-remove-tudo
  it('should answer 204 and leave neither the row nor any object', async () => {
    const video = await dataSource
      .getRepository(Video)
      .findOneByOrFail({ public_id: upload.public_id });
    expect((await putPart(upload.parts[0].url, 1)).status).toBe(200);
    expect((await putPart(upload.parts[1].url, 2)).status).toBe(200);
    // Parts of an open multipart upload are not objects, so seed a real one.
    await storage.putObject(
      `videos/${video.id}/thumbnail.jpg`,
      Buffer.from('thumb'),
      'image/jpeg',
    );
    expect(await objectKeysUnder(`videos/${video.id}/`)).toHaveLength(1);

    const res = await cancel(upload.public_id);

    expect(res.status).toBe(204);
    expect(res.text).toBe('');
    expect(await findVideo(upload.public_id)).toBeNull();
    expect(await objectKeysUnder(`videos/${video.id}/`)).toEqual([]);
  });

  // 1.2 url-de-parte-antiga-falha-apos-cancelar
  it('should make a part URL issued before the cancellation fail in the storage', async () => {
    await cancel(upload.public_id).expect(204);

    const late = await putPart(upload.parts[2].url, 3);

    expect(late.status).toBe(404);
  });

  // 2.1 fora-de-draft-retorna-409
  it.each([VideoStatus.Processing, VideoStatus.Ready, VideoStatus.Failed])(
    'should answer 409 INVALID_VIDEO_STATUS and keep a %s video',
    async (status) => {
      await dataSource
        .getRepository(Video)
        .update({ public_id: upload.public_id }, { status });

      const res = await cancel(upload.public_id);

      expect(res.status).toBe(409);
      expect((res.body as ErrorBody).error).toBe('INVALID_VIDEO_STATUS');
      expect((await findVideo(upload.public_id))?.status).toBe(status);
    },
  );

  // 2.2 nao-dono-retorna-404
  it('should answer 404 VIDEO_NOT_FOUND to a non-owner and keep the upload open', async () => {
    const { access_token: otherToken } = await registerConfirmAndLogin(
      app,
      'other@example.com',
    );

    const res = await cancel(upload.public_id, otherToken);

    expect(res.status).toBe(404);
    expect((res.body as ErrorBody).error).toBe('VIDEO_NOT_FOUND');
    expect((await findVideo(upload.public_id))?.status).toBe(VideoStatus.Draft);
    expect((await putPart(upload.parts[2].url, 3)).status).toBe(200);
  });

  it('should answer 401 without a token', async () => {
    const res = await request(app.getHttpServer()).delete(
      `/videos/${upload.public_id}/upload`,
    );

    expect(res.status).toBe(401);
    expect(await findVideo(upload.public_id)).not.toBeNull();
  });
});
