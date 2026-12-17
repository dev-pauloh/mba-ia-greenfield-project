# phase-03-videos — Progress

**Status:** in_progress
**SIs:** 2/12 completed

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
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.4 — Criar fila video-processing e o produtor de jobs
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.5 — Endpoint POST /videos (iniciar upload)
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.6 — Endpoint POST /videos/:publicId/complete (concluir upload)
- **Status:** pending
- **Tests:** pending
- **Observations:** none

### SI-03.7 — Endpoint DELETE /videos/:publicId/upload (cancelar upload)
- **Status:** pending
- **Tests:** pending
- **Observations:** none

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

