import { ApiProperty } from '@nestjs/swagger';

export class CompleteUploadResponseDto {
  @ApiProperty({
    description: '11-character base64url public identifier of the video',
    example: 'dBjftJeZ4CV',
  })
  public_id: string;

  @ApiProperty({ enum: ['processing'], example: 'processing' })
  status: 'processing';
}
