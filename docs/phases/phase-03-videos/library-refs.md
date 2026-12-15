---
libs:
  "@nestjs/bullmq":
    version: "^12.0.2"
    context7_id: "/nestjs/bull"
    fetched_at: "2026-12-15T17:23:26-03:00"
  bullmq:
    version: "^6.7.14"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-15T17:23:26-03:00"
  "@aws-sdk/client-s3":
    version: "^3.1191.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-15T17:23:26-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1191.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-15T17:23:26-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-15T17:55:06.613155744-03:00"
---

# phase-03-videos — Library References

Distilled docs for the libraries decided in this slice, pulled via Context7. None of them is installed in `nestjs-project/` yet, so the versions are the current npm `latest` (2026-12-15). Re-fetch when the underlying TD changes; resolve refreshes this file when the lib set in `## Decisions Index` drifts from the cached set here.

**Version note:** Context7 has no index pinned to `bullmq@6.7.14` or `@aws-sdk/*@3.1191.0`, so it served current `main`/`master` docs. `@nestjs/bullmq` docs are pinned to `@nestjs/bull@12.0.2`. Confirm signatures against the installed typings when implementing.

## @nestjs/bullmq

**Source:** `/nestjs/bull` (README at tag `@nestjs/bull@12.0.2`) and `/nestjs/docs.nestjs.com` (`content/application/queues.md`). Maps to `phase-03-videos/TD-01` (A), TD-05 (worker entrypoint) and TD-15 (in-process worker in tests).

Install alongside the core lib:

```bash
npm i --save @nestjs/bullmq bullmq
```

### Root connection via config (follows the inherited `registerAs` + `ConfigModule` convention)

The BullMQ form uses `connection` (not the legacy Bull `redis` key):

```typescript
BullModule.forRootAsync({
  imports: [ConfigModule],
  useFactory: async (configService: ConfigService) => ({
    connection: {
      host: configService.get('QUEUE_HOST'),
      port: configService.get('QUEUE_PORT'),
    },
  }),
  inject: [ConfigService],
});
```

Per project convention, inject a namespaced factory (`@Inject(queueConfig.KEY)` / `inject: [queueConfig.KEY]`) instead of string `ConfigService.get` keys. The host must be the Compose service name (e.g. `redis`), never `localhost`.

### Producer

```typescript
import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';
import { InjectQueue } from '@nestjs/bullmq';

@Injectable()
export class AudioService {
  constructor(@InjectQueue('audio') private audioQueue: Queue) {}
}
```

`@InjectQueue(name)` resolves the queue registered with `BullModule.registerQueue({ name })` (or `registerQueueAsync`). Per TD-15, queue options also carry a `prefix` so test jobs never reach the Compose worker.

### Consumer (worker)

```typescript
import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';

@Processor('invoices')
export class InvoiceProcessor extends WorkerHost {
  async process(job: Job<{ orderId: string }>) {
    // ...
  }
}
```

Worker events are handled with `@OnWorkerEvent(event)` inside the `@Processor` class:

```typescript
import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq';
import { Job } from 'bullmq';

@Processor('audio')
export class AudioConsumer extends WorkerHost {
  @OnWorkerEvent('active')
  onActive(job: Job) {
    // ...
  }
}
```

TD-05: the `@Processor` provider is registered only in the worker's module graph (separate entrypoint/Compose service), so the API process produces jobs and does not consume them.

## bullmq

**Source:** `/taskforcesh/bullmq` and `/websites/bullmq_io` (current docs; no 6.7.14-pinned index). Maps to `phase-03-videos/TD-01`, TD-11 (retries/idempotency) and TD-15 (`prefix` isolation).

### Retries with exponential backoff (TD-11)

```typescript
await queue.add('send-email', data, {
  attempts: 3,
  backoff: { type: 'exponential', delay: 1000 },
});
```

Without `attempts` a failed job is not retried (default `attempts` is 1). Without `backoff`, retries happen immediately.

### Deduplication by `jobId` (TD-03 / TD-11)

From `BaseJobOptions`: "If you attempt to add a job with an id that already exists, it will not be added." Using `jobId = <video id>` makes "complete" idempotent: a second enqueue is a no-op. Related options are `removeOnComplete` / `removeOnFail` (boolean, count or `{ age, count }`). Eviction runs best-effort when another job finishes, not on a timer.

### `UnrecoverableError` (TD-11)

```typescript
import { Worker, UnrecoverableError } from 'bullmq';

// inside the processor:
throw new UnrecoverableError('Unrecoverable');
```

Throwing `UnrecoverableError` moves the job straight to the failed set **without retries**, overriding `attempts`. Use it for permanent failures, e.g. ffprobe finds no video stream. Transient errors (storage/network) are thrown normally, so they are retried. On the final failure the worker writes `status=failed` plus the failure reason (TD-10 revision).

### Worker connection settings

- Workers need `maxRetriesPerRequest: null` on their ioredis connection. BullMQ forces it for blocking connections and warns if you override it.
- Default reconnect strategy is exponential backoff, from 1s up to 20s.
- From TD-01 / going-to-production: Redis must run with `maxmemory-policy noeviction`, or BullMQ can lose keys. Set this on the Compose `redis` service.

### Graceful shutdown

```typescript
await worker.close(); // waits for active jobs; no built-in timeout
```

Hook it to `SIGINT`/`SIGTERM` in the worker entrypoint (TD-05). In tests, close queues and workers in `afterAll` to avoid Jest open handles.

## @aws-sdk/client-s3

**Source:** `/aws/aws-sdk-js-v3` (current `main`; no 3.1191.0-pinned index). Maps to `phase-03-videos/TD-02` (A), TD-03 (`ListParts`), TD-04 (verification), TD-12 (layout) and TD-13 (internal vs public endpoint).

### Client against MinIO (custom endpoint + path style)

```typescript
const client = new S3({
  endpoint: 'http://localhost:8080/path',
  forcePathStyle: true,
  region: 'us-west-2',
  credentials: { accessKeyId: '...', secretAccessKey: '...' },
});
```

- `endpoint` overrides the SDK's rule-based endpoint resolution. It accepts a URL string, an `Endpoint`/`EndpointV2` object, or an async function returning one.
- `forcePathStyle: true` puts the bucket in the path. MinIO needs this.
- TD-13 uses two clients with the same credentials:
  - an **internal** client with `endpoint` set to the Compose service (e.g. `http://minio:9000`) for server-side calls (create/list/complete/abort/head/delete);
  - a **public** client with `endpoint` set to the host-reachable URL, used only to presign URLs handed to clients.

  A presigned URL embeds the host it was signed for, so the public client must do the signing.

### Multipart flow (TD-02 / TD-03)

Commands, all from `@aws-sdk/client-s3`:

1. `CreateMultipartUploadCommand({ Bucket, Key, ContentType })` returns `UploadId`.
2. Presign one `UploadPartCommand({ Bucket, Key, UploadId, PartNumber })` per part (see the presigner below). `PartNumber` is a positive integer from 1 to 10,000.
3. `ListPartsCommand({ Bucket, Key, UploadId })` returns `Parts[{ PartNumber, ETag, Size }]`. It is paginated (`IsTruncated` / `NextPartNumberMarker`). With 64 MiB parts and 10GB (≤160 parts), one page of the default 1,000 parts is enough, but handle truncation.
4. `CompleteMultipartUploadCommand({ Bucket, Key, UploadId, MultipartUpload: { Parts } })` takes `Parts` as `{ PartNumber, ETag }` sorted **ascending by `PartNumber`**. Out-of-order or invalid parts fail with `400` (`InvalidPartOrder` / `InvalidPart`). The SDK's own `Upload` helper sorts before completing.
5. `AbortMultipartUploadCommand({ Bucket, Key, UploadId })` is used by the cancel endpoint (TD-03 revision) and by compensation paths.

Server-side `ListParts` (TD-03 B) avoids needing the client to read `ETag` from part responses. Browser uploads would otherwise need bucket CORS exposing the `ETag` header. The SDK error text says so: "Missing Bucket CORS configuration for ETag header?".

### Post-completion verification and cleanup

- `HeadObjectCommand({ Bucket, Key })` returns `ContentLength`. Compare it with the declared size (TD-04).
- For cancel/prefix cleanup (TD-12 + TD-03 revision): `ListObjectsV2Command({ Bucket, Prefix })`, then `DeleteObjectsCommand({ Bucket, Delete: { Objects: [{ Key }] } })`.

## @aws-sdk/s3-request-presigner

**Source:** `/aws/aws-sdk-js-v3` (`packages/s3-request-presigner`). Maps to `phase-03-videos/TD-02` (part URLs), TD-08 (stream/download URLs) and TD-13.

```typescript
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';

const client = new S3Client(clientParams);
const command = new GetObjectCommand(getObjectParams);
const url = await getSignedUrl(client, command, { expiresIn: 3600 });
```

- It works for any command: `UploadPartCommand` for part URLs, `GetObjectCommand` for stream/download.
- `expiresIn` is in seconds. **Default is 900 (15 min). Maximum is 604800 (7 days)**; above that the signer rejects with "must have an expiration date less than one week in the future".
- TD-08 TTLs: a few hours for stream, minutes for download, kept in config.
- **Download as attachment (TD-08):** set `ResponseContentDisposition: 'attachment; filename="..."'` (and optionally `ResponseContentType`) on the `GetObjectCommand`. The SDK sends them as `response-content-disposition` / `response-content-type` query params. These overrides **require a signed request** (presigned URL or Authorization header), which presigned URLs satisfy.
- Streaming (TD-08): the presigned `GetObject` URL serves `Range` requests with `206 Partial Content` directly from storage. The API stays out of the data path.
