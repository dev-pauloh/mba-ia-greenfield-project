/**
 * Jest `setupFiles` entry (runs after `dotenv/config`). Forces the namespaces
 * that isolate test runs from the Compose services' dev data, so a developer's
 * `.env` can never point a test at the dev bucket or the worker's queue.
 *
 * - dedicated bucket and queue prefix: the Compose worker never sees test jobs
 * - public endpoint = internal host: presigned URLs are reachable from inside
 *   the nestjs-api container, where tests run
 * - 5 MiB parts (the S3 minimum) and a short backoff keep the suites fast
 */
process.env.S3_BUCKET = 'streamtube-media-test';
if (process.env.S3_ENDPOINT) {
  process.env.S3_PUBLIC_ENDPOINT = process.env.S3_ENDPOINT;
}
process.env.QUEUE_PREFIX = 'streamtube-test';
process.env.QUEUE_BACKOFF_DELAY_MS = '100';
process.env.UPLOAD_PART_SIZE = '5242880';
