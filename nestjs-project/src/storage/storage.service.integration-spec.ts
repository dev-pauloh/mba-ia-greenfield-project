import {
  DeleteBucketCommand,
  HeadBucketCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { ConfigType } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import storageConfig from '../config/storage.config';
import { buildAttachmentContentDisposition } from './content-disposition.util';
import { INTERNAL_S3_CLIENT } from './storage.constants';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

const MIB = 1024 * 1024;

type StorageConfig = ConfigType<typeof storageConfig>;

async function createModule(
  overrides: Partial<StorageConfig> = {},
): Promise<TestingModule> {
  const builder = Test.createTestingModule({
    imports: [StorageModule],
  });
  if (Object.keys(overrides).length > 0) {
    builder
      .overrideProvider(storageConfig.KEY)
      .useValue({ ...storageConfig(), ...overrides });
  }
  const module = await builder.compile();
  await module.init();
  return module;
}

async function put(url: string, body: Buffer): Promise<string> {
  const response = await fetch(url, {
    method: 'PUT',
    body: new Uint8Array(body),
  });
  expect(response.status).toBe(200);
  return response.headers.get('etag')!;
}

describe('StorageService (integration, real MinIO)', () => {
  let module: TestingModule;
  let storage: StorageService;
  let config: StorageConfig;

  beforeAll(async () => {
    module = await createModule();
    storage = module.get(StorageService);
    config = storageConfig();
  });

  afterAll(async () => {
    await module.close();
  });

  beforeEach(async () => {
    await storage.deletePrefix('videos/');
  });

  describe('multipart upload', () => {
    it('should complete a two-part upload and report the total size', async () => {
      const key = `videos/${randomUUID()}/original`;
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      const part1 = randomBytes(5 * MIB);
      const part2 = randomBytes(1 * MIB);

      const etag1 = await put(
        await storage.presignUploadPart(key, uploadId, 1, 300),
        part1,
      );
      const etag2 = await put(
        await storage.presignUploadPart(key, uploadId, 2, 300),
        part2,
      );
      await storage.completeMultipartUpload(key, uploadId, [
        { partNumber: 1, etag: etag1 },
        { partNumber: 2, etag: etag2 },
      ]);

      expect(await storage.headObject(key)).toEqual({ contentLength: 6 * MIB });
    });

    it('should list the uploaded parts ordered by part number with their sizes', async () => {
      const key = `videos/${randomUUID()}/original`;
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      await put(
        await storage.presignUploadPart(key, uploadId, 2, 300),
        randomBytes(1 * MIB),
      );
      await put(
        await storage.presignUploadPart(key, uploadId, 1, 300),
        randomBytes(5 * MIB),
      );

      const parts = await storage.listParts(key, uploadId);

      expect(parts.map(({ partNumber, size }) => [partNumber, size])).toEqual([
        [1, 5 * MIB],
        [2, 1 * MIB],
      ]);
      expect(parts.every(({ etag }) => etag.length > 0)).toBe(true);
    });

    it('should complete the upload even when the parts are passed out of order', async () => {
      const key = `videos/${randomUUID()}/original`;
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
      const etag1 = await put(
        await storage.presignUploadPart(key, uploadId, 1, 300),
        randomBytes(5 * MIB),
      );
      const etag2 = await put(
        await storage.presignUploadPart(key, uploadId, 2, 300),
        randomBytes(1 * MIB),
      );

      await storage.completeMultipartUpload(key, uploadId, [
        { partNumber: 2, etag: etag2 },
        { partNumber: 1, etag: etag1 },
      ]);

      expect((await storage.headObject(key)).contentLength).toBe(6 * MIB);
    });

    it('should serve the object with the declared content type', async () => {
      const key = `videos/${randomUUID()}/original`;
      const uploadId = await storage.createMultipartUpload(key, 'video/webm');
      const etag = await put(
        await storage.presignUploadPart(key, uploadId, 1, 300),
        randomBytes(1 * MIB),
      );
      await storage.completeMultipartUpload(key, uploadId, [
        { partNumber: 1, etag },
      ]);

      const response = await fetch(await storage.presignGetObject(key, 300));

      expect(response.headers.get('content-type')).toBe('video/webm');
      await response.arrayBuffer();
    });

    it('should make the upload unusable after it is aborted', async () => {
      const key = `videos/${randomUUID()}/original`;
      const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

      await storage.abortMultipartUpload(key, uploadId);

      await expect(storage.listParts(key, uploadId)).rejects.toMatchObject({
        name: 'NoSuchUpload',
      });
    });
  });

  describe('presigned GET URLs', () => {
    const key = 'videos/range-video/original';
    const content = randomBytes(1 * MIB);

    beforeEach(async () => {
      await storage.putObject(key, content, 'video/mp4');
    });

    it('should answer a Range request with 206 and exactly the requested bytes', async () => {
      const url = await storage.presignGetObject(key, 300);

      const response = await fetch(url, { headers: { Range: 'bytes=0-99' } });
      const body = Buffer.from(await response.arrayBuffer());

      expect(response.status).toBe(206);
      expect(body).toHaveLength(100);
      expect(body.equals(content.subarray(0, 100))).toBe(true);
    });

    it('should return the encoded filename* in Content-Disposition for downloads', async () => {
      const contentDisposition =
        buildAttachmentContentDisposition('férias.mp4');
      const url = await storage.presignGetObject(key, 300, {
        contentDisposition,
      });

      const response = await fetch(url, { headers: { Range: 'bytes=0-9' } });
      await response.arrayBuffer();

      expect(response.headers.get('content-disposition')).toBe(
        contentDisposition,
      );
      expect(response.headers.get('content-disposition')).toContain(
        `filename*=UTF-8''f%C3%A9rias.mp4`,
      );
    });

    it('should serve an internal presigned URL to a server-side reader', async () => {
      const url = await storage.presignInternalGetObject(key, 300);

      const response = await fetch(url);
      const body = Buffer.from(await response.arrayBuffer());

      expect(response.status).toBe(200);
      expect(body.equals(content)).toBe(true);
    });

    it('should stop honouring the URL once it expired', async () => {
      const url = await storage.presignGetObject(key, 1);
      await new Promise((resolve) => setTimeout(resolve, 2500));

      const response = await fetch(url);
      await response.arrayBuffer();

      expect(response.status).toBe(403);
    });
  });

  describe('endpoint addressing', () => {
    let splitModule: TestingModule;
    let splitStorage: StorageService;

    beforeAll(async () => {
      // Presigning is a local computation: the public host is never contacted.
      splitModule = await createModule({
        publicEndpoint: 'http://public.streamtube.test:9100',
      });
      splitStorage = splitModule.get(StorageService);
    });

    afterAll(async () => {
      await splitModule.close();
    });

    it('should sign part and GET URLs for the public endpoint host', async () => {
      const partUrl = await splitStorage.presignUploadPart(
        'videos/x/original',
        'upload-id',
        1,
        300,
      );
      const getUrl = await splitStorage.presignGetObject(
        'videos/x/original',
        300,
      );

      expect(new URL(partUrl).host).toBe('public.streamtube.test:9100');
      expect(new URL(getUrl).host).toBe('public.streamtube.test:9100');
    });

    it('should sign worker URLs for the internal endpoint host', async () => {
      const url = await splitStorage.presignInternalGetObject(
        'videos/x/original',
        300,
      );

      expect(new URL(url).host).toBe(new URL(config.endpoint).host);
    });

    it('should not carry a payload checksum in presigned part URLs', async () => {
      const url = new URL(
        await splitStorage.presignUploadPart('videos/x/original', 'id', 1, 300),
      );

      expect(url.searchParams.has('x-amz-checksum-crc32')).toBe(false);
      expect(url.searchParams.has('x-amz-sdk-checksum-algorithm')).toBe(false);
    });
  });

  describe('deletePrefix', () => {
    it('should remove every object under the prefix and nothing outside it', async () => {
      await storage.putObject(
        'videos/a/original',
        Buffer.from('1'),
        'video/mp4',
      );
      await storage.putObject(
        'videos/a/thumbnail.jpg',
        Buffer.from('2'),
        'image/jpeg',
      );
      await storage.putObject(
        'videos/ab/original',
        Buffer.from('3'),
        'video/mp4',
      );
      await storage.putObject(
        'videos/b/original',
        Buffer.from('4'),
        'video/mp4',
      );

      await storage.deletePrefix('videos/a/');

      await expect(storage.headObject('videos/a/original')).rejects.toThrow();
      await expect(
        storage.headObject('videos/a/thumbnail.jpg'),
      ).rejects.toThrow();
      expect(await storage.headObject('videos/ab/original')).toEqual({
        contentLength: 1,
      });
      expect(await storage.headObject('videos/b/original')).toEqual({
        contentLength: 1,
      });
    });

    it('should delete more objects than fit in a single list page', async () => {
      const keys = Array.from({ length: 1005 }, (_, i) => `videos/many/${i}`);
      for (let i = 0; i < keys.length; i += 50) {
        await Promise.all(
          keys
            .slice(i, i + 50)
            .map((key) =>
              storage.putObject(key, Buffer.from('x'), 'text/plain'),
            ),
        );
      }

      await storage.deletePrefix('videos/many/');

      await expect(storage.headObject('videos/many/1004')).rejects.toThrow();
      await expect(storage.headObject('videos/many/0')).rejects.toThrow();
    }, 60000);

    it('should do nothing when the prefix has no objects', async () => {
      await expect(
        storage.deletePrefix('videos/none/'),
      ).resolves.toBeUndefined();
    });

    it.each(['', 'videos', 'videos/1'])(
      'should refuse the prefix "%s" because it is not a directory prefix',
      async (prefix) => {
        await expect(storage.deletePrefix(prefix)).rejects.toThrow(
          /must end with/,
        );
      },
    );
  });

  describe('bucket provisioning on module init', () => {
    const bucket = `streamtube-ensure-${randomUUID().slice(0, 8)}`;
    let probe: S3Client;

    beforeAll(() => {
      probe = module.get<S3Client>(INTERNAL_S3_CLIENT);
    });

    afterAll(async () => {
      const cleanup = await createModule({ bucket });
      await cleanup.get(StorageService).deletePrefix('keep/');
      await cleanup.close();
      await probe.send(new DeleteBucketCommand({ Bucket: bucket }));
    });

    const bucketExists = () =>
      probe.send(new HeadBucketCommand({ Bucket: bucket })).then(
        () => true,
        () => false,
      );

    it('should create the configured bucket when it is missing', async () => {
      expect(await bucketExists()).toBe(false);

      const fresh = await createModule({ bucket });
      await fresh.close();

      expect(await bucketExists()).toBe(true);
    });

    it('should start without error and keep the objects when the bucket already exists', async () => {
      const first = await createModule({ bucket });
      await first
        .get(StorageService)
        .putObject('keep/object.txt', Buffer.from('kept'), 'text/plain');

      const second = await createModule({ bucket });

      expect(
        await second.get(StorageService).headObject('keep/object.txt'),
      ).toEqual({ contentLength: 4 });
      await first.close();
      await second.close();
    });
  });
});
