import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Video, VideoStatus } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const TEN_GIB = 10_737_418_240;

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let channelRepository: Repository<Channel>;
  let channel: Channel;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    videoRepository = dataSource.getRepository(Video);
    channelRepository = dataSource.getRepository(Channel);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource.getRepository(User).save(
      dataSource.getRepository(User).create({
        email: 'video_owner@example.com',
        password: 'hashed',
      }),
    );
    channel = await channelRepository.save(
      channelRepository.create({
        name: 'Owner Channel',
        nickname: 'owner_channel',
        user_id: user.id,
      }),
    );
  });

  const buildVideo = (overrides: Partial<Video> = {}): Video =>
    videoRepository.create({
      public_id: 'abcdefghijk',
      channel_id: channel.id,
      title: 'My video',
      original_filename: 'my-video.mp4',
      size_bytes: 1024,
      mime_type: 'video/mp4',
      storage_key: 'videos/some-id/original',
      ...overrides,
    });

  it('should default status to draft and leave result columns null', async () => {
    const saved = await videoRepository.save(buildVideo());

    const found = await videoRepository.findOneByOrFail({ id: saved.id });
    expect(found.status).toBe(VideoStatus.Draft);
    expect(found.description).toBeNull();
    expect(found.failure_reason).toBeNull();
    expect(found.upload_id).toBeNull();
    expect(found.thumbnail_key).toBeNull();
    expect(found.duration).toBeNull();
    expect(found.metadata).toBeNull();
    expect(found.created_at).toBeInstanceOf(Date);
    expect(found.updated_at).toBeInstanceOf(Date);
  });

  it('should reject two videos with the same public_id', async () => {
    await videoRepository.save(buildVideo());

    await expect(videoRepository.save(buildVideo())).rejects.toThrow(
      /unique|duplicate/i,
    );
  });

  it('should reject a status outside the enum', async () => {
    await expect(
      videoRepository.save(
        buildVideo({ status: 'published' as unknown as VideoStatus }),
      ),
    ).rejects.toThrow();
  });

  it('should reject a video without a channel', async () => {
    await expect(
      videoRepository.save(
        buildVideo({
          channel_id: '00000000-0000-4000-8000-000000000000',
        }),
      ),
    ).rejects.toThrow(/foreign key/i);
  });

  it('should block deleting a channel that owns videos (ON DELETE RESTRICT)', async () => {
    await videoRepository.save(buildVideo());

    await expect(
      dataSource.query('DELETE FROM "channels" WHERE id = $1', [channel.id]),
    ).rejects.toThrow(/foreign key/i);
  });

  it('should read size_bytes back as a number, including 10 GiB', async () => {
    const saved = await videoRepository.save(
      buildVideo({ size_bytes: TEN_GIB }),
    );

    const found = await videoRepository.findOneByOrFail({ id: saved.id });
    expect(found.size_bytes).toBe(TEN_GIB);
    expect(typeof found.size_bytes).toBe('number');
  });

  it('should round-trip the jsonb metadata and the duration', async () => {
    const metadata = {
      width: 1920,
      height: 1080,
      video_codec: 'h264',
      container_format: 'mov,mp4,m4a,3gp,3g2,mj2',
      bitrate: 4_500_000,
    };
    const saved = await videoRepository.save(
      buildVideo({ metadata, duration: 12.345 }),
    );

    const found = await videoRepository.findOneByOrFail({ id: saved.id });
    expect(found.metadata).toEqual(metadata);
    expect(found.duration).toBe(12.345);
  });

  it('should load the owning channel and the channel videos', async () => {
    const saved = await videoRepository.save(buildVideo());

    const video = await videoRepository.findOneOrFail({
      where: { id: saved.id },
      relations: ['channel'],
    });
    expect(video.channel.id).toBe(channel.id);

    const owner = await channelRepository.findOneOrFail({
      where: { id: channel.id },
      relations: ['videos'],
    });
    expect(owner.videos.map((v) => v.id)).toEqual([saved.id]);
  });
});
