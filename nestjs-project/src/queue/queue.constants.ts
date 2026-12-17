export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const VIDEO_PROCESS_JOB = 'video.process';

/** Total tries per job, first run included (BullMQ `attempts`). */
export const VIDEO_PROCESS_ATTEMPTS = 3;

export interface VideoProcessJobData {
  videoId: string;
}
