import { Module } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Channel } from '../channels/entities/channel.entity';
import databaseConfig from '../config/database.config';
import { envValidationSchema } from '../config/env.validation';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import videosConfig from '../config/videos.config';
import { MediaModule } from '../media/media.module';
import { QueueModule } from '../queue/queue.module';
import { StorageModule } from '../storage/storage.module';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { VideosModule } from '../videos/videos.module';
import { VideoProcessor } from './video.processor';

/**
 * Module graph of the video worker process: no HTTP server, only what the
 * processor needs. It is the one place that registers `VideoProcessor`, so the
 * API process produces jobs and never consumes them.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [databaseConfig, queueConfig, storageConfig, videosConfig],
      validationSchema: envValidationSchema,
      validationOptions: { allowUnknown: true, abortEarly: false },
    }),
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [databaseConfig.KEY],
      useFactory: (dbConfig: ConfigType<typeof databaseConfig>) => ({
        type: 'postgres',
        host: dbConfig.host,
        port: dbConfig.port,
        username: dbConfig.username,
        password: dbConfig.password,
        database: dbConfig.name,
        // Not autoLoadEntities: the API gets `User` through AuthModule, which
        // the worker does not load, yet `Channel`'s one-to-one needs it.
        entities: [Video, Channel, User],
        synchronize: false,
      }),
    }),
    VideosModule,
    StorageModule,
    MediaModule,
    QueueModule,
  ],
  providers: [VideoProcessor],
})
export class WorkerModule {}
