import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker/worker.module';

/** Entrypoint of the video worker: an application context, no HTTP server. */
async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  // SIGTERM/SIGINT close the app, which closes the BullMQ worker.
  app.enableShutdownHooks();
  new Logger('VideoWorker').log('Video worker started');
}
void bootstrap();
