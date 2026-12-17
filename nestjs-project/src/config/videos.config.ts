import { registerAs } from '@nestjs/config';

/** 10 GiB. A hard limit, not an environment setting. */
export const VIDEO_MAX_SIZE_BYTES = 10_737_418_240;

export const DEFAULT_VIDEO_ALLOWED_MIME_TYPES =
  'video/mp4,video/quicktime,video/webm,video/x-matroska';

export default registerAs('videos', () => ({
  maxSizeBytes: VIDEO_MAX_SIZE_BYTES,
  uploadPartSize: parseInt(process.env.UPLOAD_PART_SIZE || '67108864', 10),
  allowedMimeTypes: (
    process.env.VIDEO_ALLOWED_MIME_TYPES || DEFAULT_VIDEO_ALLOWED_MIME_TYPES
  )
    .split(',')
    .map((mime) => mime.trim())
    .filter(Boolean),
  partUrlTtlSeconds: parseInt(
    process.env.UPLOAD_PART_URL_TTL_SECONDS || '86400',
    10,
  ),
  streamUrlTtlSeconds: parseInt(
    process.env.STREAM_URL_TTL_SECONDS || '14400',
    10,
  ),
  downloadUrlTtlSeconds: parseInt(
    process.env.DOWNLOAD_URL_TTL_SECONDS || '300',
    10,
  ),
}));
