import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { type Job, UnrecoverableError } from 'bullmq';
import { NoVideoStreamError, TransientMediaError } from '../media/media.errors';
import { MediaService } from '../media/media.service';
import type { VideoProcessJobData } from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { VideoStatus } from '../videos/entities/video.entity';
import { VideosService } from '../videos/videos.service';
import {
  ATTEMPTS_EXHAUSTED_REASON,
  MEDIA_READ_URL_TTL_SECONDS,
  NO_VIDEO_STREAM_REASON,
  VideoProcessor,
} from './video.processor';

const VIDEO_ID = 'video-1';
const SIGNED_URL =
  'http://minio:9000/bucket/videos/video-1/original?X-Amz-Signature=secret';

function jobWith(
  attemptsMade: number,
  opts: { attempts?: number } = { attempts: 3 },
): Job<VideoProcessJobData> {
  return {
    data: { videoId: VIDEO_ID },
    attemptsMade,
    opts,
  } as unknown as Job<VideoProcessJobData>;
}

describe('VideoProcessor', () => {
  let processor: VideoProcessor;
  const videos = {
    findById: jest.fn(),
    markReady: jest.fn(),
    markFailed: jest.fn(),
  };
  const storage = {
    presignInternalGetObject: jest.fn(),
    putObject: jest.fn(),
  };
  const media = { probe: jest.fn(), captureThumbnail: jest.fn() };

  const probeResult = {
    duration: 2,
    metadata: {
      width: 320,
      height: 240,
      video_codec: 'h264',
      container_format: 'mov,mp4,m4a,3gp,3g2,mj2',
      bitrate: 128000,
    },
  };
  const jpeg = Buffer.from([0xff, 0xd8, 0xff]);

  beforeEach(async () => {
    jest.resetAllMocks();
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    videos.findById.mockResolvedValue({
      id: VIDEO_ID,
      status: VideoStatus.Processing,
      storage_key: 'videos/video-1/original',
    });
    videos.markReady.mockResolvedValue(true);
    videos.markFailed.mockResolvedValue(true);
    storage.presignInternalGetObject.mockResolvedValue(SIGNED_URL);
    storage.putObject.mockResolvedValue(undefined);
    media.probe.mockResolvedValue(probeResult);
    media.captureThumbnail.mockResolvedValue(jpeg);

    const module = await Test.createTestingModule({
      providers: [
        VideoProcessor,
        { provide: VideosService, useValue: videos },
        { provide: StorageService, useValue: storage },
        { provide: MediaService, useValue: media },
      ],
    }).compile();
    processor = module.get(VideoProcessor);
  });

  describe('process', () => {
    it('should probe, store the thumbnail and mark the video ready', async () => {
      await processor.process(jobWith(0));

      expect(storage.presignInternalGetObject).toHaveBeenCalledWith(
        'videos/video-1/original',
        MEDIA_READ_URL_TTL_SECONDS,
      );
      expect(media.probe).toHaveBeenCalledWith(SIGNED_URL);
      expect(media.captureThumbnail).toHaveBeenCalledWith(SIGNED_URL, 2);
      expect(storage.putObject).toHaveBeenCalledWith(
        'videos/video-1/thumbnail.jpg',
        jpeg,
        'image/jpeg',
      );
      expect(videos.markReady).toHaveBeenCalledWith(VIDEO_ID, {
        duration: 2,
        metadata: probeResult.metadata,
        thumbnailKey: 'videos/video-1/thumbnail.jpg',
      });
    });

    it('should store the thumbnail before marking the video ready', async () => {
      const order: string[] = [];
      storage.putObject.mockImplementation(() => {
        order.push('putObject');
        return Promise.resolve();
      });
      videos.markReady.mockImplementation(() => {
        order.push('markReady');
        return Promise.resolve(true);
      });

      await processor.process(jobWith(0));

      expect(order).toEqual(['putObject', 'markReady']);
    });

    it('should grab the first frame when the container declares no duration', async () => {
      media.probe.mockResolvedValue({ ...probeResult, duration: null });

      await processor.process(jobWith(0));

      expect(media.captureThumbnail).toHaveBeenCalledWith(SIGNED_URL, 0);
      expect(videos.markReady).toHaveBeenCalledWith(
        VIDEO_ID,
        expect.objectContaining({ duration: null }),
      );
    });

    it('should finish without changes when the video does not exist', async () => {
      videos.findById.mockResolvedValue(null);

      await expect(processor.process(jobWith(0))).resolves.toBeUndefined();

      expect(media.probe).not.toHaveBeenCalled();
      expect(videos.markReady).not.toHaveBeenCalled();
    });

    it.each([VideoStatus.Draft, VideoStatus.Ready, VideoStatus.Failed])(
      'should finish without changes when the video is %s',
      async (status) => {
        videos.findById.mockResolvedValue({ id: VIDEO_ID, status });

        await expect(processor.process(jobWith(0))).resolves.toBeUndefined();

        expect(storage.presignInternalGetObject).not.toHaveBeenCalled();
        expect(media.probe).not.toHaveBeenCalled();
        expect(videos.markReady).not.toHaveBeenCalled();
      },
    );

    it('should not fail the job when the video left processing while it was read', async () => {
      videos.markReady.mockResolvedValue(false);

      await expect(processor.process(jobWith(0))).resolves.toBeUndefined();
    });

    it('should turn a missing video stream into an UnrecoverableError with a curated message', async () => {
      media.probe.mockRejectedValue(
        new NoVideoStreamError(`Not a readable video: ${SIGNED_URL}: bad`),
      );

      const error = await processor
        .process(jobWith(0))
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(UnrecoverableError);
      expect((error as Error).message).toBe(NO_VIDEO_STREAM_REASON);
      expect(storage.putObject).not.toHaveBeenCalled();
    });

    it('should treat a thumbnail without a decodable frame as unrecoverable too', async () => {
      media.captureThumbnail.mockRejectedValue(
        new NoVideoStreamError('no frame'),
      );

      await expect(processor.process(jobWith(0))).rejects.toBeInstanceOf(
        UnrecoverableError,
      );
    });

    it('should rethrow a transient failure as a retryable error without the signed URL', async () => {
      media.probe.mockRejectedValue(
        new TransientMediaError(
          `ffprobe failed: ${SIGNED_URL}: Connection refused`,
        ),
      );

      const error = await processor
        .process(jobWith(0))
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(UnrecoverableError);
      expect((error as Error).message).toContain('Connection refused');
      expect((error as Error).message).not.toContain('http');
      expect((error as Error).message).not.toContain('X-Amz');
      expect(videos.markReady).not.toHaveBeenCalled();
    });

    it('should not log the signed URL when a transient failure is reported', async () => {
      media.probe.mockRejectedValue(
        new TransientMediaError(`ffprobe failed: ${SIGNED_URL}: timed out`),
      );

      await processor.process(jobWith(0)).catch(() => undefined);

      const logged = JSON.stringify(
        (Logger.prototype.warn as jest.Mock).mock.calls,
      );
      expect(logged).toContain('timed out');
      expect(logged).not.toContain('X-Amz');
    });

    it('should let a storage failure while saving the thumbnail be retried', async () => {
      storage.putObject.mockRejectedValue(new Error('S3 down'));

      const error = await processor
        .process(jobWith(0))
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(UnrecoverableError);
      expect(videos.markReady).not.toHaveBeenCalled();
    });
  });

  describe('onFailed', () => {
    it('should ignore an intermediate failure that will be retried', async () => {
      await processor.onFailed(jobWith(1), new Error('transient'));
      await processor.onFailed(jobWith(2), new Error('transient'));

      expect(videos.markFailed).not.toHaveBeenCalled();
    });

    it('should mark the video failed at once for an unrecoverable error', async () => {
      await processor.onFailed(
        jobWith(1),
        new UnrecoverableError(NO_VIDEO_STREAM_REASON),
      );

      expect(videos.markFailed).toHaveBeenCalledTimes(1);
      expect(videos.markFailed).toHaveBeenCalledWith(
        VIDEO_ID,
        NO_VIDEO_STREAM_REASON,
      );
    });

    it('should mark the video failed when the attempts are exhausted', async () => {
      await processor.onFailed(jobWith(3), new Error('transient'));

      expect(videos.markFailed).toHaveBeenCalledWith(
        VIDEO_ID,
        ATTEMPTS_EXHAUSTED_REASON,
      );
    });

    it('should treat a job without an attempts option as a single attempt', async () => {
      await processor.onFailed(jobWith(1, {}), new Error('boom'));

      expect(videos.markFailed).toHaveBeenCalledWith(
        VIDEO_ID,
        ATTEMPTS_EXHAUSTED_REASON,
      );
    });

    it('should never record the raw error message as the reason', async () => {
      await processor.onFailed(
        jobWith(3),
        new Error(`ffprobe failed: ${SIGNED_URL}: Connection refused`),
      );

      const [, reason] = videos.markFailed.mock.calls[0] as [string, string];
      expect(reason).not.toContain('http');
      expect(reason).not.toContain('minio');
      expect(reason).not.toContain('ffprobe');
    });

    it('should do nothing when the event carries no job', async () => {
      await processor.onFailed(undefined, new Error('stalled'));

      expect(videos.markFailed).not.toHaveBeenCalled();
    });

    it('should log and not throw when the failed state cannot be recorded', async () => {
      videos.markFailed.mockRejectedValue(new Error('db down'));

      await expect(
        processor.onFailed(jobWith(3), new Error('transient')),
      ).resolves.toBeUndefined();

      expect(Logger.prototype.error).toHaveBeenCalled();
    });
  });
});
