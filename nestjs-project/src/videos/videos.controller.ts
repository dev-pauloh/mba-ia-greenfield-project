import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import { MediaUrlResponseDto } from './dto/media-url-response.dto';
import { VideoResponseDto } from './dto/video-response.dto';
import { InitiateUploadDto } from './dto/initiate-upload.dto';
import { InitiateUploadResponseDto } from './dto/initiate-upload-response.dto';
import { VideosService } from './videos.service';

@ApiTags('videos')
@ApiBearerAuth('access-token')
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      "Pre-registers the video as a draft in the authenticated user's channel, opens a multipart upload in the object storage and returns one presigned URL per part. The client PUTs each part directly to storage; the file bytes never pass through the API.",
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created; the part plan with presigned URLs',
    type: InitiateUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description:
      'Validation failed (missing field, size outside 1 byte..10 GiB, filename too long, content_type not allowed)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 500,
    description: 'The storage call failed; the draft was removed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  initiate(
    @CurrentUser() user: JwtPayload,
    @Body() dto: InitiateUploadDto,
  ): Promise<InitiateUploadResponseDto> {
    return this.videosService.initiate(user.sub, dto);
  }

  @Post(':publicId/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary: 'Complete a video upload',
    description:
      'Checks the uploaded parts against the part plan, closes the multipart upload, verifies the final size and queues the video for processing. Calling it again while the video is `processing` only re-queues it.',
  })
  @ApiParam({
    name: 'publicId',
    description: '11-character public identifier of the video',
    example: 'dBjftJeZ4CV',
  })
  @ApiResponse({
    status: 202,
    description: 'The video is processing',
    type: CompleteUploadResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND: unknown video or not owned by the caller',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description:
      'UPLOAD_INCOMPLETE: the parts do not match the plan or the final size differs from the declared one (in that case the object and the draft are removed); INVALID_VIDEO_STATUS: the video is ready or failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  complete(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<CompleteUploadResponseDto> {
    return this.videosService.complete(user.sub, publicId);
  }

  @Delete(':publicId/upload')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Cancel a video upload',
    description:
      'Discards a draft: aborts the multipart upload, deletes every object stored for the video and removes the draft. Only valid while the video is a draft.',
  })
  @ApiParam({
    name: 'publicId',
    description: '11-character public identifier of the video',
    example: 'dBjftJeZ4CV',
  })
  @ApiResponse({ status: 204, description: 'The upload was discarded' })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND: unknown video or not owned by the caller',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description:
      'INVALID_VIDEO_STATUS: the video is not a draft (processing, ready or failed)',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  cancelUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<void> {
    return this.videosService.cancelUpload(user.sub, publicId);
  }

  @Get(':publicId')
  @ApiOperation({
    summary: 'Get a video',
    description:
      'Returns the video and its processing state; poll it until the status is `ready` or `failed`. Only the owner can read it.',
  })
  @ApiParam({
    name: 'publicId',
    description: '11-character public identifier of the video',
    example: 'dBjftJeZ4CV',
  })
  @ApiResponse({ status: 200, type: VideoResponseDto })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'VIDEO_NOT_FOUND: unknown or malformed id, or not owned by the caller',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  getVideo(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<VideoResponseDto> {
    return this.videosService.getVideo(user.sub, publicId);
  }

  @Get(':publicId/stream-url')
  @ApiOperation({
    summary: 'Get a streaming URL',
    description:
      'Returns a presigned URL valid for a few hours. The player requests byte ranges from it directly; the storage answers `206 Partial Content`. Only available when the video is `ready`.',
  })
  @ApiParam({
    name: 'publicId',
    description: '11-character public identifier of the video',
    example: 'dBjftJeZ4CV',
  })
  @ApiResponse({ status: 200, type: MediaUrlResponseDto })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'VIDEO_NOT_FOUND: unknown or malformed id, or not owned by the caller',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'VIDEO_NOT_READY: the video is a draft, processing or failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  getStreamUrl(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<MediaUrlResponseDto> {
    return this.videosService.getStreamUrl(user.sub, publicId);
  }

  @Get(':publicId/download-url')
  @ApiOperation({
    summary: 'Get a download URL',
    description:
      'Returns a short-lived presigned URL whose response is an attachment named after the original file. Only available when the video is `ready`.',
  })
  @ApiParam({
    name: 'publicId',
    description: '11-character public identifier of the video',
    example: 'dBjftJeZ4CV',
  })
  @ApiResponse({ status: 200, type: MediaUrlResponseDto })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'VIDEO_NOT_FOUND: unknown or malformed id, or not owned by the caller',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'VIDEO_NOT_READY: the video is a draft, processing or failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  getDownloadUrl(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ): Promise<MediaUrlResponseDto> {
    return this.videosService.getDownloadUrl(user.sub, publicId);
  }
}
