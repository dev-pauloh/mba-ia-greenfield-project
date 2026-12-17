import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Test, type TestingModule } from '@nestjs/testing';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  MediaError,
  NoVideoStreamError,
  TransientMediaError,
} from './media.errors';
import { MediaModule } from './media.module';
import { MediaService } from './media.service';

const execFileAsync = promisify(execFile);
const KEY_PREFIX = 'media-spec/';
const URL_TTL_SECONDS = 300;
const JPEG_START = Buffer.from([0xff, 0xd8, 0xff]);
const JPEG_END = Buffer.from([0xff, 0xd9]);

/** Generates a fixture with `ffmpeg -f lavfi` and returns its bytes. */
async function generateFixture(
  directory: string,
  filename: string,
  ffmpegArgs: string[],
): Promise<Buffer> {
  const path = join(directory, filename);
  await execFileAsync('ffmpeg', ['-v', 'error', '-y', ...ffmpegArgs, path]);
  return readFile(path);
}

describe('MediaService (integration, real ffprobe/ffmpeg and MinIO)', () => {
  let module: TestingModule;
  let service: MediaService;
  let storage: StorageService;
  let workDir: string;
  let videoUrl: string;
  let audioOnlyUrl: string;
  let textUrl: string;
  let missingUrl: string;

  /** Uploads `body` to the test bucket and returns the URL the worker would read. */
  async function publish(
    name: string,
    body: Buffer,
    contentType: string,
  ): Promise<string> {
    const key = `${KEY_PREFIX}${name}`;
    await storage.putObject(key, body, contentType);
    return storage.presignInternalGetObject(key, URL_TTL_SECONDS);
  }

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [StorageModule, MediaModule],
    }).compile();
    await module.init();
    service = module.get(MediaService);
    storage = module.get(StorageService);
    workDir = await mkdtemp(join(tmpdir(), 'media-spec-'));

    const mp4 = await generateFixture(workDir, 'video.mp4', [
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
    const audioOnly = await generateFixture(workDir, 'audio.m4a', [
      '-f',
      'lavfi',
      '-i',
      'sine=duration=2',
      '-c:a',
      'aac',
    ]);

    videoUrl = await publish('video.mp4', mp4, 'video/mp4');
    audioOnlyUrl = await publish('audio.m4a', audioOnly, 'audio/mp4');
    textUrl = await publish(
      'notes.txt',
      Buffer.from('not a video\n'),
      'text/plain',
    );
    missingUrl = await storage.presignInternalGetObject(
      `${KEY_PREFIX}missing.mp4`,
      URL_TTL_SECONDS,
    );
  }, 60000);

  afterAll(async () => {
    await storage.deletePrefix(KEY_PREFIX);
    await rm(workDir, { recursive: true, force: true });
    await module.close();
  });

  describe('probe', () => {
    it('should report duration and the curated metadata of a 2 s 320x240 H.264 MP4', async () => {
      const result = await service.probe(videoUrl);

      expect(result.duration).toBeCloseTo(2, 0);
      expect(result.metadata).toMatchObject({
        width: 320,
        height: 240,
        video_codec: 'h264',
      });
      expect(result.metadata.container_format).toContain('mp4');
      expect(result.metadata.bitrate).toBeGreaterThan(0);
      expect(Object.keys(result.metadata).sort()).toEqual([
        'bitrate',
        'container_format',
        'height',
        'video_codec',
        'width',
      ]);
    });

    it('should fail with NoVideoStreamError for an audio-only file', async () => {
      await expect(service.probe(audioOnlyUrl)).rejects.toBeInstanceOf(
        NoVideoStreamError,
      );
    });

    it('should fail with NoVideoStreamError for a file that is not media', async () => {
      await expect(service.probe(textUrl)).rejects.toBeInstanceOf(
        NoVideoStreamError,
      );
    });

    it('should classify NoVideoStreamError as permanent', async () => {
      const error = await service.probe(audioOnlyUrl).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(MediaError);
      expect((error as MediaError).permanent).toBe(true);
    });

    it('should fail with a transient error for an unreachable URL', async () => {
      const error = await service
        .probe('http://minio:1/unreachable.mp4')
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(TransientMediaError);
      expect((error as MediaError).permanent).toBe(false);
    });

    it('should fail with a transient error when the object does not exist (HTTP 404)', async () => {
      await expect(service.probe(missingUrl)).rejects.toBeInstanceOf(
        TransientMediaError,
      );
    });

    it('should refuse protocols outside the whitelist', async () => {
      // `file:` would otherwise let a crafted upload make ffmpeg read local files.
      const error = await service
        .probe('file:///etc/hostname')
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(TransientMediaError);
      expect((error as Error).message).toContain('not on whitelist');
    });
  });

  describe('captureThumbnail', () => {
    it('should return a JPEG', async () => {
      const jpeg = await service.captureThumbnail(videoUrl, 2);

      expect(jpeg.subarray(0, 3).equals(JPEG_START)).toBe(true);
      expect(jpeg.subarray(-2).equals(JPEG_END)).toBe(true);
    });

    it('should fall back to the first frame when the position is past the end', async () => {
      // A wrong duration puts the 10% mark (50 s) beyond the 2 s clip.
      const jpeg = await service.captureThumbnail(videoUrl, 500);

      expect(jpeg.subarray(0, 3).equals(JPEG_START)).toBe(true);
    });

    it('should grab the first frame when the duration is unknown', async () => {
      const jpeg = await service.captureThumbnail(videoUrl, Number.NaN);

      expect(jpeg.subarray(0, 3).equals(JPEG_START)).toBe(true);
    });

    it('should fail with NoVideoStreamError for a file without video', async () => {
      await expect(
        service.captureThumbnail(audioOnlyUrl, 2),
      ).rejects.toBeInstanceOf(NoVideoStreamError);
    });

    it('should fail with a transient error for an unreachable URL', async () => {
      await expect(
        service.captureThumbnail('http://minio:1/unreachable.mp4', 2),
      ).rejects.toBeInstanceOf(TransientMediaError);
    });
  });

  describe('timeout', () => {
    class ShortTimeoutMediaService extends MediaService {
      protected override readonly commandTimeoutMs = 500;
    }

    let silentServer: Server;
    const sockets = new Set<Socket>();
    let silentUrl: string;

    beforeAll(async () => {
      // Accepts connections and never answers, like a stalled storage.
      silentServer = createServer((socket) => {
        sockets.add(socket);
        socket.on('error', () => undefined);
      });
      await new Promise<void>((resolve) =>
        silentServer.listen(0, '127.0.0.1', resolve),
      );
      const address = silentServer.address() as { port: number };
      silentUrl = `http://127.0.0.1:${address.port}/stalled.mp4`;
    });

    afterAll(async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => silentServer.close(resolve));
    });

    it.each(['probe', 'captureThumbnail'] as const)(
      'should fail %s with a transient error when the command times out',
      async (method) => {
        const slow = new ShortTimeoutMediaService();

        const error = await (
          method === 'probe'
            ? slow.probe(silentUrl)
            : slow.captureThumbnail(silentUrl, 2)
        ).catch((e: unknown) => e);

        expect(error).toBeInstanceOf(TransientMediaError);
        expect((error as Error).message).toContain('timed out');
      },
    );
  });
});
