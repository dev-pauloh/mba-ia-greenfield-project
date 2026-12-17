import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import type { Queue } from 'bullmq';
import queueConfig from '../config/queue.config';
import {
  VIDEO_PROCESS_ATTEMPTS,
  VIDEO_PROCESS_JOB,
  VIDEO_PROCESSING_QUEUE,
  type VideoProcessJobData,
} from './queue.constants';

@Injectable()
export class VideoProcessingProducer {
  constructor(
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly queue: Queue<VideoProcessJobData>,
    @Inject(queueConfig.KEY)
    private readonly config: ConfigType<typeof queueConfig>,
  ) {}

  /**
   * Enqueues the `video.process` job. `jobId = videoId`, so enqueueing the same
   * video again is a no-op while its job still exists in the queue.
   */
  async enqueue(videoId: string): Promise<void> {
    await this.queue.add(
      VIDEO_PROCESS_JOB,
      { videoId },
      {
        jobId: videoId,
        attempts: VIDEO_PROCESS_ATTEMPTS,
        backoff: { type: 'exponential', delay: this.config.backoffDelayMs },
      },
    );
  }
}
