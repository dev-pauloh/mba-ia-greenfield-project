# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 7/12 completed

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
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.9 — Endpoints GET /videos/:publicId, stream-url e download-url
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.10 — Transições terminais de status no módulo de vídeos
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.11 — Worker de processamento de vídeo (processor, entrypoint e serviço Compose)
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.12 — Teste e2e do fluxo completo: upload, processamento e streaming
- **Status:** pending
- **Tests:** pending
- **Observations:** none

