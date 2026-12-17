# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **Redis:** `docker compose exec redis redis-cli ping` — expect `PONG`
- **MinIO:** `docker compose ps` — the `minio` service must show `healthy` (its healthcheck probes `/minio/health/live`)

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev
```

Services:
- `nestjs-api` — NestJS API, port `3000`
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`
- `minio` — S3-compatible object storage, API on port `9000`, console on `9001`
- `redis` — Redis 7, backing store of the BullMQ queue (`noeviction` policy)
- `video-worker` — video-processing worker (same image and code as `nestjs-api`, no HTTP server); starts with the stack, see "Videos, Storage, Queue and Worker"

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Check container logs
docker compose logs nestjs-api
docker compose logs db

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/
npm run start:prod                       # Run compiled build
npm run build:worker                     # Compile the worker to dist-worker/
npm run start:worker                     # Run the compiled worker (no HTTP server)

npm test                                 # Unit + integration tests (always with --runInBand)
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (always with --runInBand)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
```

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose exec db pg_isready -U streamtube
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share a single test database. They **must** be run with `--runInBand` — the `test`, `test:cov` and `test:e2e` scripts already pass it:

```bash
docker compose exec nestjs-api npm test
docker compose exec nestjs-api npm run test:e2e
```

When calling `npx jest` directly, pass `--runInBand` yourself.

Tests never touch the dev bucket or the dev queue. `src/test/set-test-env.ts` (a Jest `setupFiles` entry) forces `S3_BUCKET=streamtube-media-test`, `QUEUE_PREFIX=streamtube-test`, `UPLOAD_PART_SIZE=5242880` and `QUEUE_BACKOFF_DELAY_MS=100`, and points `S3_PUBLIC_ENDPOINT` at `S3_ENDPOINT`, so the Compose `video-worker` never consumes test jobs and presigned URLs are reachable from inside the container. Video tests need MinIO, Redis and `ffmpeg` (present in the dev image).

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `CLAUDE.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the Bash tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.claude/rules/nestjs-testing.md` and load when you edit a test file.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles` — `["dotenv/config", "<rootDir>/test/set-test-env.ts"]` in `package.json` and `["dotenv/config", "<rootDir>/../src/test/set-test-env.ts"]` in `test/jest-e2e.json`. `set-test-env.ts` runs after `.env` is loaded and forces the test bucket and queue prefix (see "Test execution"). Without `dotenv/config`, `.env` is not loaded inside the Jest process. `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined or to the host's `localhost`, breaking container-to-container DNS.
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module

## Videos, Storage, Queue and Worker

Plan and decisions: `docs/phases/phase-03-videos/` and `docs/decisions/technical-decisions-phase-03-videos.md`.

### Modules

- `src/videos/` — `VideosModule`: `Video` entity (belongs to a `Channel`), `VideosService` (every status write lives here), `VideosController`, DTOs, part-plan and public-id utilities. Migration: `src/database/migrations/*-CreateVideos.ts`.
- `src/storage/` — `StorageModule`: `StorageService` over S3 (AWS SDK v3, MinIO locally). Two S3 clients: the internal one (`S3_ENDPOINT`, used by the API and the worker) and the public one (`S3_PUBLIC_ENDPOINT`, used only to presign URLs the client will call).
- `src/queue/` — `QueueModule`: BullMQ queue `video-processing` on Redis and `VideoProcessingProducer`. The job is `video.process` with `{ videoId }`, `jobId = videoId`, 3 attempts with exponential backoff (`QUEUE_BACKOFF_DELAY_MS`).
- `src/media/` — `MediaService`: `ffprobe` for duration and metadata, `ffmpeg` for the JPEG thumbnail, with permanent vs transient error classes (`src/media/media.errors.ts`).
- `src/worker/` — `WorkerModule` and `VideoProcessor`; `src/worker.ts` is the entry point (`NestFactory.createApplicationContext`, no HTTP).

### Endpoints (all require a JWT; owner-only, other users get `404 VIDEO_NOT_FOUND`)

| Method and path | Success | Purpose |
|---|---|---|
| `POST /videos` | 201 | Pre-registers a `draft` in the user's channel, opens a multipart upload, returns `public_id`, `part_size`, `part_count` and one presigned `PUT` URL per part. Body: `filename`, `size` (1 byte to 10 GiB), `content_type` (`VIDEO_ALLOWED_MIME_TYPES`) |
| `POST /videos/:publicId/complete` | 202 | Validates the uploaded parts, closes the multipart upload, checks the final size, moves the video to `processing` and enqueues the job |
| `DELETE /videos/:publicId/upload` | 204 | Cancels a `draft`: aborts the multipart upload, removes `videos/{id}/` and the row |
| `GET /videos/:publicId` | 200 | Video with status, duration and metadata |
| `GET /videos/:publicId/stream-url` | 200 | Presigned URL for playback, read with `Range` requests straight from storage (`206 Partial Content`) |
| `GET /videos/:publicId/download-url` | 200 | Presigned URL with `Content-Disposition: attachment` and the original filename |

The file bytes never pass through the API: the client sends parts directly to storage with the presigned URLs. `public_id` is 11 base64url characters (8 random bytes) and is the only identifier exposed in URLs.

### Status lifecycle

`draft` → `processing` → `ready` | `failed`. Every transition is a conditional update (`WHERE status = …`) inside `VideosService` (`complete`, `markReady`, `markFailed`). The worker skips a job whose video is missing or not in `processing`. A video with no video stream fails immediately with a curated reason; other failures are retried and, once attempts are exhausted, end as `failed` with a curated reason (never raw ffmpeg output or URLs).

### Storage layout

Single bucket (`S3_BUCKET`). Keys: `videos/{videoId}/original` and `videos/{videoId}/thumbnail.jpg`. There is no endpoint that exposes the thumbnail yet.

### Domain errors

`VIDEO_NOT_FOUND` (404), `VIDEO_NOT_READY` (409, stream or download of a video that is not `ready`), `INVALID_VIDEO_STATUS` (409), `UPLOAD_INCOMPLETE` (409). They live in `src/common/exceptions/domain.exception.ts` and are mapped by the global filter.

### Worker

`video-worker` runs the same image and code as `nestjs-api` from its own build output (`npm run build:worker` then `npm run start:worker`, output in `dist-worker/`), so an API build in the shared volume cannot delete files under it. It has no restart policy and waits for `db`, `minio` and `redis` to be healthy.

### Configuration

Variables are listed in `.env.example` and validated in `src/config/env.validation.ts`: `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`, `REDIS_HOST`, `REDIS_PORT`, `QUEUE_PREFIX`, `QUEUE_BACKOFF_DELAY_MS`, `UPLOAD_PART_SIZE` (default 64 MiB, minimum 5 MiB), `VIDEO_ALLOWED_MIME_TYPES`, `UPLOAD_PART_URL_TTL_SECONDS`, `STREAM_URL_TTL_SECONDS`, `DOWNLOAD_URL_TTL_SECONDS`. The 10 GiB size limit is a constant (`VIDEO_MAX_SIZE_BYTES` in `src/config/videos.config.ts`), not a setting. Hosts are Compose service names (`minio`, `redis`), except `S3_PUBLIC_ENDPOINT`, which is the address the client reaches (`http://localhost:9000` in dev).

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.
