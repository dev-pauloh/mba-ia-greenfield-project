> Part of the `testing-guide-nestjs-project` skill (see `../SKILL.md`).

# External System Strategies

How each external system is handled in tests. These strategies were confirmed with the team.

---

## PostgreSQL — Real (Docker)

**Strategy:** Real database via the Docker `db` service (already in `compose.yaml`).

**Connection config for tests:**
```typescript
{
  type: 'postgres',
  host: process.env.DB_HOST ?? 'localhost',
  port: Number(process.env.DB_PORT ?? 5432),
  username: process.env.DB_USERNAME ?? 'streamtube',
  password: process.env.DB_PASSWORD ?? 'streamtube',
  database: process.env.DB_DATABASE ?? 'streamtube',
  synchronize: true, // auto-create tables in test setup
}
```

**Test isolation:**
- Use `dataSource.query('DELETE FROM "table_name"')` to clean tables between tests
- Do NOT use `repository.delete({})` — throws `Empty criteria(s) are not allowed`
- Alternative: `repository.clear()` (truncates the table)
- For complex foreign key chains, delete in reverse dependency order or use `TRUNCATE ... CASCADE`
- Use `beforeEach` for cleanup to ensure each test starts with a clean state

**Entity setup:**
- Use `synchronize: true` in test DataSource to auto-create tables from entities
- For integration tests, import only the entities needed by the test — not all entities
- For E2E tests, import `AppModule` which includes all entities via their domain modules

---

## Object Storage — Real MinIO (Docker)

**Strategy:** Real S3-compatible storage in development and tests: the Compose `minio` service, accessed with the AWS SDK v3. S3 in production through the same SDK. There is no local filesystem adapter and S3 is not mocked (phase-03-videos/TD-15).

**Approach:**
- Integration tests import the real `StorageModule` (it loads `storageConfig` itself) and talk to MinIO through `S3_ENDPOINT` (`http://minio:9000`, the Compose service name)
- Isolation: `src/test/set-test-env.ts` (a Jest `setupFiles` entry) forces the bucket `streamtube-media-test` and sets `S3_PUBLIC_ENDPOINT` to `S3_ENDPOINT`, so presigned URLs are reachable from inside the `nestjs-api` container where tests run
- Clean objects between tests with `storage.deletePrefix('videos/')`
- Multipart uploads that are never completed are not objects: a prefix delete does not remove them. Abort them (`storage.abortMultipartUpload(key, uploadId)`) when a test leaves one open
- Exercise presigned URLs with real HTTP: `PUT` the parts with `fetch`, read back with `GET` and a `Range` header

**Integration test** (reference: `src/storage/storage.service.integration-spec.ts`):
```typescript
describe('StorageService (integration, real MinIO)', () => {
  let module: TestingModule;
  let storage: StorageService;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [StorageModule],
    }).compile();
    await module.init(); // creates the bucket if missing
    storage = module.get(StorageService);
  });

  afterAll(async () => {
    await module.close();
  });

  beforeEach(async () => {
    await storage.deletePrefix('videos/');
  });

  it('should serve a stored object through a presigned URL', async () => {
    const key = `videos/${randomUUID()}/original`;
    await storage.putObject(key, Buffer.from('test content'), 'video/mp4');

    const url = await storage.presignGetObject(key, 60);
    const response = await fetch(url);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe('test content');
  });
});
```

---

## Message Queue — Real Redis + BullMQ (Docker)

**Strategy:** BullMQ on the Compose `redis` service (phase-03-videos/TD-01). Tests use the real Redis, never a mocked queue.

**Approach:**
- Import the real `QueueModule` (it loads `queueConfig` itself); the connection host is `REDIS_HOST` (`redis`, the Compose service name)
- Isolation: `src/test/set-test-env.ts` forces `QUEUE_PREFIX=streamtube-test`, so the Compose `video-worker` (prefix `streamtube`) never consumes test jobs, and `QUEUE_BACKOFF_DELAY_MS=100` keeps retries fast
- Clean the queue with `queue.obliterate({ force: true })` in `beforeEach` and `afterAll`
- Publisher tests: read the job back by id (`jobId = videoId`) and assert its name, data and options
- Consumer tests: `src/worker/video.processor.integration-spec.ts` boots the real `WorkerModule`; `test/videos-flow.e2e-spec.ts` runs the worker in the same process as the API, with real ffmpeg

**Integration test** (reference: `src/queue/video-processing.producer.integration-spec.ts`):
```typescript
describe('VideoProcessingProducer (integration, real Redis)', () => {
  let module: TestingModule;
  let producer: VideoProcessingProducer;
  let queue: Queue<VideoProcessJobData>;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [QueueModule],
    }).compile();
    producer = module.get(VideoProcessingProducer);
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
  });

  it('should add a job whose id is the video id', async () => {
    const videoId = randomUUID();

    await producer.enqueue(videoId);

    const job = await queue.getJob(videoId);
    expect(job!.name).toBe(VIDEO_PROCESS_JOB);
    expect(job!.data).toEqual({ videoId });
  });
});
```

---

## Email — Mailpit (Real SMTP Capture)

**Strategy:** Mailpit — a local SMTP server that captures all emails for inspection via its API. No emails are actually delivered.

**Setup:**
- Add Mailpit to `compose.yaml`:
```yaml
mailpit:
  image: axllent/mailpit
  ports:
    - "1025:1025"   # SMTP
    - "8025:8025"   # Web UI / API
```

**NestJS configuration:**
```typescript
// In mail module or config
{
  transport: {
    host: process.env.MAIL_HOST || 'mailpit',
    port: parseInt(process.env.MAIL_PORT || '1025', 10),
  },
}
```

**Integration test:**
```typescript
describe('MailService (integration)', () => {
  beforeEach(async () => {
    // Clear all captured emails via Mailpit API
    await fetch('http://mailpit:8025/api/v1/messages', { method: 'DELETE' });
  });

  it('should send confirmation email', async () => {
    await mailService.sendConfirmation('user@test.com', 'token-123');

    // Query Mailpit API for captured emails
    const response = await fetch('http://mailpit:8025/api/v1/messages');
    const data = await response.json();

    expect(data.messages).toHaveLength(1);
    expect(data.messages[0].To[0].Address).toBe('user@test.com');
    expect(data.messages[0].Subject).toContain('confirm');
  });
});
```

**Key points:**
- Mailpit captures ALL emails — no mocking, no side effects
- Use Mailpit's REST API to inspect sent emails. Tests run inside the `nestjs-api` container, so they call `http://mailpit:8025/api/v1/messages` (helper: `src/test/mailpit.ts`)
- Clear captured emails in `beforeEach` to ensure test isolation
- Web UI at `http://localhost:8025` for manual debugging
- Tests the full SMTP transport path — if the SMTP config is wrong, the test fails
