import { registerAs } from '@nestjs/config';

export default registerAs('queue', () => ({
  host: process.env.REDIS_HOST!,
  port: parseInt(process.env.REDIS_PORT || '6379', 10),
  prefix: process.env.QUEUE_PREFIX || 'streamtube',
  backoffDelayMs: parseInt(process.env.QUEUE_BACKOFF_DELAY_MS || '10000', 10),
}));
