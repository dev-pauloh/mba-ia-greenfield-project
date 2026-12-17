import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { type Job, UnrecoverableError } from 'bullmq';
import { MediaError } from '../media/media.errors';
import { MediaService } from '../media/media.service';
import {
  VIDEO_PROCESSING_QUEUE,
  type VideoProcessJobData,
} from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { VideoStatus } from '../videos/entities/video.entity';
import { VideosService } from '../videos/videos.service';

/**
 * How long the presigned URL ffprobe/ffmpeg read from stays valid. Generous
 * because large files with a trailing index are read slowly; each attempt
 * signs a fresh one.
 */
export const MEDIA_READ_URL_TTL_SECONDS = 3600;

/** Reasons stored in `videos.failure_reason`: curated, never raw tool output. */
export const NO_VIDEO_STREAM_REASON = 'The file has no decodable video stream';
export const ATTEMPTS_EXHAUSTED_REASON =
  'Video processing failed after exhausting all attempts';

const thumbnailKeyOf = (videoId: string): string =>
  `videos/${videoId}/thumbnail.jpg`;

/** ffprobe/ffmpeg messages embed the presigned URL they were given. */
function redactUrls(message: string): string {
  return message.replace(/https?:\/\/\S+/g, '<url>');
}

/**
 * Consumes `video.process`: reads the original through a presigned URL,
 * extracts duration, metadata and a thumbnail, and hands the outcome to the
 * videos module. It never writes `status` itself.
 */
@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessor.name);

  constructor(
    private readonly videosService: VideosService,
    private readonly storageService: StorageService,
    private readonly mediaService: MediaService,
  ) {
    super();
  }

  async process(job: Job<VideoProcessJobData>): Promise<void> {
    const { videoId } = job.data;
    const video = await this.videosService.findById(videoId);

    // Redelivery after a terminal state, or a row removed meanwhile: nothing to do.
    if (!video || video.status !== VideoStatus.Processing) {
      this.logger.log(
        `Skipping video ${videoId}: ${video ? `status is ${video.status}` : 'not found'}`,
      );
      return;
    }

    const url = await this.storageService.presignInternalGetObject(
      video.storage_key,
      MEDIA_READ_URL_TTL_SECONDS,
    );
    const { probe, thumbnail } = await this.readMedia(job, url);

    const thumbnailKey = thumbnailKeyOf(video.id);
    await this.storageService.putObject(thumbnailKey, thumbnail, 'image/jpeg');
    const changed = await this.videosService.markReady(video.id, {
      duration: probe.duration,
      metadata: probe.metadata,
      thumbnailKey,
    });
    if (!changed) {
      this.logger.warn(`Video ${videoId} left processing while it was read`);
    }
  }

  /**
   * Final failure: the error is unrecoverable, or the attempts are spent.
   * Intermediate failures are retried by the queue and change nothing.
   */
  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<VideoProcessJobData> | undefined,
    error: Error,
  ): Promise<void> {
    if (!job) return;

    const unrecoverable = error instanceof UnrecoverableError;
    const exhausted = job.attemptsMade >= (job.opts.attempts ?? 1);
    if (!unrecoverable && !exhausted) return;

    const { videoId } = job.data;
    const reason = unrecoverable
      ? NO_VIDEO_STREAM_REASON
      : ATTEMPTS_EXHAUSTED_REASON;
    try {
      await this.videosService.markFailed(videoId, reason);
    } catch (markError) {
      // An event handler must not crash the worker; the job stays in the failed set.
      this.logger.error(
        `Could not mark video ${videoId} as failed`,
        markError instanceof Error ? markError.stack : String(markError),
      );
    }
  }

  private async readMedia(job: Job<VideoProcessJobData>, url: string) {
    try {
      const probe = await this.mediaService.probe(url);
      const thumbnail = await this.mediaService.captureThumbnail(
        url,
        probe.duration ?? 0,
      );
      return { probe, thumbnail };
    } catch (error) {
      if (error instanceof MediaError && error.permanent) {
        // The message is deliberately fixed: it ends up in Redis and in logs.
        throw new UnrecoverableError(NO_VIDEO_STREAM_REASON);
      }
      const message = redactUrls(
        error instanceof Error ? error.message : String(error),
      );
      this.logger.warn(
        `Video ${job.data.videoId}, attempt ${job.attemptsMade + 1}: ${message}`,
      );
      throw new Error(message);
    }
  }
}
