---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-14T16:14:13.725549314-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-16T15:20:29.869014096-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-14T16:14:13.723360932-03:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-12-14T16:14:13.724718436-03:00"
  docs/phases/phase-02-auth/context.md: "2026-12-14T16:14:13.725014014-03:00"
  docs/phases/phase-02-auth-frontend/context.md: "2026-12-14T16:14:13.724763341-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-14T16:14:13.661421163-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-15T17:56:18.791326269-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Upload e Processamento de Vídeos

**Capabilities** (literal, `docs/project-plan.md`):

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** _Not specified._
**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.
**Affected subprojects:** _None explicitly named in the phase section._
**Deferred subprojects:** _None._
**Sequencing notes:** Depende de: Fase 01, Fase 02

**Neighbors (for boundary detection only):**

- **Phase 02:** Fluxo completo de criação de conta, confirmação por e-mail, login, logout e recuperação de senha.
- **Phase 04:** Edição das informações do vídeo, fluxo de rascunho e publicação, painel de administração do canal e página pública.

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | phase | Backend | Job Queue Technology | decided | A (BullMQ on Redis via `@nestjs/bullmq`) | @nestjs/bullmq, bullmq |
|     └─ Last revision: 2026-12-15 — Records the libraries this decision introduces: `@nestjs/bullmq` (Nest module, `@Processor`/`Wor… | | | | | | |
| phase-03-videos/TD-02 | phase | Cross-layer | Large-File Upload Protocol (up to 10GB) | decided | A (S3 multipart upload with presigned part URLs) | @aws-sdk/client-s3, @aws-sdk/s3-request-presigner |
|     └─ Last revision: 2026-12-15 — Defines the upload initiation order and compensation: insert the `draft` row first (its internal… | | | | | | |
| phase-03-videos/TD-03 | phase | Backend | Upload Completion and Processing Trigger | decided | B (Complete endpoint + server-side `ListParts`) | — |
|     └─ Last revision: 2026-12-15 — Replaces the completion order in the Recommendation ("complete, enqueue, then… | | | | | | |
| phase-03-videos/TD-04 | phase | Backend | Upload Limits, Part Plan and Validation | decided | A (Declared size + server-computed part plan + post-completion verification) | — |
|     └─ Last revision: 2026-12-16 — Defines the outcome of the post-completion verification: when `HeadObject` reports a si… | | | | | | |
| phase-03-videos/TD-05 | phase | Backend | Worker Runtime Topology | decided | A (Same NestJS codebase, separate entrypoint and Compose service) | — |
|     └─ Last revision: 2026-12-16 — Worker build: the worker entrypoint is compiled with its own TypeScript config… | | | | | | |
| phase-03-videos/TD-06 | phase | Backend | Metadata Extraction and Thumbnail Generation Method | decided | A (System ffprobe/ffmpeg over a presigned GET URL) | — |
|     └─ Last revision: 2026-12-15 — Fixes the extracted data contract: `duration` as its own column, plus a `metadata` jsonb holding… | | | | | | |
| phase-03-videos/TD-07 | phase | Backend | Unique Video URL Identifier | decided | B (Random 11-char base64url public ID in a separate unique column) | — |
| phase-03-videos/TD-08 | phase | Cross-layer | Streaming and Download Delivery | decided | C (Presigned URLs returned as JSON) | — |
|     └─ Last revision: 2026-12-16 — Response fields follow the project's snake_case convention: the stream and download URL… | | | | | | |
| phase-03-videos/TD-09 | phase | Backend | Media Access Policy in Phase 03 | decided | A (Owner-only) | — |
|     └─ Last revision: 2026-12-16 — Defines the response for a non-owner: every video request (`GET /videos/:publicId`, com… | | | | | | |
| phase-03-videos/TD-10 | phase | Backend | Video Status Model | decided | A (Single status enum) | — |
|     └─ Last revision: 2026-12-16 — The initiate request field is `content_type`, replacing `contentType` in the revision a… | | | | | | |
| phase-03-videos/TD-11 | phase | Backend | Processing Failure Handling, Retries and Idempotency | decided | A (Bounded retries + `UnrecoverableError` + terminal `failed` state) | — |
|     └─ Last revision: 2026-12-16 — The worker does not write the video status itself: the videos module owns the… | | | | | | |
| phase-03-videos/TD-12 | phase | Backend | Storage Layout (Buckets and Object Keys) | decided | A (Single bucket, per-video prefix keyed by internal video ID) | — |
|     └─ Last revision: 2026-12-16 — Bucket provisioning: the API's storage module ensures its configured bucket… | | | | | | |
| phase-03-videos/TD-13 | phase | Backend | Presigned URL Endpoint Addressing (Internal vs Public Host) | decided | A (Two endpoints: internal + public) | — |
| phase-03-videos/TD-14 | phase | Repo-wide | MinIO Container Image Source | decided | A (Chainguard images, pinned by digest) | — |
| phase-03-videos/TD-15 | phase | Backend | Test Strategy for Storage, Queue and Worker | decided | A (Real Compose services, namespace isolation, serialized runs, in-process worker) | — |

_Source files:_

- phase-03-videos — `docs/decisions/technical-decisions-phase-03-videos.md` (scope_type: phase, related_phases: [3])

## Capability Coverage

| Capability (from project-plan.md) | Covered by |
|-----------------------------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-12, phase-03-videos/TD-13, phase-03-videos/TD-14, phase-03-videos/TD-15 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01, phase-03-videos/TD-05, phase-03-videos/TD-11, phase-03-videos/TD-15 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-02, phase-03-videos/TD-03, phase-03-videos/TD-04, phase-03-videos/TD-13, phase-03-videos/TD-15 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-10 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-03, phase-03-videos/TD-05, phase-03-videos/TD-06, phase-03-videos/TD-10, phase-03-videos/TD-11, phase-03-videos/TD-15 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-05, phase-03-videos/TD-06 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-07 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-08, phase-03-videos/TD-09, phase-03-videos/TD-13, phase-03-videos/TD-15 |
| Download do vídeo pelo usuário | phase-03-videos/TD-08, phase-03-videos/TD-09, phase-03-videos/TD-13 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** It is the only option with an official NestJS integration *and* a dedicated, battle-tested backend. Retries, backoff, unrecoverable errors, dedup (`jobId`) and test isolation (`prefix`) are all built in, which TD-11 and TD-15 rely on. The cost is one small Redis container, which also makes the queue observable as a separate component, as the architecture diagram and the challenge expect.
**Libraries:** @nestjs/bullmq, bullmq

**Revisions:**
- 2026-12-15 — Records the libraries this decision introduces: `@nestjs/bullmq` (Nest module, `@Processor`/`WorkerHost`) and `bullmq` (`Queue`, `UnrecoverableError`, `jobId`, `prefix`). Redis is a Compose service, not an npm dependency. Rationale: the Libraries field was empty, so the library cache (`library-refs.md`) would not cover the queue (resolves IC-2).

### phase-03-videos/TD-02

**Recommendation:** It is the only option that meets 10GB on both MinIO and AWS S3 while keeping every byte out of the API process. That is the core non-functional requirement of the phase. tus adds a server in the data path to obtain resumability that per-part retries already give.
**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner

**Revisions:**
- 2026-12-15 — Records the S3 SDK used by this and the related storage TDs (TD-03 `ListParts`, TD-08 presigned GET URLs, TD-13 internal/public endpoints): `@aws-sdk/client-s3` and `@aws-sdk/s3-request-presigner`. Rationale: no TD listed the storage client, so the library cache would not cover it (resolves IC-3).
- 2026-12-15 — Defines the upload initiation order and compensation: insert the `draft` row first (its internal ID keys the storage prefix per TD-12), then call `CreateMultipartUpload`; if the storage call fails, delete the draft row and return the error, so no orphan draft remains. Rationale: the storage key depends on the internal video ID, and holding a DB transaction open across a network call is avoided (resolves AMB-2).

### phase-03-videos/TD-03

**Recommendation:** It keeps the contract minimal and the API authoritative, without coupling correctness to bucket CORS or client bookkeeping. Order the operations so that a failure always leaves a retryable state: complete the object, then enqueue with a deterministic `jobId` (TD-11), then flip the status. Enqueuing is idempotent, so calling "complete" again is safe.
**Libraries:** —

**Revisions:**
- 2026-12-15 — Adds an owner-only cancel endpoint for abandoned or unwanted uploads: valid while the video is `draft`, it calls `AbortMultipartUpload`, deletes any objects under the video's prefix (TD-12) and removes the draft row; `failed` stays reserved for processing failures. Automatic cleanup of uploads that are never completed nor cancelled is out of scope for Phase 03 and recorded as a known gap. Rationale: the abandoned-upload edge case is made explicit and testable end-to-end (resolves AMB-1).
- 2026-12-15 — Replaces the completion order in the Recommendation ("complete, enqueue, then flip"): `ListParts` + validate against the part plan (TD-04) → `CompleteMultipartUpload` → conditional `UPDATE status = 'processing' WHERE status = 'draft'` → enqueue with `jobId` = video ID (TD-11). A repeated "complete" call on a video already in `processing` skips the storage steps and only re-enqueues (deduplicated by `jobId`). The worker writes a terminal state (`ready` | `failed`) only from `processing`, so a terminal state is never overwritten. Rationale: flip before enqueue, so the worker can never finish before the status flip and have its terminal state (TD-11) overwritten by the API (resolves IC-4).

### phase-03-videos/TD-04

**Recommendation:** It is the only option that actually enforces 10GB with multipart. The fixed 64 MiB part size keeps the URL count small (≤160) and far from both S3 bounds (5 MiB minimum part size, 10,000 parts maximum). The limit values belong in config/constants, not scattered across files.
**Libraries:** —

**Revisions:**
- 2026-12-16 — Defines the outcome of the post-completion verification: when `HeadObject` reports a size different from the declared size, the API deletes the object and removes the draft row (same cleanup as the cancel flow in TD-03) and responds `409 UPLOAD_INCOMPLETE`; there is no `draft → failed` transition. Request field names follow the TD-10 revisions (`filename`, `size`, `content_type`), replacing `fileName` / `sizeBytes` / `contentType` in Option A above. Rationale: the multipart upload no longer exists after completion, so the client cannot resend parts and must start over; `failed` stays reserved for processing failures, keeping the TD-10 / TD-11 lifecycle intact.

### phase-03-videos/TD-05

**Recommendation:** It matches the architecture (separate container) while keeping a single codebase, test suite and Definition of Done pass. The src-vs-dist concern is a known project gotcha (`nest-cli.json` assets), handled by building and running the worker from the compiled output.
**Libraries:** —

**Revisions:**
- 2026-12-16 — Worker build: the worker entrypoint is compiled with its own TypeScript config into a separate output directory (`dist-worker`), and the `video-worker` Compose service runs from that compiled output. Rationale: the API build uses `deleteOutDir` and the project directory is a volume shared with the `nestjs-api` container, so sharing `dist` would let an API build or `start:dev` delete files from under a running worker; a separate output also keeps "run from the build" (the src-vs-dist concern in the Recommendation) verifiable on its own.

### phase-03-videos/TD-06

**Recommendation:** Reading through a presigned URL avoids copying 10GB per job, which is the dominant cost at this file size. OS-packaged FFmpeg keeps the binary out of the API's dependency tree. Thumbnail frame policy: take the frame at 10% of the duration (clamped to the first second for very short clips), avoiding black intro frames, encoded as JPEG.
**Libraries:** —

**Revisions:**
- 2026-12-15 — Fixes the extracted data contract: `duration` as its own column, plus a `metadata` jsonb holding a curated ffprobe subset (`width`, `height`, video codec, container format, bitrate); the raw ffprobe output is not stored. Rationale: the capability's "metadados" was unspecified and the Data Model needs a concrete contract (resolves AMB-4).

### phase-03-videos/TD-07

**Recommendation:** It gives short, stable, collision-safe URLs that survive Phase 04 title edits. It mirrors the retry-on-unique-violation approach the project already uses for channel nicknames.
**Libraries:** —

### phase-03-videos/TD-08

**Recommendation:** It keeps the API out of the data path, as the architecture diagram expects, gets Range/206 from storage for free, and works with the project's Bearer-token auth, where a redirect into `<video src>` cannot. Use a TTL of a few hours for stream URLs and minutes for download URLs, kept in config.
**Libraries:** —

**Revisions:**
- 2026-12-16 — Response fields follow the project's snake_case convention: the stream and download URL endpoints return `{ url, expires_at }`, replacing `expiresAt` in Option C above. Rationale: the existing API uses snake_case in requests and responses (`new_password`, `refresh_token`, `access_token`), and one convention across the API is the standard practice.

### phase-03-videos/TD-09

**Recommendation:** It delivers the phase's streaming and download deliverables without implementing Phase 04 or 05 scope. Later phases only add rules.
**Libraries:** —

**Revisions:**
- 2026-12-15 — Defines media access before the video is ready: when the owner requests stream or download URLs and `status` is not `ready` (`draft`, `processing` or `failed`), the service throws a domain exception that the inherited error filter (phase-02-auth/TD-07) maps to `409 Conflict` with a `VIDEO_NOT_READY`-style code. Rationale: the not-ready case was undefined; a domain error reuses the existing error envelope (resolves AMB-3).
- 2026-12-16 — Defines the response for a non-owner: every video request (`GET /videos/:publicId`, complete, cancel, stream and download URLs) from an authenticated user who does not own the video returns `404 VIDEO_NOT_FOUND`, the same as a nonexistent video. Rationale: in Phase 03 every video is owner-only, so to anyone else it does not exist; masking it as 404 avoids `publicId` enumeration and stays valid for drafts once Phase 04 publishes videos.

### phase-03-videos/TD-10

**Recommendation:** Phase 04's publication flow is already planned, and separating the dimensions now avoids a restructuring migration then. The lifecycle the challenge asks for is fully represented: `status=draft` from pre-registration, and `processing_status` moving through processing to ready/failed. If staying literally close to the challenge's example matters more than Phase 04 evolution, Option A is acceptable with that cost made explicit.
**Libraries:** —

**Revisions:**
- 2026-12-15 — Clarifies the Option A model implementation must follow: a single `status` column `draft` → `processing` → `ready` | `failed` (no `processing_status` column), plus a nullable failure-reason column. The Recommendation prose above describes Option B and does not apply. Rationale: the decision deliberately follows the challenge's literal single-field lifecycle; the Phase 04 restructuring cost is accepted (resolves IC-1).
- 2026-12-15 — Defines the draft row created at upload initiation. Owner: `videos.channel_id` → `channels` (users ↔ channels is 1:1); "owner" in TD-09 (owner-only media access) and TD-03 (owner-only cancel) means `channel.user_id` equals the authenticated user. Initial fields: the initiate request carries `filename`, `size` (TD-04) and `contentType`; the draft stores `title` = filename without its extension, `description` = null, `original_filename`, `size_bytes` and `mime_type`, with `status = 'draft'`. Phase 04 edits the title. Rationale: FK to the channel, with title taken from the filename, keeps the Phase 03 contract minimal and matches the channel-centric Phase 04 (channel dashboard, public page) (resolves AMB-5).
- 2026-12-16 — The initiate request field is `content_type`, replacing `contentType` in the revision above (`filename` and `size` are unchanged). Rationale: the existing API uses snake_case in requests and responses (`new_password`, `refresh_token`, `access_token`), and one convention across the API is the standard practice.

### phase-03-videos/TD-11

**Recommendation:** It handles both failure classes correctly with BullMQ primitives (`attempts`, `backoff`, `UnrecoverableError`, `jobId`), guarantees a terminal state in the database, and makes redelivery safe without extra infrastructure.
**Libraries:** —

**Revisions:**
- 2026-12-16 — The worker does not write the video status itself: the videos module owns the terminal transitions and exposes them as operations — `processing → ready` (with duration, metadata and thumbnail key) and `processing → failed` (with the failure reason) — each a conditional write applied only while the status is `processing`; the worker processor calls them. Rationale: status rules live in a single module (single responsibility, as the project's CLAUDE.md requires), and the `WHERE status = 'processing'` guard from the TD-03 revision is enforced in one place instead of being duplicated in the worker.

### phase-03-videos/TD-12

**Recommendation:** It is the simplest layout that supports idempotent processing and prefix cleanup. Keying by the internal video ID, not the public ID from TD-07, keeps storage independent from the URL scheme. Prefix-level policy covers the Phase 07 public-thumbnail case if it arises.
**Libraries:** —

**Revisions:**
- 2026-12-16 — Bucket provisioning: the API's storage module ensures its configured bucket exists when it initializes (checks for it and creates it only if missing), so the media bucket and the dedicated test bucket (TD-15) are both provisioned by the application; there is no separate `minio-init` service in Compose. Rationale: `docker compose up -d` brings up a working stack with no extra container or startup ordering, the test bucket needs no separate setup script, and the check is idempotent, so it is harmless where the bucket is provisioned externally (e.g. S3 in production).

### phase-03-videos/TD-13

**Recommendation:** It is the only option that honors the project's "service name, never localhost" rule for container-to-container traffic while handing clients URLs they can actually reach. It maps one-to-one to production S3.
**Libraries:** —

### phase-03-videos/TD-14

**Recommendation:** It is the maintained, pullable option with the least build cost. MinIO is dev-only here (production targets S3), so the provider change does not affect the production design.
**Libraries:** —

### phase-03-videos/TD-15

**Recommendation:** It follows the existing shared-infrastructure test pattern and the testing guide's stance on real dependencies. The queue `prefix` plus test bucket remove the Compose-worker interference without new tooling.
**Libraries:** —

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** Option A (@nestjs/config) — Official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory pattern solves the TypeORM CLI sharing problem: the factory function can be imported as a plain function by `data-source.ts` while also serving as a DI injection token inside NestJS. Building a custom module recreates solved functionality; third-party packages carry maintenance risk.

**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Option A (Joi) — First-class integration with `@nestjs/config` via `validationSchema`, requiring zero custom wiring. Handles string-to-number coercion natively. Using a different tool for env validation vs. request validation is reasonable — env config is validated once at startup, DTOs are validated per-request. Zod is elegant but adds a third validation paradigm to the project.

**Libraries:** `joi@^17.x`

### phase-01-configuracao-base/TD-03

**Recommendation:** Option B (Namespaced/grouped with registerAs) — The project roadmap explicitly calls for auth, email, and storage in upcoming phases. Namespaced configs provide clear file boundaries per domain, typed injection via `ConfigType<typeof databaseConfig>`, and natural scalability. The `registerAs()` factory is dual-purpose: DI token inside NestJS and plain importable function for `data-source.ts`. Initial files for Phase 01: `src/config/database.config.ts`, `src/config/app.config.ts`.

**Libraries:** —

### phase-01-configuracao-base/TD-04

**Recommendation:** Option A (Shared registerAs factory) — Natural outcome of choosing `@nestjs/config` with `registerAs`. The factory is already callable by design. `data-source.ts` imports it, calls `dotenv.config()`, then calls the factory. Zero duplication, minimal code, no extra abstraction.

**Libraries:** `dotenv` (transitive via `@nestjs/config`)

### phase-02-auth/TD-01

**Recommendation:** Argon2id — For a greenfield project in 2026, Argon2id is the OWASP-recommended choice. The native build dependency is a one-time Docker setup cost. The project has no legacy constraints favoring bcrypt. OWASP minimum: 19MiB memory, 2 iterations.

**Libraries:** `argon2@^0.41.x`

### phase-02-auth/TD-02

**Recommendation:** Option A (@nestjs/passport) — The project plan includes only email/password auth for now, but the plugin architecture costs little and future phases may add social login. Aligns with official NestJS docs, making onboarding and maintenance easier.

**Note:** Decision deliberately diverged from the Recommendation during implementation — custom guards were preferred over `@nestjs/passport` to keep the dependency surface smaller; social login is not on the near-term roadmap, so the plugin-architecture benefit did not justify the extra abstraction layer.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-03

**Recommendation:** Option A (Refresh Token Rotation) — Provides the strongest security model with automatic theft detection. The DB write overhead is acceptable for a video platform (auth refresh is infrequent vs. video operations). PostgreSQL is already in the stack, so no new infrastructure needed. Race conditions can be mitigated with a short grace period for the old token.

**Libraries:** —

### phase-02-auth/TD-04

**Recommendation:** Option B (Random Opaque Tokens in DB) — Revocability is important: when a user requests a new password reset, previous tokens should be invalidated. The DB table is trivial to implement, and the tokens table can also serve future needs (e.g., API keys). Keeps email tokens decoupled from the JWT auth system.

**Libraries:** —

### phase-02-auth/TD-05

**Recommendation:** Option A (@nestjs-modules/mailer) — Best NestJS integration with minimal boilerplate. Supports SMTP (matching the architecture diagram), works with MailHog/Mailpit for local development without external dependencies, and scales to any SMTP provider in production. Template engine support (Handlebars) simplifies email formatting. No vendor lock-in.

**Libraries:** `@nestjs-modules/mailer@^2.x`, `handlebars@^4.x`

### phase-02-auth/TD-06

**Recommendation:** Option A (class-validator + class-transformer) — This is a backend-only project (no shared schemas with frontend), so Zod's single-source-of-truth advantage is less impactful. class-validator is the documented NestJS approach, and the project already uses decorators extensively (TypeORM entities, NestJS DI). Fewer integration surprises with NestJS 11.

**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Option A (Custom Domain Exception Filter) — Provides machine-readable error codes that the Next.js frontend can switch on, without the overhead of RFC 9457's URI-based type system. The project is single-consumer (first-party frontend), so a simple `{ statusCode, error, message }` format with domain codes balances clarity and simplicity. The custom filter cost is low — two small files.

**Libraries:** —

### phase-02-auth/TD-08

**Recommendation:** Option A (@nestjs/throttler) — Native NestJS integration is decisive: the guard system allows scoping rate limiting to `AuthModule` only via module-level `APP_GUARD`, with `@SkipThrottle()` for exemptions. The project is single-instance with no distributed requirements, so in-memory storage is sufficient. Using express-rate-limit would bypass NestJS's DI and guard lifecycle for no clear benefit.

**Libraries:** `@nestjs/throttler@^6.x`

### phase-02-auth/TD-09

**Recommendation:** Option B (Opaque) — Since DB lookup is mandatory (TD-03), JWT signature adds no security value. Opaque tokens are shorter, leak no data, and are simpler to generate.

**Note:** Decision deliberately diverged from the Recommendation — JWT was kept to reuse the access-token signing/verification infrastructure (`@nestjs/jwt`), trading token size and base64-readability for a single token format across the codebase.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-10

**Recommendation:** Option A — The platform is a video sharing service with URL-based channel handles. A strict `[a-z0-9_]` allowlist is the simplest and most portable choice: no extra dependencies, no edge cases around hyphen positioning, and the `user_<random>` fallback provides a valid handle even for extreme email prefixes. Hyphens can always be added in a future iteration if user feedback justifies it.

**Libraries:** —

### phase-02-auth-frontend/TD-01

**Recommendation:** Three reasons. (1) **Architectural fit.** The strict-BFF model in `next-frontend-config-base/TD-03` already nominates the Route Handler as the only NestJS caller; cookie-based sessions are the natural match, and Auth.js's framework adds layers between the BFF and the cookie that buy nothing because the backend is the auth authority — Auth.js's value (DB adapters, OAuth providers, magic-link, `getServerSession` helpers) is mostly unused in this configuration. (2) **Smaller blast radius.** A ~50-LOC session helper is grep-friendly, debuggable, and test-friendly via the existing MSW+BFF integration test pattern; a misconfigured Auth.js callback is a longer fault-isolation loop. (3) **Compatibility with Next.js 16 / React 19.** Built-in `next/headers` `cookies()` is the canonical primitive both runtimes already use; Auth.js v5 versions track Next.js majors with a lag, adding compatibility risk that Option A does not have. Option C is rejected as unsafe (`localStorage` for refresh tokens) and architecturally regressive (loses RSC personalization).
**Libraries:** —

### phase-02-auth-frontend/TD-02

**Recommendation:** Three reasons. (1) **Defense in depth on the cookie content** — `httpOnly` blocks JS, encryption blocks accidental log/proxy inspection; the marginal cost is one ~3KB dep. (2) **Single cookie to manage** simplifies logout (one `session.destroy()` call) and avoids the orphan-cookie failure mode of Option A. (3) **Room to carry minimal user metadata** (`userId`, `email`, `channelSlug`) lets `app/layout.tsx` RSC render the authenticated chrome (avatar, channel name) without a per-render `/auth/me` round-trip — Phase 04+ gains compound here. Option A is a viable downgrade if the team rejects `iron-session` for any reason; the migration A→B (or B→A) is a one-Route-Handler refactor with no test changes downstream because the BFF interface is unchanged. Option C is rejected: it solves a problem (server-side revocation) the project does not have at the cost of infrastructure the project does not own.
**Libraries:** iron-session

### phase-02-auth-frontend/TD-03

**Recommendation:** The single-flight detail is non-trivial and goes in the helper from day one — tested by MSW with a "two concurrent intercepted upstream calls; one refresh expected" assertion. Option B's client-driven pattern is rejected because it doesn't replace Option A (RSC still needs server-side refresh) — adopting B means doing both. Option C's pre-emptive timer is rejected because the failure modes (multiple tabs, sleep/wake) outweigh the latency saving and force a `"use client"` shell near the root.
**Libraries:** —

### phase-02-auth-frontend/TD-04

**Recommendation:** Three reasons. (1) **Decoupled from TD-05** — works with Route Handlers OR Server Actions; the form code does not change if TD-05 is revisited later. (2) **Aligned with shadcn's canonical form primitive** — the project already commits to `radix-nova` shadcn (`components.json`); `npx shadcn@latest add form` produces react-hook-form wrappers; choosing react-hook-form means using the supported primitive instead of hand-rolling around it. (3) **Zod-first developer ergonomics match the rest of the FE foundation** — `next-frontend-config-base/TD-01` chose Zod 4 for env; the same schemas-as-source-of-truth pattern carries to forms with zero new validator paradigm. Option B is rejected for impedance with shadcn's primitive and for over-investing in progressive-enhancement that the strict-BFF model does not require. Option C is rejected for the per-field boilerplate and the loss of client-side feedback on a project that values quick, type-safe form iteration.
**Libraries:** react-hook-form, @hookform/resolvers

### phase-02-auth-frontend/TD-05

**Recommendation:** Three reasons. (1) **Strict-BFF alignment.** `next-frontend-config-base/TD-03` named Route Handlers as the BFF surface; Option A keeps every mutation visible under `app/api/**`. (2) **Test scaffold already exists** — `next-frontend/CLAUDE.md` § Testing and `next-frontend-msw-foundation` were authored for Route-Handlers-as-functions; Option A reuses them with zero invention. (3) **Single mutation surface** — Phase 02 sets the precedent for Phases 03–07; uniformity beats per-mutation idiom-picking when the cost of inconsistency compounds (Option C). Option B has real ergonomic appeal for the simplest forms but fragments the BFF surface and forces test-pattern reinvention; if the team later wants progressive enhancement for specific forms, the migration A→B is per-form and doesn't require touching unrelated routes — A is the safer default and the cheaper baseline.
**Libraries:** —

### phase-02-auth-frontend/TD-06

**Recommendation:** Two reinforcing reasons. (1) **No first-render flicker, no round-trip** — the session is delivered in the same response as the page HTML; the Client Provider hydrates with the correct initial state; users never see "Login" briefly turn into their avatar. (2) **No new BFF endpoint** — the cookie is the source of truth, RSC reads it, the Provider broadcasts it; the BFF surface stays minimal. The `router.refresh()` requirement after mid-session mutations is a small price (one line in the relevant mutation handler) for the structural benefits. Option B is rejected for the double-read-and-flicker; Option C is dominated by Option B and rejected.
**Libraries:** —

### phase-02-auth-frontend/TD-07

**Recommendation:** Three reasons. (1) **First-paint-correct** — the user sees the right outcome on the first paint, no skeleton, no flicker. (2) **Single integration pattern across both flows** — confirmation is RSC-only; reset is RSC + Client form (TD-04, TD-05 patterns reused) — both share the "RSC owns the token, Client Component owns the input" split. (3) **Email-prefetch behavior** is solved at the backend's idempotent-confirmation level (a small note for `/plan-build` to confirm; not a separate TD). Option B's Route-Handler-as-link-target adds redirects for no clean gain. Option C is dominated.
**Libraries:** —

### openapi-docs-nestjs/TD-01

**Recommendation:** é a única opção que preserva as decisões anteriores (`class-validator` em TD-06 de phase-02-auth) sem re-platform; o CLI plugin com `classValidatorShim: true` aproveita os decoradores `class-validator` existentes para inferir schemas, mantendo o boilerplate baixo. Nestia tem mérito técnico real mas o custo de migração do stack de validação inviabiliza-a sem uma decisão upstream de supersede de TD-06. Manual authoring é descartado.
**Libraries:** @nestjs/swagger
**Revisions:**

- 2026-05-12 — Esclarece que o CLI plugin (`classValidatorShim: true`) cobre apenas inferência de schemas de DTOs a partir de `class-validator`; documentação de operações, respostas tipadas por status code, contratos de erro (alinhados ao envelope de phase-02-auth/TD-07) e exemplos exigem decoradores explícitos (`@ApiOperation`, `@ApiResponse`, `@ApiBody`, `@ApiParam`, `@ApiQuery`, `@ApiExtraModels`). _Rationale:_ openapi.json gerado pelo bootstrap atual está genérico — sem detalhes de parâmetros, schemas de retorno por status, nem contratos de erro — porque a base instalada se apoiou só na introspecção automática. Esta revisão fixa que enriquecimento via decoradores explícitos faz parte da Option A escolhida, não é trabalho fora do escopo do TD.

### openapi-docs-nestjs/TD-02

**Recommendation:** o custo marginal sobre Option A é apenas um npm script (~15 linhas) e o benefício é uma fundação correta para futura integração FE (codegen offline) sem perder a UI interativa que dev/QA usam. Option B sozinho pune a experiência de desenvolvimento em dev/local; Option A sozinho compromete o pipeline de codegen futuro. Combinar é dominante.
**Libraries:** —

### openapi-docs-nestjs/TD-03

**Recommendation:** alinha com a postura defensiva já estabelecida em phase 02 e não compromete consumidores legítimos (o `openapi.json` commitado em TD-02 cumpre o papel de "spec consultável fora da UI"). Re-abrir como Option A ou C é trivial no futuro se um caso de uso de API pública aparecer.
**Libraries:** —

## Inherited Conventions

- Backend config uses `@nestjs/config` with namespaced `registerAs(name, () => ({...}))` factories — one file per domain in `src/config/`. _(from phase 01)_
- Env variables are validated by a Joi schema in `src/config/env.validation.ts`, passed to `ConfigModule.forRoot({ validationSchema,... _(from phase 01)_
- Config is injected into modules via `ConfigType<typeof xxxConfig>` and `@Inject(xxxConfig.KEY)`; the same factory is importable as a plain function... _(from phase 01)_
- `data-source.ts` loads `.env` via `import 'dotenv/config'` at the top, then imports `databaseConfig` and calls it as a plain function. _(from phase 01)_
- Database connection parameters (host, port, etc.) are sourced from a single `databaseConfig` factory — never duplicated between `AppModule` and... _(from phase 01)_
- `TypeOrmModule.forRootAsync` is used (not `forRoot`), with `imports: [ConfigModule]`, `inject: [databaseConfig.KEY]`, `useFactory` returning... _(from phase 01)_

## Inherited Deferred Capabilities

| Capability | Status | Origin phase | Rationale |
|-----------|--------|--------------|-----------|
| Telas de frontend | deferred | phase-01-configuracao-base | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| Telas de cadastro, login, confirmação de conta e recuperação de senha | deferred | phase-02-auth | `next-frontend/` is not initialized in this phase; UI surfaces start in a later phase. |
| "Confirmação de conta via e-mail com link de ativação" | deferred | phase-02-auth-frontend | deferred_to_next_phase — UI landing screen de-scoped 2026-05-14; FE confirmation flow (TD-07) picked up by a future phase. BE side unchanged in `phase-02-auth`. |
| "Logout" | deferred | phase-02-auth-frontend | deferred_to_next_phase — logout button lives inside authenticated chrome (typically Phase 04). Phase 02 still implements POST `/api/auth/logout` (BFF route handler + `session.destroy()`) so the contract is ready when the chrome lands. |
| "Recuperação de senha (destination screen / set-new-password)" | deferred | phase-02-auth-frontend | deferred_to_next_phase — `/forgot-password` ships this phase sending the e-mail; the reset-password destination screen is absent from Figma → link destination remains a 404 until a later phase delivers the screen via `/screen-inventory` extension run. Documented as a known gap. |
| "Telas de cadastro, login, confirmação de conta e recuperação de senha" | deferred | phase-02-auth-frontend | a tela de confirmação da conta não será implementada nesta fase corrente, será adiada — the umbrella bullet's full coverage requires the confirmação and reset-password destination screens; both are deferred per Non-UI rows above. The 3 ship-this-phase telas (signup, login, forgot-password) are inventoried and covered by their own verbs; the umbrella bullet itself is deferred to the phase that lands the missing screens. |

## Non-UI / Deferred Capabilities

_None._

## Testing Requirements

### nestjs-project

| Artifact type | Required layers |
|---------------|-----------------|
| Entity (`*.entity.ts`) | Integration: constraints, defaults, `select: false` |
| Service with branching + DB | Unit: branch logic (mock repo) + Integration: DB contract |
| Service with DB only (no branching) | Integration: DB contract |
| Service with configured lib (JWT, cache) | Unit: real lib with test config |
| Service with side-effect dep (email, storage) | Integration: real capture service (Mailpit) or local adapter |
| Module with configured imports | Unit: compilation test |
| Controller | E2E only — do NOT write unit tests |
| DTO | E2E: one validation wiring test per endpoint |
| Guard (delegates to service for business logic) | E2E + Unit if complex internal logic |
| Guard (simple, delegates to Passport) | E2E only |
| Strategy (Passport) | E2E via guard |
| Pipe (custom transformation/validation) | Unit |
| Interceptor (response transform, logging) | Unit and/or E2E |
| Exception Filter | Unit + E2E |
| Middleware | E2E |
