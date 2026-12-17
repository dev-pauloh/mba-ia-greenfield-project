import { ApiProperty } from '@nestjs/swagger';

export class MediaUrlResponseDto {
  @ApiProperty({
    description:
      'Presigned GET URL signed for the public storage endpoint; the bytes are served by the storage, not by the API',
    example: 'http://localhost:9000/streamtube-media/videos/<id>/original?...',
  })
  url: string;

  @ApiProperty({
    description: 'ISO-8601 instant after which the URL stops working',
    example: '2026-12-17T18:00:00.000Z',
  })
  expires_at: string;
}
