# phase-03-videos — Progress

**Status:** completed
**SIs:** 12/12 completed

### SI-03.1 — Infra: dependências, serviços de storage e fila, ffmpeg e configuração
- **Status:** completed
- **Tests:** 20 passing (whole `src/config` folder, incl. new env.validation cases); tsc and eslint clean
- **Observations:**
  - `TaskCreate`/`TaskUpdate` tools are not available in this session, so the SI task list was not created; `progress.md` is the only tracker.
  - Chainguard minio image has no curl/wget; healthcheck uses bash `/dev/tcp` with an HTTP/1.1 request plus `Host` header (HTTP/1.0 without Host returns 400). Digest pinned: `sha256:3614fc2e…0486` (RELEASE.2026-12-14).
  - Installed versions resolved slightly above the plan's refs (`@aws-sdk/*` ^3.1192.0, `bullmq` ^6.7.15); same caret ranges.
  - Redis uses `redis:7-alpine` (image not specified by the plan); `minio` publishes 9000/9001 to the host so `S3_PUBLIC_ENDPOINT=http://localhost:9000` works from the host.
  - Plan did not name the TTL/allowlist env keys; chose `UPLOAD_PART_URL_TTL_SECONDS` (86400), `STREAM_URL_TTL_SECONDS` (14400), `DOWNLOAD_URL_TTL_SECONDS` (300), `VIDEO_ALLOWED_MIME_TYPES` (comma-separated). Max size 10737418240 is a constant in `videos.config.ts`, not an env key. `QUEUE_BACKOFF_DELAY_MS` default 10000, `QUEUE_PREFIX` default `streamtube`.
  - Local gitignored `nestjs-project/.env` was also appended with the new dev keys (required, otherwise AppModule validation fails). Test-only values (test bucket, `QUEUE_PREFIX`, `S3_PUBLIC_ENDPOINT=http://minio:9000`, `UPLOAD_PART_SIZE=5242880`) are only documented in `.env.example`; the mechanism that applies them to Jest runs is not defined yet and must be settled by the first SI whose tests use MinIO/Redis (SI-03.3).

### SI-03.2 — Criar entidade Video, migration e VideosModule
- **Status:** completed
- **Tests:** 131 passing in affected suites (videos, database, channels, users, auth; 4 new test files + updated migrations spec); e2e 52 passing; tsc and eslint clean
- **Observations:**
  - Added the inverse side `Channel.videos` (`@OneToMany`) to `channel.entity.ts`, per the project entity rule "define both sides of a relationship" and the Data Model ("Channel has many Video"); the SI text only lists the `@ManyToOne`.
  - Because `Channel` now references `Video` and `cleanAllTables` deletes from `videos`, `Video` was added to the `ALL_ENTITIES` array in 10 existing spec files (auth, channels, users) and to the migrations spec; mechanical, no behavior change.
  - `CreateVideos1797511845755` was generated via the TypeORM CLI (dev DB had no tables, so existing migrations were run first) and formatted with Prettier. The timestamp comes from the container clock (later than the previous migrations, so ordering is fine). `migration:run` and `migration:revert` verified on the dev DB, including removal of `videos_status_enum`.
  - `VideosModule` exports `TypeOrmModule` (mirrors `ChannelsModule`) and is registered in `AppModule`; `VideoStatus` enum and `VideoMetadata` interface live in `video.entity.ts`.

### SI-03.3 — Criar StorageModule (S3/MinIO com endpoints interno e público)
- **Status:** completed
- **Tests:** 28 passing in `src/storage` (20 integration against real MinIO, 7 unit util, 1 module compilation); full suite 203 passing + e2e 52 passing; tsc and eslint clean
- **Observations:**
  - Resolved the open point from SI-03.1: added `src/test/set-test-env.ts` and registered it in `setupFiles` of both Jest configs (`package.json` and `test/jest-e2e.json`, after `dotenv/config`). It forces `S3_BUCKET=streamtube-media-test`, `QUEUE_PREFIX=streamtube-test`, `QUEUE_BACKOFF_DELAY_MS=100`, `UPLOAD_PART_SIZE=5242880` and `S3_PUBLIC_ENDPOINT=S3_ENDPOINT`, so a dev `.env` can never point tests at the dev bucket or the Compose worker's queue. `nestjs-project/CLAUDE.md` "Jest Configuration" section does not mention this file yet (doc update is deferred to the end-of-phase docs task).
  - `StorageModule` imports `ConfigModule.forFeature(storageConfig)` itself (self-contained) instead of relying on the global load list; `StorageService.onModuleInit` provisions the bucket, so `compile()` alone does not touch MinIO but `init()` does.
  - Both S3 clients set `requestChecksumCalculation/responseChecksumValidation: 'WHEN_REQUIRED'` so presigned `UploadPart` URLs carry no payload checksum. Mutation check: MinIO accepts uploads either way; only the URL-shape test fails without the setting (it matters on real S3).
  - `StorageService` method shapes chosen here (camelCase): `listParts -> {partNumber, etag, size}[]`, `completeMultipartUpload(key, uploadId, {partNumber, etag}[])`, `headObject -> {contentLength}`, `presign*(…, expiresInSeconds, options?)`. `deletePrefix` refuses a prefix that does not end with `/` (guards against `videos/1` matching `videos/10` and against an empty prefix wiping the bucket) and fails on partial `DeleteObjects` errors.
  - The `testing-guide-nestjs-project` reference `external-systems.md` still describes object storage as "Local Filesystem"; TD-15 (real MinIO) supersedes it. Guide not edited (out of scope) — follow-up.

### SI-03.4 — Criar fila video-processing e o produtor de jobs
- **Status:** completed
- **Tests:** 6 passing in `src/queue` (5 integration against real Redis, 1 module compilation); full suite 209 passing + e2e 52 passing; tsc and eslint clean
- **Observations:**
  - **Plan gap — `ioredis`:** BullMQ 6 declares `ioredis` as an optional peer dependency and refuses to connect without it ("BullMQ could not load the optional 'ioredis' package"). Installed `ioredis@^5.11.1` (peer range `>=5.0.0`); not listed in SI-03.1's install step.
  - **Plan gap — ESM-only packages:** `@nestjs/bullmq` and `@nestjs/bull-shared` 12.x are `type: module`, which the CJS Jest runner cannot parse. Added `transformIgnorePatterns` for those two packages plus `allowJs` in the ts-jest `tsconfig` override, in both `package.json` (jest) and `test/jest-e2e.json`. The e2e config was verified with a throwaway spec (deleted) because `AppModule` does not import `QueueModule` yet. Runtime outside Jest is fine: `nest build` output requires the packages on Node 25 (require(esm)).
  - Job retention is the BullMQ default (completed and failed jobs are kept), which is what makes the `jobId` dedup hold after a job finishes; the plan lists no `removeOnComplete`/`removeOnFail`, so none was set. Redis memory growth from kept jobs is a follow-up decision for a later phase.
  - `QueueModule` is self-contained (`ConfigModule.forFeature(queueConfig)`), exports `BullModule` and `VideoProcessingProducer`; it is not yet imported by `AppModule` (the first consumer is the complete flow in SI-03.6, and the worker module in SI-03.11).
  - Test isolation verified: with `QUEUE_PREFIX=streamtube-test` a job is invisible to a queue under BullMQ's default prefix `bull` and under the app default `streamtube`.

### SI-03.5 — Endpoint POST /videos (iniciar upload)
- **Status:** completed
- **Tests:** full suite 237 passing + e2e 56 passing (new: part-plan 6, videos.service unit 15, videos.service integration 4, channels `findByUserId` 2, `test/videos-initiate.e2e-spec.ts` 4); tsc and eslint clean
- **Observations:**
  - E2E file was authored from `specs/videos-initiate.plan.md` (`target_file: test/videos-initiate.e2e-spec.ts`; scenarios 1.1, 1.2, 2.1, 3.1 → 4 tests, one `describe` per app instance because 1.2 needs a different app). The SI's own Tests table lists no e2e row; the spec supplied it.
  - Added shared e2e helper `test/helpers/e2e-app.ts` (`createE2eApp` applying the `main.ts` pipe/filters, `registerConfirmAndLogin`, `resetRateLimits`) for the SIs 03.6/03.7/03.9/03.12 e2e specs. `auth.e2e-spec.ts` keeps its own copy (untouched, out of scope).
  - **`content_type` allowlist is validated by a custom decorator** (`IsAllowedVideoMimeType`) that reads `videosConfig().allowedMimeTypes` at request time. A static `@IsIn(list)` would capture the allowlist at import time, before `ConfigModule` loads `.env` into `process.env`, silently ignoring `VIDEO_ALLOWED_MIME_TYPES` from `.env`. The max size is the exported constant `VIDEO_MAX_SIZE_BYTES`.
  - The video `id` is generated in the app (`randomUUID`) so the insert can already carry `storage_key = videos/{id}/original` in a single INSERT; `public_id` collisions retry up to 5 times keeping the same id. `isPgUniqueViolationOnColumn` was extracted to `src/common/database/pg-errors.util.ts`; `ChannelsService` still has its own private copy (refactor is out of scope — follow-up to reuse the shared one).
  - Compensation also aborts the multipart upload when the failure happens after it was opened (e.g. presigning fails), and compensation errors are logged, never masking the original error (`.then/.catch` avoided per the async convention).
  - A user without a channel makes `initiate` throw a plain `Error` (500): registration always creates the channel, so it is a broken invariant, and the Error Catalog defines no code for it.
  - **Pre-existing limitation (not fixed):** `npm run openapi:export` runs through ts-node, which does not apply the Nest Swagger CLI plugin, so request DTOs export with empty `properties` — `RegisterDto` and the other auth DTOs already do in the committed `openapi.json`. `InitiateUploadDto` follows the same convention (class-validator only) and shows up empty; the response DTOs have explicit `@ApiProperty` and export fully. Follow-up: make the export go through the plugin (e.g. build first, or `PluginMetadataGenerator`).
  - `openapi.json` regenerated (+131 lines: `POST /videos`, 3 new schemas).

### SI-03.6 — Endpoint POST /videos/:publicId/complete (concluir upload)
- **Status:** completed
- **Tests:** full suite 269 passing + e2e 64 passing (new: videos.service unit +24 for `findOwnedByPublicId`/`complete`, videos.service integration +9, `test/videos-complete.e2e-spec.ts` 8); tsc and eslint clean
- **Observations:**
  - E2E file authored from `specs/videos-complete.plan.md` (`target_file: test/videos-complete.e2e-spec.ts`; scenarios 1.1, 1.2, 2.1, 2.2, 3.1, 3.2 → 8 tests incl. both terminal statuses, plus a 401 case). Scenario 2.2 overrides `StorageService` with a subclass that adds one byte to `headObject` (real storage otherwise), instead of a hand-written delegate.
  - `QueueModule` is now imported by `VideosModule` (first consumer of the producer), so `AppModule` gets the BullMQ connection through it; every app/integration test that loads `VideosModule` now needs Redis (already in Compose).
  - A draft with `upload_id = null` (an `initiate` that crashed between INSERT and the multipart creation) is answered as `UPLOAD_INCOMPLETE`; the plan does not cover it.
  - The part plan is recomputed from the current `UPLOAD_PART_SIZE`; the part size is not stored on the row, so changing that setting while drafts are open would make their parts fail validation.
  - The conditional flip (`WHERE status = 'draft'`) that affects no row raises `INVALID_VIDEO_STATUS`. Known race, not handled (plan silent): two concurrent `complete` calls on the same draft — the second one fails earlier, at `ListParts`/`CompleteMultipartUpload`, with a storage error (500) because the multipart upload is already closed. Follow-up if idempotence under concurrency matters.
  - If `enqueue` fails after the flip the video stays `processing` with no job and the call returns 500; calling `complete` again re-enqueues (by design, TD-03 revision) — covered by a unit test.
  - `openapi.json` regenerated (+90 lines: the path and `CompleteUploadResponseDto`); same request-DTO limitation as SI-03.5 (this endpoint has no body).

### SI-03.7 — Endpoint DELETE /videos/:publicId/upload (cancelar upload)
- **Status:** completed
- **Tests:** full suite 283 passing + e2e 71 passing (new: videos.service unit +8 for `cancelUpload`, videos.service integration +6, `test/videos-cancel.e2e-spec.ts` 7); tsc and eslint clean
- **Observations:**
  - E2E file authored from `specs/videos-cancel.plan.md` (`target_file: test/videos-cancel.e2e-spec.ts`; scenarios 1.1, 1.2, 2.1, 2.2 → 7 tests incl. the three non-draft statuses and a 401 case). Scenario 1.1 seeds a real object under `videos/{id}/` before cancelling and lists the prefix through the internal S3 client afterwards, since parts of an open multipart upload are not objects and an empty listing would pass even without the cleanup. Mutation check: removing `deletePrefix` from `cancelUpload` fails that test.
  - A draft with `upload_id = null` skips the abort and still gets its prefix and row removed.
  - Known gap (plan silent): if `abortMultipartUpload` succeeds but `deletePrefix` or the row delete then fails, the row stays `draft` with a dead `upload_id` and retrying the cancel fails at the abort with `NoSuchUpload` (500). Making the abort tolerant of `NoSuchUpload` would fix it; left out because it changes `StorageService` semantics. Follow-up.
  - Known race (same family as the `complete` one): `cancelUpload` racing with `complete` on the same draft can wipe the objects of a video that has just flipped to `processing`. The plan fixes the order abort → prefix → row and has no locking; follow-up if it matters.
  - `openapi.json` regenerated (+62 lines: `DELETE /videos/{publicId}/upload`).

### SI-03.8 — Criar serviço de mídia (ffprobe e ffmpeg)
- **Status:** completed
- **Tests:** full suite 298 passing + e2e 71 passing (new: `media.service.integration-spec.ts` 14, `media.module.spec.ts` 1); tsc and eslint clean
- **Observations:**
  - Files: `src/media/{media.service.ts, media.errors.ts, media.module.ts}`. Errors: abstract `MediaError` with `permanent`, `NoVideoStreamError` (permanent) and `TransientMediaError`. `probe(url)` returns `{ duration: number | null, metadata: { width, height, video_codec, container_format, bitrate } }`; `captureThumbnail(url, duration: number)` returns the JPEG `Buffer`. The worker (SI-03.11) decides `UnrecoverableError` vs retry with `error.permanent` / `instanceof NoVideoStreamError`.
  - **Classification was derived from real ffprobe/ffmpeg output**, not assumed: text/garbage input → `Invalid data found when processing input`; a random binary even parses as an `lrc` subtitle stream (no video stream); audio-only for the thumbnail → `Output file #0 does not contain any stream`; HTTP 404, connection refused and DNS failure all exit with a generic I/O error. Permanent = no video stream, or one of the two stderr markers above; everything else, including timeouts (`error.killed`), 404/403 and network errors, is transient. A missing binary (`ENOENT`/`EACCES`) is rethrown unclassified (deployment problem).
  - An audio file's cover art (`disposition.attached_pic = 1`) is not counted as a video stream.
  - **Thumbnail position:** the plan says 10% of the duration "limited to the first second for very short clips". Read as `t = 0.1 × duration` (already under 1 s for any clip shorter than 10 s), and `t = 0` when the duration is unknown or ≤ 0. If that position yields no frame (wrong duration), it retries once at `t = 0`, and only then raises `NoVideoStreamError`. Confirm this reading if the intent was a hard 1 s cap for every clip.
  - **Not in the plan, added as hardening:** `-protocol_whitelist http,https,tcp,tls,crypto` on both binaries. The input is user-uploaded content and ffmpeg sniffs the format, so a crafted file (e.g. a playlist) could otherwise make it read `file:` URLs. Verified by a test that fails if `file` is whitelisted. Residual risk, not addressed: such a file could still make ffmpeg request other `http(s)` hosts reachable from the worker (SSRF); restricting demuxers with `-format_whitelist` would close it but hardcodes formats that today come from `VIDEO_ALLOWED_MIME_TYPES`. Follow-up.
  - Command timeout is 120 s (`DEFAULT_COMMAND_TIMEOUT_MS`, a `protected` field so a test subclass can shorten it); it is a constant, not a config key. The timeout path is tested against a TCP server that accepts and never answers. 10 GiB files with the index at the end (`moov` last) may need a larger value or a config key — follow-up once the worker is measured in SI-03.11/03.12.
  - Mutation checks: allowing `file` in the whitelist and removing the first-frame fallback each make a test fail. The first version of the whitelist test was too weak (it passed with `file` allowed) and was tightened to assert the `not on whitelist` message.
  - ts-jest does not report type errors in this setup: a typing mistake (`ExecFileException`) passed all tests and was only caught by `npx tsc --noEmit`, which stays mandatory.

### SI-03.9 — Endpoints GET /videos/:publicId, stream-url e download-url
- **Status:** completed
- **Tests:** full suite 320 passing (5 consecutive runs) + e2e 81 passing (new: videos.service unit +14 for `getVideo`/`getStreamUrl`/`getDownloadUrl`, videos.service integration +8, `test/videos-read-and-media-urls.e2e-spec.ts` 10); tsc and eslint clean
- **Observations:**
  - E2E file authored from `specs/videos-read-and-media-urls.plan.md` (`target_file: test/videos-read-and-media-urls.e2e-spec.ts`; scenarios 1.1, 2.1, 2.2, 2.3, 3.1 → 10 tests, plus a 401 case on the three routes). Per the spec, `ready` is set up without the worker: one part is PUT, the multipart is completed through `StorageService`, and the row is updated to `ready`. The file is 6000 bytes (a single part) to keep it fast.
  - `VideoResponseDto.from(video)` builds the response explicitly, so `id`, `upload_id`, `storage_key` and `thumbnail_key` can never leak; `created_at`/`updated_at` are `toISOString()`. The nested `metadata` has its own `VideoMetadataDto` with explicit `@ApiProperty`, because `openapi:export` does not run the Swagger plugin.
  - `expires_at` is computed before signing, so the stated expiry is never later than the real one (it can be a few milliseconds earlier).
  - The public-host assertion compares the URL origin with `S3_PUBLIC_ENDPOINT`. In tests `set-test-env.ts` forces that to equal `S3_ENDPOINT`, so the tests cannot tell the two clients apart; the split between internal and public presigning is covered where it was introduced (SI-03.3).
  - **Flaky test found and fixed in this SI:** the first version of the "not found for another user on all three reads" integration test built the three promises eagerly and awaited them in sequence; the later ones rejected unobserved and failed the suite about 3 runs in 4. Rewritten with lazy calls. The failure was in the test, not in the service. Mutation check: dropping the `Content-Disposition` option from `getDownloadUrl` fails the e2e download test.
  - `openapi.json` regenerated (+337 lines: three paths and `VideoResponseDto`, `VideoMetadataDto`, `MediaUrlResponseDto`).
  - `VideoResponseDto` documents `thumbnail` nowhere: the contract in the plan has no thumbnail field, so there is no endpoint to read the thumbnail yet (the worker still stores it at `thumbnail_key`). Not part of this phase's contract; noted for whoever plans the next one.

### SI-03.10 — Transições terminais de status no módulo de vídeos
- **Status:** completed
- **Tests:** full suite 336 passing + e2e 81 passing (new: videos.service integration +16 for `findById`/`markReady`/`markFailed`, videos.module spec +1); tsc and eslint clean
- **Observations:**
  - API for the worker (SI-03.11): `findById(id): Promise<Video | null>`, `markReady(id, { duration: number | null, metadata: VideoMetadata, thumbnailKey: string }): Promise<boolean>`, `markFailed(id, reason: string): Promise<boolean>`. The boolean is `affected === 1`, i.e. whether the row changed. `ProcessingResult` is exported from `videos.service.ts`. `duration` is nullable because `MediaService.probe` returns `null` when the container declares none.
  - Both writes use `UPDATE ... WHERE id = :id AND status = 'processing'`. Mutation check: removing the status guard fails 8 tests, including the race test (`markReady` and `markFailed` fired together from `processing`: exactly one wins and the loser writes none of its fields) and "a ready video stays ready when a failure arrives later".
  - `VideosModule` now exports `VideosService` next to `TypeOrmModule` (kept: nothing else was changed in what it already exported). A module spec proves a consuming module can inject it; the Tests table of the plan only lists the integration file, this one-test addition covers action 4.
  - `failure_reason` is `text`; length limits and message sanitising are left to the worker, which owns what it records.
  - A video whose `markFailed`/`markReady` returned `false` is already terminal or not `processing`; the worker is expected to treat that as a no-op, not an error (redelivery after a crash).

### SI-03.11 — Worker de processamento de vídeo (processor, entrypoint e serviço Compose)
- **Status:** completed
- **Tests:** full suite 367 passing + e2e 81 passing (new: `video.processor.spec.ts` 20, `worker.module.spec.ts` 1, `video.processor.integration-spec.ts` 10); tsc, eslint and `nest build` clean
- **Observations:**
  - Files: `src/worker/{video.processor.ts, worker.module.ts}`, `src/worker.ts`, `tsconfig.worker.json`; edited `package.json` (`build:worker`, `start:worker`), `tsconfig.json` and `tsconfig.build.json` (exclude `dist-worker`), `.gitignore` (`/dist-worker`) and `compose.yaml` (`video-worker`). `git status` after `npm run build:worker` lists nothing from `dist-worker`; `tsc --noEmit` and `nest build` ignore it.
  - **`WorkerModule` lists `entities: [Video, Channel, User]` explicitly** instead of `autoLoadEntities`: the API gets `User` through `AuthModule`, which the worker does not load, and `Channel`'s one-to-one needs it. The module spec resolves the metadata of the three entities against the real database.
  - **Real-stack check of the Compose criterion:** `docker compose up -d video-worker` built `dist-worker`, logged "Video worker started" with no HTTP server and no TypeORM metadata error. With the API not running (not started on purpose), a script played the API's part against the dev queue prefix: it inserted a `processing` video, uploaded an MP4 to the dev bucket and enqueued `video.process`. The worker moved it to `ready` with `duration 2`, the curated metadata and a 9343-byte `image/jpeg` thumbnail. The script removed its rows, objects and job afterwards (dev DB checked: 0 leftovers). I then stopped `video-worker`, which I had started.
  - **`failure_reason` and the job's `failedReason` never carry tool output:** `NoVideoStreamError` becomes `UnrecoverableError` with a fixed message, and other media errors are rethrown with URLs replaced by `<url>`, because ffprobe/ffmpeg messages embed the presigned URL and BullMQ stores the message in Redis. The reasons written to the row are the constants `NO_VIDEO_STREAM_REASON` and `ATTEMPTS_EXHAUSTED_REASON`. Mutation checks, each killed by tests: treating every failure as final, dropping the `status = 'processing'` check, removing the URL redaction.
  - `job.attemptsMade` semantics verified empirically against BullMQ 6: it counts the attempt that just failed, so the `failed` handler sees `1` after the first failure and `3` after the third; a retry that succeeds ends with `attemptsMade = 2` and never calls `markFailed`.
  - `MEDIA_READ_URL_TTL_SECONDS = 3600` is a constant in `video.processor.ts` (no env key was planned); each attempt signs a new URL. Worker concurrency is BullMQ's default (1), which suits CPU-bound ffmpeg.
  - The worker validates the same env schema as the API (`envValidationSchema`), so it needs the shared `.env` (JWT secrets, mail keys) even though it uses none of them; Compose gets it through the bind-mounted project directory, like `nestjs-api`. No `restart` policy was added to `video-worker` (the plan has none).
  - **Known gap (plan silent), the most important of this SI:** if `markFailed` itself fails in the `failed` handler (e.g. a database blip), the error is only logged, the job stays in BullMQ's failed set and the video stays `processing`. Calling `complete` again does not recover it: `jobId = videoId` makes `enqueue` a no-op while the old failed/completed job still exists, and job retention is BullMQ's default (nothing is removed). Same family as the retention follow-up from SI-03.4; a reconciliation sweep or `removeOnFail`/`removeOnComplete` plus re-enqueue would fix it.
  - Graceful shutdown: `enableShutdownHooks` closes the BullMQ worker on SIGTERM/SIGINT, which waits for the active job; Compose's default 10 s grace period can kill a long ffmpeg run first, in which case BullMQ's stalled-job check redelivers it. Not tuned (`stop_grace_period`).
  - Test isolation: the integration spec runs a real worker inside Jest on `QUEUE_PREFIX=streamtube-test` and the test bucket, so the Compose worker (`streamtube` prefix) never sees its jobs and vice versa.

### SI-03.12 — Teste e2e do fluxo completo: upload, processamento e streaming
- **Status:** completed
- **Tests:** full suite 367 passing + e2e 84 passing, run twice in a row with identical results (new: `test/videos-flow.e2e-spec.ts` 3); tsc, eslint and `nest build` clean
- **Observations:**
  - No `**Test Specs:**` for this SI (the plan lists none), so the e2e was written from the Technical actions. Files: `test/videos-flow.e2e-spec.ts`, `test/helpers/video-fixture.ts`, `test/helpers/wait-for.ts`.
  - The fixture is generated with `ffmpeg -f lavfi` (`testsrc2`, 640x480, 3 s, constant 20 Mbit/s H.264) into a temporary directory removed afterwards: 7.2 MB, so the upload takes 2 test parts (5 MiB). No binary is committed. The helper throws if the file ever fits in one part.
  - Flow tests: (1) initiate → PUT 2 parts → complete → poll `GET /videos/:publicId` until `ready` (duration ≈ 3 s, width/height 640x480) → `stream-url` with `Range: bytes=0-1023` returns `206` with exactly 1024 bytes and `Content-Range: bytes 0-1023/<size>` → `download-url` returns `200`, an attachment with `filename*=UTF-8''aula%20%C3%A7%C3%A3o.mp4` and a body byte-equal to the upload; (2) isolation of the job; (3) a non-video file ends `failed` with the curated reason and both media URLs answer `409 VIDEO_NOT_READY` (not required by the plan; it exercises the failure path through the HTTP API).
  - The `WorkerModule` runs in the same Jest process as the API app, on the test queue prefix and bucket. The spec sets `jest.setTimeout(60000)`: the e2e config keeps Jest's 5 s default, shorter than the 30 s the polling helper allows (found because the first mutation run failed at 5.2 s instead of timing out in the helper).
  - **Isolation from the Compose worker verified twice:** the job key exists under `streamtube-test:video-processing:*` and not under the dev prefix (a plain ioredis `EXISTS`, so the test never writes to the dev namespace; my first version used a `Queue` on the dev prefix, which creates a `meta` key there, and was replaced); and with `docker compose up -d video-worker` running during the whole flow spec, its log shows nothing for those jobs. I stopped that worker afterwards.
  - Mutation checks, each killed: the worker never started (flow test fails), and the dev prefix set equal to the test prefix (isolation test fails).
  - **Two consecutive `npm run test:e2e` runs** pass (8 suites, 84 tests each) and leave identical residue, so nothing accumulates: test bucket empty, `videos` 0 rows, Redis test prefix only the `video-processing:meta` key (queue registration). One `users` row stays (`uploader@example.com`): `videos-initiate.e2e-spec.ts` does not wipe in its `afterAll` and it is not the last spec in the order, so later specs clean it in their `beforeEach`. Not touched here (another SI's spec); harmless today.
  - The dev keys in Redis under `streamtube:video-processing:*` (`id`, `meta`, `events`) come from my manual check of the Compose worker in SI-03.11, not from the tests; they are queue bookkeeping, no jobs.

### Post-completion notes
- **Documentation follow-ups resolved after final verification:** both `CLAUDE.md` files (`c5d91aa`), the architecture diagram queue node and the testing guide storage/queue sections (`83805e2`), and the remaining guide examples, the README services table and the Jest `setupFiles` note (docs review branch `docs/phase-03-doc-review`).
- **Correction to SI-03.12 residue:** the test bucket keeps no objects, but multipart uploads that a spec opens and never completes (e.g. `videos-initiate.e2e-spec.ts`) are not aborted by the cleanup and accumulate in MinIO (489 pending, about 1.5 GB, found on 2026-12-17). Results are not affected. Follow-up: abort open multipart uploads in test cleanup.
- **Manual end-to-end checks after final verification:** in the browser, a page on the API origin uploaded a part straight to MinIO (CORS ok), the video reached `ready` and played in a `<video>` element. With a 9.96 GiB MP4 (160 parts of 64 MiB, `moov` at the end): `ready` with duration 214, `Range` returned `206` at both ends, the download matched the source by SHA-256, `size = 10 GiB + 1` returned `400`, and the API process peaked at 288 MB of RSS. Test data was removed afterwards.
