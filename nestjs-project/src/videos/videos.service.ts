import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import type { Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { isPgUniqueViolationOnColumn } from '../common/database/pg-errors.util';
import videosConfig from '../config/videos.config';
import { StorageService } from '../storage/storage.service';
import type { InitiateUploadDto } from './dto/initiate-upload.dto';
import type { InitiateUploadResponseDto } from './dto/initiate-upload-response.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { computePartPlan } from './part-plan.util';
import { generatePublicId } from './public-id.util';

const PUBLIC_ID_COLUMN = 'public_id';
const MAX_PUBLIC_ID_ATTEMPTS = 5;

/** `filename` without its extension, or the whole name when nothing is left. */
function deriveTitle(filename: string): string {
  const extensionStart = filename.lastIndexOf('.');
  return extensionStart > 0 ? filename.slice(0, extensionStart) : filename;
}

@Injectable()
export class VideosService {
  private readonly logger = new Logger(VideosService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    @Inject(videosConfig.KEY)
    private readonly config: ConfigType<typeof videosConfig>,
  ) {}

  /**
   * Pre-registers the video as a draft in the user's channel, opens the S3
   * multipart upload and returns one presigned URL per part. If anything fails
   * after the draft exists, the draft (and the multipart upload) is removed.
   */
  async initiate(
    userId: string,
    dto: InitiateUploadDto,
  ): Promise<InitiateUploadResponseDto> {
    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) {
      // Registration always creates the channel, so this is a broken invariant.
      throw new Error(`User ${userId} has no channel`);
    }

    const video = await this.insertDraft(channel.id, dto);
    let uploadId: string | undefined;

    try {
      uploadId = await this.storageService.createMultipartUpload(
        video.storage_key,
        dto.content_type,
      );
      await this.videoRepository.update(video.id, { upload_id: uploadId });

      const partSize = this.config.uploadPartSize;
      const plan = computePartPlan(dto.size, partSize);
      const parts = await Promise.all(
        plan.parts.map(async ({ partNumber }) => ({
          part_number: partNumber,
          url: await this.storageService.presignUploadPart(
            video.storage_key,
            uploadId!,
            partNumber,
            this.config.partUrlTtlSeconds,
          ),
        })),
      );

      return {
        public_id: video.public_id,
        status: VideoStatus.Draft,
        part_size: partSize,
        part_count: plan.partCount,
        parts,
      };
    } catch (error) {
      await this.discardDraft(video, uploadId);
      throw error;
    }
  }

  private async insertDraft(
    channelId: string,
    dto: InitiateUploadDto,
  ): Promise<Video> {
    // The id is chosen up front because the storage key embeds it.
    const id = randomUUID();

    for (let attempt = 1; ; attempt++) {
      try {
        return await this.videoRepository.save(
          this.videoRepository.create({
            id,
            public_id: generatePublicId(),
            channel_id: channelId,
            title: deriveTitle(dto.filename),
            status: VideoStatus.Draft,
            original_filename: dto.filename,
            size_bytes: dto.size,
            mime_type: dto.content_type,
            storage_key: `videos/${id}/original`,
          }),
        );
      } catch (error) {
        const retry =
          isPgUniqueViolationOnColumn(error, PUBLIC_ID_COLUMN) &&
          attempt < MAX_PUBLIC_ID_ATTEMPTS;
        if (!retry) throw error;
      }
    }
  }

  /** Compensation: failures here are logged so they never mask the original error. */
  private async discardDraft(
    video: Video,
    uploadId: string | undefined,
  ): Promise<void> {
    if (uploadId) {
      try {
        await this.storageService.abortMultipartUpload(
          video.storage_key,
          uploadId,
        );
      } catch (error) {
        this.logCompensationFailure(
          `Could not abort multipart upload of video ${video.id}`,
          error,
        );
      }
    }
    try {
      await this.videoRepository.delete({ id: video.id });
    } catch (error) {
      this.logCompensationFailure(
        `Could not delete draft video ${video.id}`,
        error,
      );
    }
  }

  private logCompensationFailure(message: string, error: unknown): void {
    this.logger.error(
      message,
      error instanceof Error ? error.stack : String(error),
    );
  }
}
