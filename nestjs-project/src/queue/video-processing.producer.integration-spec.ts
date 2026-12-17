import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import queueConfig from '../config/queue.config';
import {
  VIDEO_PROCESS_JOB,
  VIDEO_PROCESSING_QUEUE,
  type VideoProcessJobData,
} from './queue.constants';
import { QueueModule } from './queue.module';
import { VideoProcessingProducer } from './video-processing.producer';

const ALL_STATES = [
  'waiting',
  'active',
  'delayed',
  'completed',
  'failed',
] as const;

describe('VideoProcessingProducer (integration, real Redis)', () => {
  let module: TestingModule;
  let producer: VideoProcessingProducer;
  let queue: Queue<VideoProcessJobData>;
  const config = queueConfig();

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [QueueModule],
    }).compile();
    producer = module.get(VideoProcessingProducer);
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
  });

  it('should add a video.process job whose id is the video id and whose payload is { videoId }', async () => {
    const videoId = randomUUID();

    await producer.enqueue(videoId);

    const job = await queue.getJob(videoId);
    expect(job).toBeDefined();
    expect(job!.id).toBe(videoId);
    expect(job!.name).toBe(VIDEO_PROCESS_JOB);
    expect(job!.data).toEqual({ videoId });
    expect(await job!.getState()).toBe('waiting');
  });

  it('should create the job with 3 attempts and exponential backoff using the configured delay', async () => {
    const videoId = randomUUID();

    await producer.enqueue(videoId);

    const job = await queue.getJob(videoId);
    expect(job!.opts.attempts).toBe(3);
    expect(job!.opts.backoff).toEqual({
      type: 'exponential',
      delay: config.backoffDelayMs,
    });
    // The test environment shortens the backoff (set-test-env.ts).
    expect(config.backoffDelayMs).toBe(100);
  });

  it('should leave a single job when the same video is enqueued twice', async () => {
    const videoId = randomUUID();

    await producer.enqueue(videoId);
    await producer.enqueue(videoId);

    const jobs = await queue.getJobs([...ALL_STATES]);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].id).toBe(videoId);
  });

  it('should keep one job per distinct video', async () => {
    await producer.enqueue(randomUUID());
    await producer.enqueue(randomUUID());

    expect(await queue.getJobs([...ALL_STATES])).toHaveLength(2);
  });

  it('should not show test jobs under the default or the production queue prefix', async () => {
    const videoId = randomUUID();
    await producer.enqueue(videoId);

    expect(config.prefix).toBe('streamtube-test');
    for (const prefix of ['bull', 'streamtube']) {
      const otherNamespace = new Queue(VIDEO_PROCESSING_QUEUE, {
        connection: { host: config.host, port: config.port },
        prefix,
      });
      try {
        expect(await otherNamespace.getJob(videoId)).toBeUndefined();
      } finally {
        await otherNamespace.close();
      }
    }
  });
});
