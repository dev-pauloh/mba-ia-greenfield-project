---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 7
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-15T16:59:24.401439919-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-15T16:48:34.432139162-03:00"
issues:
  - id: IC-1
    status: open
    summary: "TD-10 decided A (single enum) but Recommendation prose describes Option B"
  - id: IC-2
    status: open
    summary: "TD-01 decision names @nestjs/bullmq/BullMQ but Libraries field is empty"
  - id: IC-3
    status: open
    summary: "S3 multipart/presigned TDs imply AWS S3 SDK but no TD lists it in Libraries"
  - id: AMB-1
    status: open
    summary: "Abandoned uploads: no rule for orphan draft + incomplete multipart upload"
  - id: AMB-2
    status: open
    summary: "Upload initiation atomicity: draft row vs CreateMultipartUpload failure"
  - id: AMB-3
    status: open
    summary: "Stream/download behavior when video is not ready (processing/failed)"
  - id: AMB-4
    status: open
    summary: "'Metadados' unspecified: which ffprobe fields are persisted"
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

- **IC-1** — The `## Decisions Index` row for `phase-03-videos/TD-10` says `A (Single status enum)`, but its `**Recommendation:**` in `## Decisions Detail` argues for Option B: "separating the dimensions now avoids a restructuring migration… `status=draft` from pre-registration, and `processing_status` moving through processing to ready/failed". `/plan-build` drafts Technical Specifications from the Recommendation prose, so it would model two columns (`status` + `processing_status`) and contradict the decided letter. The deliberate-divergence rationale lives only in the decisions doc and does not reach `context.md`. Explicit choice: (a) **append a revision** to TD-10, keeping letter A, that states the Option A model: one `status` enum `draft → processing → ready | failed` plus a nullable failure-reason column, with the Phase 04 restructuring cost accepted. The revision then flows into `## Decisions Detail`. (b) Supersede TD-10 to Option B if the two-column model is now preferred.
- **IC-2** — The `## Decisions Index` row for `phase-03-videos/TD-01` decides `A (BullMQ on Redis via `@nestjs/bullmq`)`, and its Recommendation relies on BullMQ primitives (`jobId`, `prefix`, retries, `UnrecoverableError`). Yet `**Libraries:** —`. With no Libraries entry, `/plan-resolve` will not fetch docs via Context7, `library-refs.md` will not be generated, and `/plan-build` Gate 7 will treat the phase as library-free. Explicit choice: (a) append a revision to TD-01 setting `**Libraries:** @nestjs/bullmq, bullmq` (Redis is a Compose service, not an npm lib); (b) confirm the libraries are intentionally excluded from the library cache. That leaves the BullMQ API references to implementation time.
- **IC-3** — Several decided TDs rely on the S3 API through an SDK, but every one has `**Libraries:** —`:
  - `phase-03-videos/TD-02`: "S3 multipart upload with presigned part URLs";
  - `phase-03-videos/TD-03`: "server-side `ListParts`";
  - `phase-03-videos/TD-08`: "Presigned URLs returned as JSON";
  - `phase-03-videos/TD-13`: "Two endpoints: internal + public" for presigning.

  The same gap as IC-2 applies: `library-refs.md` would not cover the storage client. Explicit choice: (a) append a revision to the owning TD(s) (suggested: TD-02 and/or TD-13) setting `**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner`; (b) name a different S3-compatible client if that was intended; (c) confirm the exclusion.

### Ambiguities

- **AMB-1** — Two capabilities, "Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance" and "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload", imply an **abandoned upload** edge case: the client starts an upload and never calls complete. No TD in `## Decisions Detail` defines what happens to the orphan `draft` row and to the incomplete multipart upload, whose parts keep consuming storage. TD-12 only notes that the prefix layout "supports … prefix cleanup". Explicit choice: (a) out of scope for Phase 03, documented as a known gap; (b) a bucket lifecycle rule (`AbortIncompleteMultipartUpload` after N days) plus orphan drafts left in place; (c) an explicit abort/cancel endpoint that aborts the multipart upload and removes or marks the draft; (d) a scheduled cleanup job.
- **AMB-2** — "Pré-cadastro automático do vídeo como rascunho ao iniciar o upload" requires two side effects at initiation: inserting the `draft` row and calling `CreateMultipartUpload` on storage. TD-03 defines a failure-safe ordering for **completion** only. Nothing defines the order and compensation for **initiation**. If storage fails after the insert, an orphan draft remains. If the insert fails after the multipart upload opens, an orphan upload remains. Explicit choice: (a) insert the draft first, then open the multipart upload, and delete or mark the draft as failed if storage fails; (b) open the multipart upload first, then insert, and abort the multipart upload if the insert fails; (c) wrap both in a DB transaction and commit only after the storage call succeeds.
- **AMB-3** — "Reprodução via streaming (sem necessidade de download completo)" and "Download do vídeo pelo usuário" are covered by TD-08 (presigned URLs as JSON) and TD-09 (owner-only). Neither defines the response when the video is not `ready` (still `draft`/`processing`, or `failed`), when no object exists yet. Explicit choice: (a) reject with a domain error (e.g., `409 Conflict` with a `VIDEO_NOT_READY`-style code from the inherited error envelope, phase-02-auth/TD-07); (b) return `404`; (c) return the URL anyway and let storage answer.
- **AMB-4** — "Processamento automático do vídeo após upload (extração de duração e metadados)" does not say which **metadados** are extracted and persisted besides duration. TD-06 fixes the method (ffprobe over a presigned GET) but not the data contract. `/plan-build` needs this for the Data Model. Explicit choice: (a) a fixed column set (e.g., `duration`, `width`, `height`, video codec, container format, bitrate, `size_bytes`); (b) `duration` as a column plus a `jsonb` with a curated subset of ffprobe output; (c) `duration` plus the raw ffprobe `format`/`streams` JSON in `jsonb`.

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._

## Resolved Issues

_No issues resolved yet._
