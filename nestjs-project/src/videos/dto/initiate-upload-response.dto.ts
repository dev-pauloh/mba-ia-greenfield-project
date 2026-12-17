import { ApiProperty } from '@nestjs/swagger';

export class UploadPartUrlDto {
  @ApiProperty({ description: '1-based part number', example: 1 })
  part_number: number;

  @ApiProperty({
    description:
      'Presigned URL the client PUTs this part to, signed for the public storage endpoint',
    example: 'http://localhost:9000/streamtube-media/videos/<id>/original?...',
  })
  url: string;
}

export class InitiateUploadResponseDto {
  @ApiProperty({
    description: '11-character base64url public identifier of the video',
    example: 'dBjftJeZ4CV',
  })
  public_id: string;

  @ApiProperty({ enum: ['draft'], example: 'draft' })
  status: 'draft';

  @ApiProperty({
    description: 'Size in bytes of every part except the last',
    example: 67108864,
  })
  part_size: number;

  @ApiProperty({ description: 'ceil(size / part_size)', example: 3 })
  part_count: number;

  @ApiProperty({ type: [UploadPartUrlDto] })
  parts: UploadPartUrlDto[];
}
