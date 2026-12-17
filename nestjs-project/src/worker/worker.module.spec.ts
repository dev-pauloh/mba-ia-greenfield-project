import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { Channel } from '../channels/entities/channel.entity';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { VideoProcessor } from './video.processor';
import { WorkerModule } from './worker.module';

describe('WorkerModule', () => {
  it('should compile against the real database with every entity the graph needs', async () => {
    const module = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    await module.init();

    const dataSource = module.get(DataSource);
    // Resolving each target initialises its metadata and its relations: this is
    // what fails when `User` (needed by `Channel`'s one-to-one) is missing.
    for (const entity of [Video, Channel, User]) {
      expect(dataSource.getMetadata(entity).relations).toBeDefined();
    }
    expect(module.get(VideoProcessor)).toBeInstanceOf(VideoProcessor);

    await module.close();
  }, 30000);
});
