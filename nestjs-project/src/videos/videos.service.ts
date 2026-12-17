import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import type { Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { isPgUniqueViolationOnColumn } from '../common/database/pg-errors.util';
import {
  InvalidVideoStatusException,
  UploadIncompleteException,
  VideoNotFoundException,
  VideoNotReadyException,
} from '../common/exceptions/domain.exception';
import videosConfig from '../config/videos.config';
import { buildAttachmentContentDisposition } from '../storage/content-disposition.util';
import { VideoProcessingProducer } from '../queue/video-processing.producer';
import {
  type PresignGetObjectOptions,
  StorageService,
  type UploadedPart,
} from '../storage/storage.service';
import type { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import type { MediaUrlResponseDto } from './dto/media-url-response.dto';
import type { InitiateUploadDto } from './dto/initiate-upload.dto';
import type { InitiateUploadResponseDto } from './dto/initiate-upload-response.dto';
import { VideoResponseDto } from './dto/video-response.dto';
import {
  Video,
  type VideoMetadata,
  VideoStatus,
} from './entities/video.entity';
import { computePartPlan } from './part-plan.util';
import { generatePublicId, isValidPublicId } from './public-id.util';

/** What a successful processing run produces for a video. */
export interface ProcessingResult {
  duration: number | null;
  metadata: VideoMetadata;
  thumbnailKey: string;
}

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
    private readonly videoProcessingProducer: VideoProcessingProducer,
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

  /**
   * The video with this `publicId` when it belongs to the user's channel.
   * Malformed ids, unknown videos and other users' videos are indistinguishable:
   * all of them are `VideoNotFoundException`.
   */
  async findOwnedByPublicId(publicId: string, userId: string): Promise<Video> {
    if (!isValidPublicId(publicId)) throw new VideoNotFoundException();

    const video = await this.videoRepository.findOne({
      where: { public_id: publicId, channel: { user_id: userId } },
    });
    if (!video) throw new VideoNotFoundException();
    return video;
  }

  /**
   * Closes the multipart upload after checking it on the server, moves the
   * video to `processing` and enqueues its processing job. Repeating the call
   * while the video is `processing` only re-enqueues (the job id deduplicates),
   * which also recovers a flip whose enqueue had failed.
   */
  async complete(
    userId: string,
    publicId: string,
  ): Promise<CompleteUploadResponseDto> {
    const video = await this.findOwnedByPublicId(publicId, userId);

    if (video.status === VideoStatus.Draft) {
      await this.finalizeUpload(video);
      const flipped = await this.videoRepository.update(
        { id: video.id, status: VideoStatus.Draft },
        { status: VideoStatus.Processing },
      );
      // Someone else moved the video out of `draft` while we were in storage.
      if (!flipped.affected) throw new InvalidVideoStatusException();
    } else if (video.status !== VideoStatus.Processing) {
      throw new InvalidVideoStatusException();
    }

    await this.videoProcessingProducer.enqueue(video.id);
    return { public_id: video.public_id, status: 'processing' };
  }

  /** The owner's view of the video, used to follow its processing state. */
  async getVideo(userId: string, publicId: string): Promise<VideoResponseDto> {
    return VideoResponseDto.from(
      await this.findOwnedByPublicId(publicId, userId),
    );
  }

  /** The video with this internal id (the `videoId` of its job), or `null`. */
  findById(id: string): Promise<Video | null> {
    return this.videoRepository.findOneBy({ id });
  }

  /**
   * `processing → ready`, persisting what processing produced. Applied only
   * while the video is `processing`, so a terminal state is never overwritten.
   * @returns whether the row changed.
   */
  async markReady(id: string, result: ProcessingResult): Promise<boolean> {
    const updated = await this.videoRepository.update(
      { id, status: VideoStatus.Processing },
      {
        status: VideoStatus.Ready,
        duration: result.duration,
        metadata: result.metadata,
        thumbnail_key: result.thumbnailKey,
      },
    );
    return updated.affected === 1;
  }

  /**
   * `processing → failed`, recording why. Applied only while the video is
   * `processing`, so a terminal state is never overwritten.
   * @returns whether the row changed.
   */
  async markFailed(id: string, reason: string): Promise<boolean> {
    const updated = await this.videoRepository.update(
      { id, status: VideoStatus.Processing },
      { status: VideoStatus.Failed, failure_reason: reason },
    );
    return updated.affected === 1;
  }

  /** Presigned URL the player reads (with `Range` requests) straight from storage. */
  async getStreamUrl(
    userId: string,
    publicId: string,
  ): Promise<MediaUrlResponseDto> {
    const video = await this.findReadyOwnedVideo(publicId, userId);
    return this.signMediaUrl(video, this.config.streamUrlTtlSeconds);
  }

  /** Presigned URL that makes the browser save the file under its original name. */
  async getDownloadUrl(
    userId: string,
    publicId: string,
  ): Promise<MediaUrlResponseDto> {
    const video = await this.findReadyOwnedVideo(publicId, userId);
    return this.signMediaUrl(video, this.config.downloadUrlTtlSeconds, {
      contentDisposition: buildAttachmentContentDisposition(
        video.original_filename,
      ),
    });
  }

  private async findReadyOwnedVideo(
    publicId: string,
    userId: string,
  ): Promise<Video> {
    const video = await this.findOwnedByPublicId(publicId, userId);
    if (video.status !== VideoStatus.Ready) throw new VideoNotReadyException();
    return video;
  }

  private async signMediaUrl(
    video: Video,
    ttlSeconds: number,
    options?: PresignGetObjectOptions,
  ): Promise<MediaUrlResponseDto> {
    // Taken before signing, so the stated expiry never outlasts the real one.
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    const url = await this.storageService.presignGetObject(
      video.storage_key,
      ttlSeconds,
      options,
    );
    return { url, expires_at: expiresAt.toISOString() };
  }

  /**
   * Discards a draft: aborts its multipart upload, deletes every object under
   * the video's prefix and removes the row. Only valid while `draft`.
   */
  async cancelUpload(userId: string, publicId: string): Promise<void> {
    const video = await this.findOwnedByPublicId(publicId, userId);
    if (video.status !== VideoStatus.Draft) {
      throw new InvalidVideoStatusException();
    }

    if (video.upload_id) {
      await this.storageService.abortMultipartUpload(
        video.storage_key,
        video.upload_id,
      );
    }
    await this.storageService.deletePrefix(`videos/${video.id}/`);
    await this.videoRepository.delete({ id: video.id });
  }

  /**
   * Validates the uploaded parts against the part plan, completes the multipart
   * upload and checks the final object size. A wrong final size discards the
   * object and the draft; missing or misshapen parts leave the upload open so
   * the client can send the rest and call again.
   */
  private async finalizeUpload(video: Video): Promise<void> {
    // A draft without an upload id never got its multipart upload opened.
    if (!video.upload_id) throw new UploadIncompleteException();

    const uploaded = await this.storageService.listParts(
      video.storage_key,
      video.upload_id,
    );
    if (!this.matchesPartPlan(video.size_bytes, uploaded)) {
      throw new UploadIncompleteException();
    }

    await this.storageService.completeMultipartUpload(
      video.storage_key,
      video.upload_id,
      uploaded.map(({ partNumber, etag }) => ({ partNumber, etag })),
    );

    const { contentLength } = await this.storageService.headObject(
      video.storage_key,
    );
    if (contentLength !== video.size_bytes) {
      await this.storageService.deletePrefix(`videos/${video.id}/`);
      await this.videoRepository.delete({ id: video.id });
      throw new UploadIncompleteException();
    }
  }

  private matchesPartPlan(size: number, uploaded: UploadedPart[]): boolean {
    const { parts } = computePartPlan(size, this.config.uploadPartSize);
    return (
      uploaded.length === parts.length &&
      parts.every(
        (planned, index) =>
          uploaded[index].partNumber === planned.partNumber &&
          uploaded[index].size === planned.size,
      )
    );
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
