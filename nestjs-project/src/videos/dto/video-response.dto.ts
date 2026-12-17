import { ApiProperty } from '@nestjs/swagger';
import { type Video, VideoStatus } from '../entities/video.entity';

export class VideoMetadataDto {
  @ApiProperty({ type: Number, nullable: true, example: 1920 })
  width: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1080 })
  height: number | null;

  @ApiProperty({ type: String, nullable: true, example: 'h264' })
  video_codec: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'mov,mp4,m4a,3gp,3g2,mj2',
  })
  container_format: string | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Bits per second',
    example: 2500000,
  })
  bitrate: number | null;
}

export class VideoResponseDto {
  @ApiProperty({
    description: '11-character base64url public identifier of the video',
    example: 'dBjftJeZ4CV',
  })
  public_id: string;

  @ApiProperty({ example: 'aula' })
  title: string;

  @ApiProperty({ type: String, nullable: true })
  description: string | null;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.Processing })
  status: VideoStatus;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Why processing failed; null unless status is `failed`',
  })
  failure_reason: string | null;

  @ApiProperty({ example: 'aula.mp4' })
  original_filename: string;

  @ApiProperty({
    description: 'Declared size of the original file',
    example: 12582912,
  })
  size_bytes: number;

  @ApiProperty({ example: 'video/mp4' })
  mime_type: string;

  @ApiProperty({
    type: Number,
    nullable: true,
    description: 'Seconds; null until the video has been processed',
  })
  duration: number | null;

  @ApiProperty({
    type: VideoMetadataDto,
    nullable: true,
    description: 'null until the video has been processed',
  })
  metadata: VideoMetadataDto | null;

  @ApiProperty({ example: '2026-12-17T12:00:00.000Z' })
  created_at: string;

  @ApiProperty({ example: '2026-12-17T12:05:00.000Z' })
  updated_at: string;

  /** Public view of a video: no internal id, upload id or storage keys. */
  static from(video: Video): VideoResponseDto {
    return {
      public_id: video.public_id,
      title: video.title,
      description: video.description,
      status: video.status,
      failure_reason: video.failure_reason,
      original_filename: video.original_filename,
      size_bytes: video.size_bytes,
      mime_type: video.mime_type,
      duration: video.duration,
      metadata: video.metadata,
      created_at: video.created_at.toISOString(),
      updated_at: video.updated_at.toISOString(),
    };
  }
}
