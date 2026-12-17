import {
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { VIDEO_MAX_SIZE_BYTES } from '../../config/videos.config';
import { IsAllowedVideoMimeType } from './is-allowed-video-mime-type.decorator';

export class InitiateUploadDto {
  /** Original file name, including its extension. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  filename: string;

  /** File size in bytes (1 byte up to 10 GiB). */
  @IsInt()
  @Min(1)
  @Max(VIDEO_MAX_SIZE_BYTES)
  size: number;

  /** Media type of the file; one of video/mp4, video/quicktime, video/webm, video/x-matroska. */
  @IsString()
  @IsAllowedVideoMimeType()
  content_type: string;
}
