---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-15
scope_description: "Backend + Docker infrastructure for video upload and processing: job queue, direct-to-storage upload of up to 10GB, draft pre-registration, background worker (ffprobe/ffmpeg) for metadata and thumbnail, unique video URL, streaming and download delivery, status lifecycle and failure handling, storage layout, and how tests exercise real storage/queue/worker."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — backend that delivers the videos module (draft pre-registration, upload orchestration, unique URL, stream/download endpoints), the video worker (same codebase, separate process — see TD-05), and the new Compose services (object storage, queue, worker).
- `next-frontend/` — Frontend deferred: the phase's capabilities have no screen bullet, and the challenge scope for this phase is backend-only. No open decision in this document. TD-02 and TD-08 are marked `Cross-layer` because they define the client-facing contract a future frontend will consume; the backend implements them now and the e2e tests act as the client.

The object storage itself is **not** an open decision: it is S3-compatible (MinIO locally, S3 in production), as the architecture diagram and the challenge statement fix. The TDs below decide **how** it is used, plus one infra TD (TD-14) forced by MinIO's change in image distribution.

---

## TD-01: Job Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** The architecture diagram leaves the Message Queue as "TBD". The API publishes one job per uploaded video, and a separate worker consumes it (FFmpeg work, minutes long for large files). The queue needs retries with backoff, a terminal failure signal, and job deduplication. It also has to be a real service the tests can exercise inside Docker Compose. Installed stack: NestJS 11.1.16, PostgreSQL 17, no Redis yet.

**Options:**

### Option A: BullMQ on Redis (`@nestjs/bullmq`)
- Official NestJS integration (`@nestjs/bullmq` 12.x supports Nest 11 and BullMQ 6). Jobs are stored in a new `redis` Compose service. Workers are `@Processor` classes extending `WorkerHost`.
- **Pros:** First-class Nest module (`BullModule.forRootAsync`/`registerQueueAsync` with `ConfigService`). Built-in `attempts` + exponential `backoff`, `UnrecoverableError` for non-retryable failures, deterministic `jobId` for dedup, and `prefix` for isolating environments/tests. Redis is the backend BullMQ calls "the most battle-tested". A visible queue container matches the architecture diagram and the challenge's "fila subindo no Compose".
- **Cons:** One more infrastructure service to run (Redis). It must be configured with `maxmemory-policy noeviction`, or BullMQ can lose keys. Two stores of state (Postgres + Redis).

### Option B: BullMQ 6 on PostgreSQL (`createPostgresBackend`)
- BullMQ 6 ships an optional PostgreSQL backend with the same `Queue`/`Worker` API, selected with `createPostgresBackend` (`@nestjs/bullmq` forwards a `backendFactory`). Jobs live in the existing `db` service.
- **Pros:** Same API as Option A, without a new service. Jobs sit next to relational data. Postgres 17 satisfies the ≥13 requirement.
- **Cons:** BullMQ's own docs call Redis "the default and the most battle-tested option", so the Postgres backend is much newer. Job churn adds write load to the primary DB, and the backend needs its own migrations (`runMigrations`) alongside TypeORM's. Without a dedicated queue container, the "fila real subindo no Compose" acceptance criterion becomes arguable.

### Option C: RabbitMQ (`@golevelup/nestjs-rabbitmq`)
- A full message broker in a `rabbitmq` Compose service. Publish/subscribe through the community NestJS wrapper.
- **Pros:** True broker semantics (routing, fan-out), good if later phases need event distribution. Durable queues and acks.
- **Cons:** No built-in delayed retry/backoff: it needs a dead-letter exchange + TTL plumbing. The current wrapper (9.3.0) requires `@nestjs/core ^11.1.24` (project has 11.1.16), forcing a framework upgrade. Heavier to operate and test than the job-queue alternatives, for a single job type.

### Option D: pg-boss
- A mature PostgreSQL-backed job queue (12.x). `send`/`work` API with `retryLimit`, `retryBackoff`, `singletonKey` and dead-letter queues.
- **Pros:** No new service. Mature, long-lived library with retry/backoff and dedup built in.
- **Cons:** No official NestJS module: lifecycle wiring is hand-written. Same "no dedicated queue container" concern as Option B. Queue tables live in the main database.

**Recommendation:** **Option A (BullMQ on Redis)**. It is the only option with an official NestJS integration *and* a dedicated, battle-tested backend. Retries, backoff, unrecoverable errors, dedup (`jobId`) and test isolation (`prefix`) are all built in, which TD-11 and TD-15 rely on. The cost is one small Redis container, which also makes the queue observable as a separate component, as the architecture diagram and the challenge expect.

**Decision:** A (BullMQ on Redis via `@nestjs/bullmq`)
**Libraries:** @nestjs/bullmq, bullmq

**Revisions:**
- 2026-12-15 — Records the libraries this decision introduces: `@nestjs/bullmq` (Nest module, `@Processor`/`WorkerHost`) and `bullmq` (`Queue`, `UnrecoverableError`, `jobId`, `prefix`). Redis is a Compose service, not an npm dependency. Rationale: the Libraries field was empty, so the library cache (`library-refs.md`) would not cover the queue (resolves IC-2).

---

## TD-02: Large-File Upload Protocol (up to 10GB)

**Scope:** Cross-layer

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** A 10GB file must not flow through the API process, which would hold a connection and memory or disk for minutes and degrade every other request. The client must send the bytes somewhere the API does not proxy. Storage is S3-compatible, with limits confirmed for both MinIO and AWS S3: parts of 5 MiB–5 GiB (last part may be smaller), at most 10,000 parts per upload. AWS S3 caps a single PUT at 5 GB.

**Options:**

### Option A: S3 multipart upload with presigned part URLs
- The API calls `CreateMultipartUpload`, computes a part plan, and returns one presigned `UploadPart` URL per part (`@aws-sdk/s3-request-presigner`). The client PUTs each part straight to storage. The API then completes the upload (see TD-03).
- **Pros:** Bytes never touch the API. Parts can be retried individually and uploaded in parallel. Works identically on MinIO and AWS S3, with no extra server.
- **Cons:** Three-step client contract (initiate → upload parts → complete). Presigned UploadPart URLs use `UNSIGNED-PAYLOAD`, so integrity comes from part ETags/checksums, not the signature. Abandoned uploads leave incomplete multipart uploads behind (see Notes).

### Option B: tus resumable protocol (`@tus/server` + `@tus/s3-store`)
- A tus server, mounted in the API or as a separate service, receives chunks over the tus protocol and forwards them to S3 using multipart under the hood.
- **Pros:** Standard resumable protocol, with mature clients (tus-js-client, Uppy). Built-in resume after network failure.
- **Cons:** Bytes flow through the tus server. Mounted in the API, that recreates the "API holds the file" problem; as a separate service, it is new infrastructure. Adds two dependencies and a protocol layer on top of the S3 multipart it uses internally anyway.

### Option C: Single presigned PUT
- The API returns one presigned `PutObject` URL, and the client uploads the whole file in one request.
- **Pros:** Simplest possible contract (one URL, one PUT).
- **Cons:** AWS S3 rejects single PUTs above 5 GB, so it fails the 10GB requirement in production even though MinIO would accept it locally. No partial retry: a network drop at 9GB restarts from zero.

**Recommendation:** **Option A (multipart + presigned part URLs)**. It is the only option that meets 10GB on both MinIO and AWS S3 while keeping every byte out of the API process. That is the core non-functional requirement of the phase. tus adds a server in the data path to obtain resumability that per-part retries already give.

**Decision:** A (S3 multipart upload with presigned part URLs)
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

**Revisions:**
- 2026-12-15 — Records the S3 SDK used by this and the related storage TDs (TD-03 `ListParts`, TD-08 presigned GET URLs, TD-13 internal/public endpoints): `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`. Rationale: no TD listed the storage client, so the library cache would not cover it (resolves IC-3).
- 2026-12-15 — Defines the upload initiation order and compensation: insert the `draft` row first (its internal ID keys the storage prefix per TD-12), then call `CreateMultipartUpload`; if the storage call fails, delete the draft row and return the error, so no orphan draft remains. Rationale: the storage key depends on the internal video ID, and holding a DB transaction open across a network call is avoided (resolves AMB-2).

---

## TD-03: Upload Completion and Processing Trigger

**Scope:** Backend

**Capability:** Transversal — covers: Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance; Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** After the parts are uploaded, someone must call `CompleteMultipartUpload` and something must enqueue the processing job ("processamento automático após upload"). This decides who finalizes the object and what triggers processing. Depends on TD-02 (Option A).

**Options:**

### Option A: Client calls a "complete" endpoint, sending the part list (PartNumber + ETag)
- The client collects each part's `ETag` response header and posts them to the API. The API calls `CompleteMultipartUpload`, then marks the video for processing and enqueues the job.
- **Pros:** This is the flow AWS documents. The API does no extra storage call to discover parts.
- **Cons:** Browser clients can only read `ETag` if the bucket's CORS exposes it (`ExposeHeaders: ETag`), which adds a storage-config dependency. The client must track and send ETags correctly, and the API must trust or validate them.

### Option B: Client calls a "complete" endpoint, and the API discovers the parts with `ListParts`
- The client signals "done". The API lists the uploaded parts itself, validates the count and sizes against the part plan, completes the upload, then enqueues the job.
- **Pros:** The server is the source of truth for what was uploaded. Smaller client contract (no ETag bookkeeping, no CORS `ExposeHeaders` requirement). Natural place to validate the part plan (TD-04).
- **Cons:** One extra storage round-trip per completion. `ListParts` pages at 1,000 parts on S3, irrelevant with the part sizes TD-04 implies (~160 parts for 10GB).

### Option C: Storage event notification triggers processing
- MinIO/S3 bucket notifications (`s3:ObjectCreated:CompleteMultipartUpload`) publish to the queue or a webhook. The client completes the upload directly against storage.
- **Pros:** Fully event-driven: the API is not involved after initiation.
- **Cons:** The client then needs a presigned *complete* call, and the API must reconcile events back to video rows. Notification targets are configured differently in MinIO and AWS (SQS/SNS/EventBridge), so dev and prod diverge. Hard to test deterministically. More moving parts than the phase needs.

**Recommendation:** **Option B (complete endpoint + server-side `ListParts`)**. It keeps the contract minimal and the API authoritative, without coupling correctness to bucket CORS or client bookkeeping. Order the operations so that a failure always leaves a retryable state: complete the object, then enqueue with a deterministic `jobId` (TD-11), then flip the status. Enqueuing is idempotent, so calling "complete" again is safe.

**Decision:** B (Complete endpoint + server-side `ListParts`)

**Revisions:**
- 2026-12-15 — Adds an owner-only cancel endpoint for abandoned or unwanted uploads: valid while the video is `draft`, it calls `AbortMultipartUpload`, deletes any objects under the video's prefix (TD-12) and removes the draft row; `failed` stays reserved for processing failures. Automatic cleanup of uploads that are never completed nor cancelled is out of scope for Phase 03 and recorded as a known gap. Rationale: the abandoned-upload edge case is made explicit and testable end-to-end (resolves AMB-1).
- 2026-12-15 — Replaces the completion order in the Recommendation ("complete, enqueue, then flip"): `ListParts` + validate against the part plan (TD-04) → `CompleteMultipartUpload` → conditional `UPDATE status = 'processing' WHERE status = 'draft'` → enqueue with `jobId` = video ID (TD-11). A repeated "complete" call on a video already in `processing` skips the storage steps and only re-enqueues (deduplicated by `jobId`). The worker writes a terminal state (`ready` | `failed`) only from `processing`, so a terminal state is never overwritten. Rationale: flip before enqueue, so the worker can never finish before the status flip and have its terminal state (TD-11) overwritten by the API (resolves IC-4).

---

## TD-04: Upload Limits, Part Plan and Validation

**Scope:** Backend

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** The 10GB limit has to be enforced even though the API never sees the bytes: presigned part URLs cannot cap the size of what is PUT. The part size also determines how many URLs are issued. Accepted formats need a rule as well. These values are shared by the DTO validation, the part-plan computation and the post-upload check.

**Options:**

### Option A: Declared size + server-computed part plan + post-completion verification
- On initiate, the client declares `fileName`, `contentType` and `sizeBytes`. The API rejects anything over 10 GiB (10,737,418,240 bytes) or outside a video MIME allowlist (`video/mp4`, `video/quicktime`, `video/webm`, `video/x-matroska`). It computes a fixed part size (e.g. 64 MiB → at most 160 parts for 10 GiB) and returns that many URLs. After completion, a `HeadObject` confirms the real size. Real "is it a video" verification is done by ffprobe in the worker (TD-06).
- **Pros:** Every limit is enforced server-side at both ends (declared and actual). The part plan is deterministic and testable. The MIME check rejects obvious mistakes early; ffprobe stays the source of truth.
- **Cons:** A malicious client can still upload more than declared until the post-completion check catches it and deletes the object, wasting storage for that window.

### Option B: Trust the declared size; validate format only with ffprobe
- The API validates `sizeBytes` and issues URLs, with no post-completion size check and no MIME allowlist.
- **Pros:** Simplest contract and fewest checks.
- **Cons:** The 10GB limit becomes advisory. Non-video files are only rejected after a worker run.

### Option C: Presigned POST policy with `content-length-range`
- Storage enforces the size through a POST policy condition.
- **Pros:** Storage-side hard limit.
- **Cons:** POST policies apply to single-request uploads only (≤5 GB on AWS), so they are incompatible with TD-02's multipart.

**Recommendation:** **Option A**. It is the only option that actually enforces 10GB with multipart. The fixed 64 MiB part size keeps the URL count small (≤160) and far from both S3 bounds (5 MiB minimum part size, 10,000 parts maximum). The limit values belong in config/constants, not scattered across files.

**Decision:** A (Declared size + server-computed part plan + post-completion verification)

**Revisions:**
- 2026-12-16 — Defines the outcome of the post-completion verification: when `HeadObject` reports a size different from the declared size, the API deletes the object and removes the draft row (same cleanup as the cancel flow in TD-03) and responds `409 UPLOAD_INCOMPLETE`; there is no `draft → failed` transition. Request field names follow the TD-10 revisions (`filename`, `size`, `content_type`), replacing `fileName` / `sizeBytes` / `contentType` in Option A above. Rationale: the multipart upload no longer exists after completion, so the client cannot resend parts and must start over; `failed` stays reserved for processing failures, keeping the TD-10 / TD-11 lifecycle intact.

---

## TD-05: Worker Runtime Topology

**Scope:** Backend

**Capability:** Transversal — covers: Serviço de processamento em segundo plano (filas); Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** The architecture diagram has a separate "Video Worker (FFmpeg)" container. FFmpeg work is CPU-heavy and long-running, and must not compete with HTTP request handling. The worker needs the `videos` table (to update status and metadata), storage access and the queue. It also needs FFmpeg binaries, which the current `node:*-slim` image lacks.

**Options:**

### Option A: Same NestJS codebase, separate entrypoint and Compose service
- A second bootstrap (Nest application context, no HTTP server) imports only the modules the worker needs and registers the queue processor. A `video-worker` Compose service runs it from an image that adds `ffmpeg`. The API process only produces jobs.
- **Pros:** Reuses entities, config namespaces, Joi validation, TypeORM setup and the storage service. No code duplication and no monorepo tooling. Isolates CPU load in its own container, as the architecture diagram shows. One test suite and one lint/tsc pass cover both.
- **Cons:** The worker entrypoint must be part of the build output (src vs dist). The image with ffmpeg is larger than the API's. The module graph must be split carefully so the worker does not boot HTTP-only modules.

### Option B: Separate subproject (`video-worker/`) with its own package.json
- A standalone Node service in the monorepo, with its own dependencies and Dockerfile.
- **Pros:** Strong isolation: independent deploys and dependency sets.
- **Cons:** Duplicates the entity, config and storage code, or forces a shared-package/monorepo tooling decision that the repository has not made. A second test/lint/tsc pipeline. Divergence risk on the `videos` schema.

### Option C: Processor inside the API process
- Register the BullMQ processor in the API's own module graph.
- **Pros:** Simplest wiring, with no extra container.
- **Cons:** FFmpeg runs compete with HTTP handling in the same container, the opposite of "sem impacto na performance". Contradicts the architecture diagram's separate worker container and the challenge's "worker subindo no Compose".

**Recommendation:** **Option A**. It matches the architecture (separate container) while keeping a single codebase, test suite and Definition of Done pass. The src-vs-dist concern is a known project gotcha (`nest-cli.json` assets), handled by building and running the worker from the compiled output.

**Decision:** A (Same NestJS codebase, separate entrypoint and Compose service)

**Revisions:**
- 2026-12-16 — Worker build: the worker entrypoint is compiled with its own TypeScript config into a separate output directory (`dist-worker`), and the `video-worker` Compose service runs from that compiled output. Rationale: the API build uses `deleteOutDir` and the project directory is a volume shared with the `nestjs-api` container, so sharing `dist` would let an API build or `start:dev` delete files from under a running worker; a separate output also keeps "run from the build" (the src-vs-dist concern in the Recommendation) verifiable on its own.

---

## TD-06: Metadata Extraction and Thumbnail Generation Method

**Scope:** Backend

**Capability:** Transversal — covers: Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** The worker must read up to 10GB from storage, extract duration and metadata (ffprobe), and grab one frame as the thumbnail (ffmpeg). Two choices are coupled: how the binaries are invoked, and how the worker reads the input. Note: `fluent-ffmpeg`, the historical Node wrapper, is now marked deprecated on npm ("Package no longer supported"), so it is not considered.

**Options:**

### Option A: System ffprobe/ffmpeg invoked directly, reading the input over a presigned GET URL
- The worker image installs `ffmpeg` from the OS package manager. The worker calls `ffprobe -print_format json -show_format -show_streams <url>` and `ffmpeg -ss <t> -i <url> -frames:v 1 …` through `child_process.execFile`, passing a short-lived presigned GET URL as the input. FFmpeg's HTTP protocol auto-detects seekability (`seekable=-1`) and issues Range requests, so only headers and the frames it needs are transferred.
- **Pros:** No full 10GB copy to local disk, and no temp volume sizing. No wrapper dependency. JSON output from ffprobe is parsed into typed metadata. `-ss` before `-i` seeks without decoding the whole file.
- **Cons:** Files with the index (`moov`) at the end cause extra seeks over HTTP, which are slower but still correct. The worker must be able to reach storage through the URL host it signs (TD-13). Command construction and error parsing are hand-written.

### Option B: Download the original to a temp volume, then run ffprobe/ffmpeg locally
- Stream the object to a worker-local file, then process it from disk.
- **Pros:** Local seeks are fast, and file layout does not matter.
- **Cons:** Up to 10GB of disk I/O and space per job, plus a temp volume to size and clean (including after crashes). Processing time grows with the full download even though only a few frames are needed.

### Option C: npm-bundled static binaries (`ffmpeg-static` / `ffprobe-static`) instead of OS packages
- Binaries come pinned through npm rather than the OS. Input access is still A or B.
- **Pros:** FFmpeg version pinned in `package-lock.json`, identical across machines.
- **Cons:** Adds large binary dependencies to every `npm install`, including the API container, which does not need them. Upstream static builds lag OS packages on security fixes. Only changes *where* the binary comes from, not the processing model.

**Recommendation:** **Option A**. Reading through a presigned URL avoids copying 10GB per job, which is the dominant cost at this file size. OS-packaged FFmpeg keeps the binary out of the API's dependency tree. Thumbnail frame policy: take the frame at 10% of the duration (clamped to the first second for very short clips), avoiding black intro frames, encoded as JPEG.

**Decision:** A (System ffprobe/ffmpeg over a presigned GET URL)

**Revisions:**
- 2026-12-15 — Fixes the extracted data contract: `duration` as its own column, plus a `metadata` jsonb holding a curated ffprobe subset (`width`, `height`, video codec, container format, bitrate); the raw ffprobe output is not stored. Rationale: the capability's "metadados" was unspecified and the Data Model needs a concrete contract (resolves AMB-4).

---

## TD-07: Unique Video URL Identifier

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Each video needs a public identifier for its URL that never collides. It should stay stable when the title changes (title editing arrives in Phase 04) and not leak internal IDs unnecessarily. Existing entities use UUID primary keys.

**Options:**

### Option A: Expose the UUID primary key
- The URL uses the row's `id` (`/videos/3f2b…`).
- **Pros:** Zero extra columns or generation logic. Uniqueness guaranteed by the PK.
- **Cons:** 36-character URLs. Couples the public URL to the internal key forever.

### Option B: Random short public ID (11-char base64url) in a separate unique column
- Generate 8 random bytes with `node:crypto` and encode them base64url (64 bits, the YouTube-style length). Store them in a `UNIQUE` column and retry on the rare collision.
- **Pros:** Short, URL-safe, opaque, independent from the PK and from the title. The DB constraint guarantees "sem conflito", and the retry handles races. No new dependency (`nanoid`'s current majors are ESM-only, which adds friction in this CommonJS + ts-jest project).
- **Cons:** One extra indexed column plus collision-retry logic, which should be covered by a test.

### Option C: Title-derived slug + random suffix
- `my-video-title-x7k2`.
- **Pros:** Human-readable, SEO-friendly URLs.
- **Cons:** The title is not known or final at upload start (draft pre-registration). Editing the title in Phase 04 would change the URL or leave it stale. Still needs the random suffix for uniqueness.

**Recommendation:** **Option B**. It gives short, stable, collision-safe URLs that survive Phase 04 title edits. It mirrors the retry-on-unique-violation approach the project already uses for channel nicknames.

**Decision:** B (Random 11-char base64url public ID in a separate unique column)

---

## TD-08: Streaming and Download Delivery

**Scope:** Cross-layer

**Capability:** Transversal — covers: Reprodução via streaming (sem necessidade de download completo); Download do vídeo pelo usuário

**Context:** Streaming means the player fetches byte ranges (HTTP `Range` → `206 Partial Content`) instead of the full file. Download means the browser saves the file (`Content-Disposition: attachment`). The architecture diagram already states "Frontend → Object Storage: Streams", so bytes are expected to come from storage, not the API. One constraint matters: an HTML `<video src>` cannot send an `Authorization: Bearer` header, while this API authenticates with Bearer JWTs. Depends on TD-09 and TD-13.

**Options:**

### Option A: API authorizes, then redirects (`302`) to a short-lived presigned GET URL
- `GET /videos/:publicId/stream` checks access and redirects to a presigned GET. Storage answers Range requests with 206 natively. The download endpoint does the same with `response-content-disposition=attachment`.
- **Pros:** Bytes never pass through the API. Range/206 handled by storage. Very small endpoints.
- **Cons:** For owner-only access (TD-09), the redirect endpoint itself needs the Bearer header, which a `<video>` tag cannot send. It works for API clients and tests, but not directly from a browser player.

### Option B: API proxies the bytes, forwarding `Range`
- The API calls `GetObject` with the client's `Range` and pipes the stream back as 206.
- **Pros:** One origin, so auth works like any other endpoint and cookies work behind a BFF.
- **Cons:** Every byte of every playback flows through the API process: the "travar o sistema" failure mode this phase exists to avoid. Hand-written Range/206/416 handling.

### Option C: API returns the presigned URLs as JSON
- `GET /videos/:publicId/stream-url` returns `{ url, expiresAt }`, and a download variant returns an attachment-disposition URL. The client puts the URL in `<video src>` or an `<a href>`.
- **Pros:** Bytes come straight from storage, with Range/206 native. Works with Bearer auth, because the client fetches the URL with its token and the player uses an unauthenticated presigned URL. Easy to assert in e2e: fetch the URL, then request a range and expect 206.
- **Cons:** Two hops for the client. The URL expires, so long sessions must refresh it. The presigned URL is a bearer capability until it expires (mitigated by a short TTL).

**Recommendation:** **Option C (presigned URLs returned as JSON)**. It keeps the API out of the data path, as the architecture diagram expects, gets Range/206 from storage for free, and works with the project's Bearer-token auth, where a redirect into `<video src>` cannot. Use a TTL of a few hours for stream URLs and minutes for download URLs, kept in config.

**Decision:** C (Presigned URLs returned as JSON)

**Revisions:**
- 2026-12-16 — Response fields follow the project's snake_case convention: the stream and download URL endpoints return `{ url, expires_at }`, replacing `expiresAt` in Option C above. Rationale: the existing API uses snake_case in requests and responses (`new_password`, `refresh_token`, `access_token`), and one convention across the API is the standard practice.

---

## TD-09: Media Access Policy in Phase 03

**Scope:** Backend

**Capability:** Transversal — covers: Reprodução via streaming (sem necessidade de download completo); Download do vídeo pelo usuário

**Context:** In this phase, every video is a draft ("pré-cadastro como rascunho"). Publication and visibility (public/unlisted) are Phase 04 capabilities, and "Acesso anônimo à visualização de vídeos" is a Phase 05 capability. Phase 03 still has to deliver working streaming and download, so it must decide who may obtain the media URLs before those phases exist.

**Options:**

### Option A: Owner-only while the video is a draft
- Only the authenticated owner of the video's channel can get stream/download URLs or see status. Others get `404` (not `403`, to avoid confirming that a draft exists).
- **Pros:** Consistent with "rascunho" semantics. Does not pre-empt Phase 04 (visibility) or Phase 05 (anonymous access). Those phases *extend* the rule (published → public) instead of retroactively restricting something already public.
- **Cons:** No anonymous playback yet, so a demo needs a logged-in owner.

### Option B: Anyone with the unique URL, once processing is ready
- `ready` videos are reachable by public ID without authentication (unlisted-like).
- **Pros:** Demonstrates anonymous streaming early.
- **Cons:** Implements Phase 05's capability ahead of time, and Phase 04's visibility model on top of it, which breaks scope limits. Exposes drafts, which Phase 04 would then have to lock down.

### Option C: Any authenticated user
- **Pros:** Simple guard reuse.
- **Cons:** An arbitrary middle ground that matches no capability, and leaks drafts to every user.

**Recommendation:** **Option A (owner-only while draft)**. It delivers the phase's streaming and download deliverables without implementing Phase 04 or 05 scope. Later phases only add rules.

**Decision:** A (Owner-only)

**Note:** With TD-10 decided as a single status enum, `draft` names only the pre-upload state. No publication concept exists in this phase, so the rule applies to every video regardless of `status`: only the owner of the video's channel gets its status and its stream/download URLs. Phase 04 (publication/visibility) and Phase 05 (anonymous access) relax it.

**Revisions:**
- 2026-12-15 — Defines media access before the video is ready: when the owner requests stream or download URLs and `status` is not `ready` (`draft`, `processing` or `failed`), the service throws a domain exception that the inherited error filter (phase-02-auth/TD-07) maps to `409 Conflict` with a `VIDEO_NOT_READY`-style code. Rationale: the not-ready case was undefined; a domain error reuses the existing error envelope (resolves AMB-3).
- 2026-12-16 — Defines the response for a non-owner: every video request (`GET /videos/:publicId`, complete, cancel, stream and download URLs) from an authenticated user who does not own the video returns `404 VIDEO_NOT_FOUND`, the same as a nonexistent video. Rationale: in Phase 03 every video is owner-only, so to anyone else it does not exist; masking it as 404 avoids `publicId` enumeration and stays valid for drafts once Phase 04 publishes videos.

---

## TD-10: Video Status Model

**Scope:** Backend

**Capability:** Transversal — covers: Pré-cadastro automático do vídeo como rascunho ao iniciar o upload; Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** The video is pre-registered as a draft at upload start, then goes through upload, processing and success or failure. Phase 04 adds "fluxo de rascunho → publicação" and a management panel that shows "status". The shape chosen now determines whether Phase 04 extends or restructures it. The challenge statement's example is a single field ("rascunho → processando → pronto/erro").

**Options:**

### Option A: Single status enum
- `draft` (created, awaiting upload) → `processing` → `ready` | `failed`. Phase 04 would add values such as `published`.
- **Pros:** One column, and the simplest queries. Matches the challenge's example literally.
- **Cons:** Mixes two independent dimensions: *publication* (draft/published) and *processing* (uploading/processing/ready/failed). In Phase 04 a published video would lose the "ready" information, and states like "draft but failed" or "published and ready" become ambiguous. Phase 04 must restructure the column, with data migration.

### Option B: Two orthogonal columns: publication status + processing status
- `status` (publication): `draft` only in this phase, and Phase 04 adds `published`. `processing_status`: `pending_upload` → `processing` → `ready` | `failed`, with `processing_error` holding the failure reason.
- **Pros:** Each dimension evolves alone: Phase 04 adds publication values without touching processing. Natural invariant for Phase 04 ("only `ready` videos can be published"). The full lifecycle (draft → processing → ready/failed) is still visible in the database.
- **Cons:** Two enums to keep coherent, and slightly more verbose queries. Departs from the challenge's single-field example, so the docs must show where each part of the lifecycle lives.

**Recommendation:** **Option B (two orthogonal columns)**. Phase 04's publication flow is already planned, and separating the dimensions now avoids a restructuring migration then. The lifecycle the challenge asks for is fully represented: `status=draft` from pre-registration, and `processing_status` moving through processing to ready/failed. If staying literally close to the challenge's example matters more than Phase 04 evolution, Option A is acceptable with that cost made explicit.

**Decision:** A (Single status enum)

**Note:** The decision deliberately diverges from the Recommendation, to follow the lifecycle the phase-03 challenge statement prescribes literally: one `status` field going `draft` (pre-registered at upload start, awaiting upload) → `processing` → `ready` | `failed`, with a separate nullable column holding the failure reason. Accepted cost: when Phase 04 introduces publication, it will have to restructure this column, or add a separate publication column, with a data migration.

**Revisions:**
- 2026-12-15 — Clarifies the Option A model implementation must follow: a single `status` column `draft` → `processing` → `ready` | `failed` (no `processing_status` column), plus a nullable failure-reason column. The Recommendation prose above describes Option B and does not apply. Rationale: the decision deliberately follows the challenge's literal single-field lifecycle; the Phase 04 restructuring cost is accepted (resolves IC-1).
- 2026-12-15 — Defines the draft row created at upload initiation. Owner: `videos.channel_id` → `channels` (users ↔ channels is 1:1); "owner" in TD-09 (owner-only media access) and TD-03 (owner-only cancel) means `channel.user_id` equals the authenticated user. Initial fields: the initiate request carries `filename`, `size` (TD-04) and `contentType`; the draft stores `title` = filename without its extension, `description` = null, `original_filename`, `size_bytes` and `mime_type`, with `status = 'draft'`. Phase 04 edits the title. Rationale: FK to the channel, with title taken from the filename, keeps the Phase 03 contract minimal and matches the channel-centric Phase 04 (channel dashboard, public page) (resolves AMB-5).
- 2026-12-16 — The initiate request field is `content_type`, replacing `contentType` in the revision above (`filename` and `size` are unchanged). Rationale: the existing API uses snake_case in requests and responses (`new_password`, `refresh_token`, `access_token`), and one convention across the API is the standard practice.

---

## TD-11: Processing Failure Handling, Retries and Idempotency

**Scope:** Backend

**Capability:** Transversal — covers: Serviço de processamento em segundo plano (filas); Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** Processing can fail transiently (storage hiccup, worker restart mid-job) or permanently (the file is not a decodable video). The system must not loop forever, must not leave a video stuck in `processing`, and must tolerate the same job being delivered twice (redelivery after a crash, or a repeated "complete" call). Depends on TD-01 and TD-10.

**Options:**

### Option A: Bounded retries with exponential backoff, permanent errors fail fast, terminal `failed` state
- Jobs get, for example, `attempts: 3` with exponential `backoff`. Permanent errors (ffprobe finds no video stream) throw BullMQ's `UnrecoverableError` and skip retries. When attempts are exhausted, the worker sets `processing_status=failed` with a `processing_error` reason. `jobId = video id` deduplicates enqueues. The job writes to deterministic storage keys and overwrites the same row fields, so re-running it is idempotent.
- **Pros:** Transient faults self-heal, and bad files fail in seconds instead of after all retries. The terminal state is visible to the owner. Duplicate delivery is harmless.
- **Cons:** The error classification (transient vs permanent) must be maintained. No automatic recovery once `failed`; a manual reprocess is out of this phase's scope.

### Option B: No automatic retries: fail on first error
- Any error marks the video `failed` immediately.
- **Pros:** Simplest. Never repeats work.
- **Cons:** Transient storage or worker blips permanently fail valid uploads of up to 10GB, a poor outcome for the user.

### Option C: Retries plus a dead-letter queue for operator inspection
- Same as Option A, but exhausted jobs are moved to a DLQ for manual triage before the video is marked failed.
- **Pros:** Operational visibility into failures.
- **Cons:** Needs tooling and a process to drain the DLQ that this phase does not have. BullMQ already keeps failed jobs inspectable in their own set.

**Recommendation:** **Option A**. It handles both failure classes correctly with BullMQ primitives (`attempts`, `backoff`, `UnrecoverableError`, `jobId`), guarantees a terminal state in the database, and makes redelivery safe without extra infrastructure.

**Decision:** A (Bounded retries + `UnrecoverableError` + terminal `failed` state)

**Note:** Under TD-10 Option A, the terminal state is `status=failed`, not `processing_status=failed` as worded in the option above, and the reason goes to the failure-reason column defined by TD-10.

**Revisions:**
- 2026-12-16 — The worker does not write the video status itself: the videos module owns the terminal transitions and exposes them as operations — `processing → ready` (with duration, metadata and thumbnail key) and `processing → failed` (with the failure reason) — each a conditional write applied only while the status is `processing`; the worker processor calls them. Rationale: status rules live in a single module (single responsibility, as the project's CLAUDE.md requires), and the `WHERE status = 'processing'` guard from the TD-03 revision is enforced in one place instead of being duplicated in the worker.

---

## TD-12: Storage Layout (Buckets and Object Keys)

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** Originals and thumbnails must be stored in a way that supports per-video cleanup, idempotent reprocessing (TD-11) and future policies. For example, thumbnails may become publicly readable when the home grid arrives in Phase 07. Keys must not embed user-controlled input such as the original filename.

**Options:**

### Option A: Single bucket, per-video prefix keyed by internal video ID
- One bucket (e.g. `streamtube-media`) with `videos/{videoId}/original` and `videos/{videoId}/thumbnail.jpg`. The original filename is stored as a DB column only.
- **Pros:** One bucket to provision, configure and clean in tests. Deleting a video is a prefix delete. Deterministic keys make reprocessing idempotent. A bucket policy can still target the `*/thumbnail.jpg` keys later.
- **Cons:** Different policies for originals and thumbnails need prefix-level rules instead of whole-bucket settings.

### Option B: Separate buckets for originals and thumbnails
- `videos` and `thumbnails` buckets, keyed by `{videoId}`.
- **Pros:** Bucket-level policies, such as public-read thumbnails, are trivial.
- **Cons:** Two buckets to create, configure and clean, plus two config keys. Video cleanup spans buckets.

### Option C: Channel-scoped prefix
- `channels/{channelId}/videos/{videoId}/…`.
- **Pros:** Easy per-channel listing and accounting.
- **Cons:** Keys depend on ownership, which is not needed now and complicates any future ownership transfer. Gains nothing for this phase's capabilities.

**Recommendation:** **Option A**. It is the simplest layout that supports idempotent processing and prefix cleanup. Keying by the internal video ID, not the public ID from TD-07, keeps storage independent from the URL scheme. Prefix-level policy covers the Phase 07 public-thumbnail case if it arises.

**Decision:** A (Single bucket, per-video prefix keyed by internal video ID)

**Revisions:**
- 2026-12-16 — Bucket provisioning: the API's storage module ensures its configured bucket exists when it initializes (checks for it and creates it only if missing), so the media bucket and the dedicated test bucket (TD-15) are both provisioned by the application; there is no separate `minio-init` service in Compose. Rationale: `docker compose up -d` brings up a working stack with no extra container or startup ordering, the test bucket needs no separate setup script, and the check is idempotent, so it is harmless where the bucket is provisioned externally (e.g. S3 in production).

---

## TD-13: Presigned URL Endpoint Addressing (Internal vs Public Host)

**Scope:** Backend

**Capability:** Transversal — covers: Serviço de armazenamento de arquivos (vídeos e thumbnails); Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance; Reprodução via streaming (sem necessidade de download completo); Download do vídeo pelo usuário

**Context:** Inside Compose, the API and worker reach storage at the service name (`http://minio:9000`), as the project's Docker networking rule requires. Clients outside the Compose network (a browser, `curl` on the host) cannot resolve `minio`. SigV4 presigned URLs embed and sign the host, so a URL signed for `minio:9000` cannot simply be rewritten to `localhost:9000`. This decision sets the env keys shared by the Joi schema, `.env.example`, `compose.yaml` and the storage service.

**Options:**

### Option A: Two endpoints: internal for server-side calls, public for client-facing presigning
- `S3_ENDPOINT=http://minio:9000` is used for server-side operations (create/complete multipart, ListParts, HeadObject, PutObject of the thumbnail) and for the URLs the worker itself consumes. `S3_PUBLIC_ENDPOINT` (e.g. `http://localhost:9000` in dev, the S3 endpoint in prod) is used only to presign URLs handed to clients. Presigning is a local computation, so the public-endpoint client never needs to connect.
- **Pros:** Respects the Docker networking rule and produces URLs valid for whoever uses them. Works unchanged against AWS S3 (both values point to S3). Tests running inside the Compose network can set the public endpoint to the internal host.
- **Cons:** Two S3 client instances or configs, and two env keys. Easy to use the wrong one, so it needs tests that assert which host each URL carries.

### Option B: Single endpoint plus a hostname alias on the client side
- Sign everything with `minio:9000`, and make clients resolve `minio` (hosts-file entry on the developer machine).
- **Pros:** One client and one env key.
- **Cons:** Requires manual OS configuration on every machine. Breaks for any real client. Production would diverge anyway.

### Option C: Reverse proxy exposing storage under the API's origin
- An nginx service routes `/storage/*` to MinIO, and URLs are signed for that origin.
- **Pros:** Single public origin, no CORS between origins.
- **Cons:** A new infrastructure service, and SigV4 host/path signing must survive the proxy rewrite. Over-engineering for this phase.

**Recommendation:** **Option A (two endpoints)**. It is the only option that honors the project's "service name, never localhost" rule for container-to-container traffic while handing clients URLs they can actually reach. It maps one-to-one to production S3.

**Decision:** A (Two endpoints: internal + public)

---

## TD-14: MinIO Container Image Source

**Scope:** Repo-wide

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** MinIO stopped publishing official community images in October 2025 and moved the community edition to source-only, with the repository in maintenance mode since December 2025. Verified while preparing this document: `minio/minio` and `minio/mc` are no longer available on Docker Hub (`object not found`), and `quay.io/minio/minio` is unavailable too. MinIO stays the chosen local S3 server, but `compose.yaml` needs an image that actually pulls.

**Options:**

### Option A: Chainguard images, pinned by digest
- `cgr.dev/chainguard/minio` for the server and `cgr.dev/chainguard/minio-client` for bucket bootstrap. Both are freely pullable, rebuilt from MinIO source with security patches.
- **Pros:** Maintained, minimal images that pull today. Pinning by digest keeps the environment reproducible.
- **Cons:** The free tier tracks `latest`, so a digest pin is needed for reproducibility and must be bumped deliberately. Entrypoint/user conventions differ slightly from the old official image.

### Option B: Build MinIO from upstream source in the repo
- A Dockerfile builds a pinned MinIO release tag from source during `docker compose build`.
- **Pros:** Full control of the version. No third-party image provider.
- **Cons:** Slow first build (Go toolchain) and more build code to maintain for a dev-only dependency.

### Option C: `bitnamilegacy/minio`
- The frozen Bitnami image, still pullable.
- **Pros:** Drop-in, familiar configuration.
- **Cons:** Explicitly legacy and unmaintained. Receives no security fixes.

**Recommendation:** **Option A (Chainguard, digest-pinned)**. It is the maintained, pullable option with the least build cost. MinIO is dev-only here (production targets S3), so the provider change does not affect the production design.

**Decision:** A (Chainguard images, pinned by digest)

---

## TD-15: Test Strategy for Storage, Queue and Worker

**Scope:** Backend

**Capability:** Transversal — covers: Serviço de armazenamento de arquivos (vídeos e thumbnails); Serviço de processamento em segundo plano (filas); Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance; Processamento automático do vídeo após upload (extração de duração e metadados); Reprodução via streaming (sem necessidade de download completo)

**Context:** The project rule is to test against the real Compose services rather than mock what can run for real. Integration and e2e suites already share one Postgres and must run serially (`--runInBand`). The new services add two hazards. First, a running `video-worker` container would consume jobs enqueued by the tests on the same queue, making results nondeterministic. Second, tests run inside the `nestjs-api` container, so client-facing presigned URLs must be reachable from there (TD-13). Tests must also not upload 10GB.

**Options:**

### Option A: Real Compose services with isolation by namespace, serialized runs, in-process worker
- Tests use the real MinIO and Redis, with a dedicated test bucket and a test-only BullMQ `prefix`, so the Compose worker never sees test jobs. Suites run serially and clean the bucket, queue and tables between tests. Worker tests start the processor in-process, and the e2e drives initiate → part upload (small generated fixture) → complete → poll until `ready` → Range request returns 206. Fixtures are generated with `ffmpeg -f lavfi` instead of committed binaries. The 10GB limit is tested through validation, not volume.
- **Pros:** Exercises the real S3 API, queue semantics and ffprobe/ffmpeg, matching the project's "não mocke o que dá para testar de verdade" rule. Deterministic despite the Compose worker running. No new dependencies.
- **Cons:** Slower suites. Cleanup discipline is required for the bucket and queue keys. The test environment needs ffmpeg wherever worker tests run.

### Option B: Testcontainers (ephemeral MinIO/Redis per suite)
- Each suite starts throwaway containers.
- **Pros:** Perfect isolation per suite.
- **Cons:** Tests run inside the `nestjs-api` container, which has no Docker socket, so this needs Docker-in-Docker or socket mounting. It is a new dependency and duplicates services Compose already runs.

### Option C: Mock S3 and the queue in integration tests; real services only in e2e
- Use `aws-sdk-client-mock` and fake queues below the e2e layer.
- **Pros:** Fast unit/integration runs.
- **Cons:** Mocks never catch the real failure modes (signature/host issues, part-size limits, queue redelivery). This contradicts the project testing guide ("Mock configured libs" is listed as an anti-pattern).

**Recommendation:** **Option A**. It follows the existing shared-infrastructure test pattern and the testing guide's stance on real dependencies. The queue `prefix` plus test bucket remove the Compose-worker interference without new tooling.

**Decision:** A (Real Compose services, namespace isolation, serialized runs, in-process worker)

---

## Decisions Summary

| ID | Scope | Decision | Recommendation | Choice |
|----|-------|----------|----------------|--------|
| TD-01 | Backend | Job queue technology | **A** (BullMQ on Redis via `@nestjs/bullmq`) | **A** |
| TD-02 | Cross-layer | Large-file upload protocol (≤10GB) | **A** (S3 multipart + presigned part URLs) | **A** |
| TD-03 | Backend | Upload completion and processing trigger | **B** (complete endpoint + server-side `ListParts`) | **B** |
| TD-04 | Backend | Upload limits, part plan and validation | **A** (declared size + 64 MiB part plan + `HeadObject` check + MIME allowlist) | **A** |
| TD-05 | Backend | Worker runtime topology | **A** (same codebase, separate entrypoint + Compose service) | **A** |
| TD-06 | Backend | Metadata extraction and thumbnail method | **A** (system ffprobe/ffmpeg over presigned GET URL) | **A** |
| TD-07 | Backend | Unique video URL identifier | **B** (11-char base64url public ID, unique column + retry) | **B** |
| TD-08 | Cross-layer | Streaming and download delivery | **C** (presigned URLs returned as JSON) | **C** |
| TD-09 | Backend | Media access policy in Phase 03 | **A** (owner-only while draft; 404 for others) | **A** |
| TD-10 | Backend | Video status model | **B** (publication `status` + `processing_status`) | **A** |
| TD-11 | Backend | Failure handling, retries and idempotency | **A** (bounded retries + `UnrecoverableError` + terminal `failed`) | **A** |
| TD-12 | Backend | Storage layout | **A** (single bucket, `videos/{videoId}/…`) | **A** |
| TD-13 | Backend | Presigned URL endpoint addressing | **A** (internal + public endpoints) | **A** |
| TD-14 | Repo-wide | MinIO container image source | **A** (Chainguard images, digest-pinned) | **A** |
| TD-15 | Backend | Test strategy for storage, queue and worker | **A** (real services, namespace isolation, serialized, in-process worker) | **A** |

---

## Notes for downstream pipeline

- **Dependencies between TDs:** TD-03 and TD-04 assume TD-02 = A. TD-08 depends on TD-09 (access rule) and TD-13 (URL host). TD-11 assumes TD-01 = A (`UnrecoverableError`, `jobId`, `attempts`/`backoff`) and TD-10 (which column holds `failed`). TD-15 assumes TD-01 = A (queue `prefix`) and TD-13 (public endpoint override in tests). If TD-01 changes to B/C/D, revisit TD-11 and TD-15.
- **Env keys implied by the recommendations** (single Joi schema + `.env.example` + `compose.yaml`): S3 internal endpoint, S3 public endpoint, region, access key, secret key, bucket; Redis host/port; queue prefix; upload part size and max size; presigned URL TTLs. Hosts use Compose service names (`minio`, `redis`), never `localhost`, except the client-facing public endpoint.
- **Open item not decided here (for `plan-validate` to surface):** cleanup of abandoned uploads (videos stuck in `status=draft` with an incomplete multipart upload). MinIO does **not** support the `AbortIncompleteMultipartUpload` lifecycle action, so on MinIO any cleanup would have to be app-driven (`AbortMultipartUpload`). Decide whether this phase handles it (e.g. a scheduled job) or explicitly defers it.
- **Build/runtime gotchas to carry into the plan:** the worker entrypoint must exist in `dist/` (project "Build Assets" rule); the worker image needs `ffmpeg`, and so does any container running worker tests; Redis must run with `maxmemory-policy noeviction`; the bucket must be created at startup (bootstrap step with the MinIO client image from TD-14).
- **Docs to update at the end of the phase:** `docs/diagrams/software-arch.mermaid` still labels the queue "TBD", so update it once TD-01 is decided. Update the root `CLAUDE.md` (Message Queue line) and `nestjs-project/CLAUDE.md` (new services, worker commands, videos endpoints) per the challenge.

Sources consulted during research:

- [NestJS Bull/BullMQ integration (`@nestjs/bullmq`)](https://github.com/nestjs/bull): `BullModule.forRootAsync`, `registerQueueAsync`, `@Processor`/`WorkerHost`, `RegisterQueueOptions` (`prefix`, `defaultJobOptions`, `backendFactory`).
- [BullMQ — Retrying failing jobs](https://docs.bullmq.io/guide/retrying-failing-jobs): `attempts` + exponential `backoff` semantics.
- [BullMQ — PostgreSQL backend](https://docs.bullmq.io/guide/postgresql): `createPostgresBackend`; "Redis backend remains the default and the most battle-tested option"; Postgres ≥13.
- [BullMQ — Going to production](https://docs.bullmq.io/guide/going-to-production): `maxmemory-policy noeviction`, `maxRetriesPerRequest: null` for workers.
- [pg-boss](https://github.com/timgit/pg-boss): `retryLimit`/`retryBackoff`/`singletonKey`/dead letter.
- [AWS SDK for JavaScript v3](https://github.com/aws/aws-sdk-js-v3): presigner forces `UNSIGNED-PAYLOAD` for presigned `UploadPart`; ETag/CORS requirement for browser part uploads; `GetObject` `Range` and `response-content-disposition` (requires a presigned/signed request); `forcePathStyle`.
- [MinIO — Thresholds and limits](https://github.com/minio/docs/blob/main/source/operations/concepts/thresholds.rst) and [S3 API compatibility](https://github.com/minio/docs/blob/main/source/reference/s3-api-compatibility.rst): 5 MiB–5 GiB parts, 10,000 parts; `AbortIncompleteMultipartUpload` lifecycle not supported.
- [Amazon S3 — Uploading objects](https://docs.aws.amazon.com/AmazonS3/latest/userguide/upload-objects.html) and [multipart upload limits](https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html): single PUT up to 5 GB; multipart limits.
- [FFmpeg documentation](https://ffmpeg.org/ffmpeg-all.html): HTTP protocol `seekable` auto-detection; `-ss` as input option seeks before decoding.
- MinIO distribution change: [InfoQ — MinIO maintenance mode and S3 API alternatives](https://infoq.com/news/2025/12/minio-s3-api-alternatives/), [It's FOSS — MinIO moves away from open source](https://itsfoss.com/news/minio-moves-away-from-open-source/), [Chainguard MinIO containers](https://www.chainguard.dev/unchained/secure-and-free-minio-chainguard-containers). Image availability verified locally with `docker manifest inspect` on 2026-12-15.
- npm registry (verified 2026-12-15): `bullmq` 6.7.14, `@nestjs/bullmq` 12.0.2 (peers Nest 10–12, BullMQ 3–6), `@aws-sdk/client-s3` 3.1190.0, `pg-boss` 12.42.1, `@golevelup/nestjs-rabbitmq` 9.3.0 (peers `@nestjs/core ^11.1.24`), `fluent-ffmpeg` 2.1.3 (deprecated).
- In-repo: `docs/project-plan.md` (Phases 03–05), `docs/diagrams/software-arch.mermaid`, `docs/decisions/technical-decisions-phase-02-auth.md` (format; nickname retry pattern), `nestjs-project/CLAUDE.md` (Docker networking, Build Assets, test serialization), `testing-guide-nestjs-project` skill (real dependencies over mocks).
