---
kind: phase
name: phase-03-videos
status: clean
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-15T17:56:18.803751297-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-15T17:55:06.613155744-03:00"
issues:
  - id: IC-1
    status: resolved
    summary: "TD-10 decided A (single enum) but Recommendation prose describes Option B"
    resolved_by: phase-03-videos/TD-10
  - id: IC-2
    status: resolved
    summary: "TD-01 decision names @nestjs/bullmq/BullMQ but Libraries field is empty"
    resolved_by: phase-03-videos/TD-01
  - id: IC-3
    status: resolved
    summary: "S3 multipart/presigned TDs imply AWS S3 SDK but no TD lists it in Libraries"
    resolved_by: phase-03-videos/TD-02
  - id: IC-4
    status: resolved
    summary: "TD-03 enqueue-then-flip order can overwrite the worker's terminal status"
    resolved_by: phase-03-videos/TD-03
  - id: AMB-1
    status: resolved
    summary: "Abandoned uploads: no rule for orphan draft + incomplete multipart upload"
    resolved_by: phase-03-videos/TD-03
  - id: AMB-2
    status: resolved
    summary: "Upload initiation atomicity: draft row vs CreateMultipartUpload failure"
    resolved_by: phase-03-videos/TD-02
  - id: AMB-3
    status: resolved
    summary: "Stream/download behavior when video is not ready (processing/failed)"
    resolved_by: phase-03-videos/TD-09
  - id: AMB-4
    status: resolved
    summary: "'Metadados' unspecified: which ffprobe fields are persisted"
    resolved_by: phase-03-videos/TD-06
  - id: AMB-5
    status: resolved
    summary: "Draft pre-registration: video owner (user vs channel) and initial fields"
    resolved_by: phase-03-videos/TD-10
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

_None._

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

- **IC-1** _(resolved_by phase-03-videos/TD-10)_ — TD-10 decided A (single enum) but Recommendation prose describes Option B. Revision appended: single `status` enum (`draft → processing → ready | failed`) + nullable failure-reason column; Option B prose does not apply.
- **IC-2** _(resolved_by phase-03-videos/TD-01)_ — TD-01 decision names @nestjs/bullmq/BullMQ but Libraries field is empty. Revision appended + `**Libraries:** @nestjs/bullmq, bullmq`; cached in library-refs.md.
- **IC-3** _(resolved_by phase-03-videos/TD-02)_ — S3 multipart/presigned TDs imply AWS S3 SDK but no TD lists it in Libraries. Revision appended to TD-02 + `**Libraries:** @aws-sdk/client-s3, @aws-sdk/s3-request-presigner`; cached in library-refs.md.
- **AMB-1** _(resolved_by phase-03-videos/TD-03)_ — Abandoned uploads: no rule for orphan draft + incomplete multipart upload. Revision appended: owner-only cancel endpoint (AbortMultipartUpload + delete prefix objects + remove draft row); automatic cleanup of never-completed uploads recorded as a known gap.
- **AMB-2** _(resolved_by phase-03-videos/TD-02)_ — Upload initiation atomicity: draft row vs CreateMultipartUpload failure. Revision appended: insert draft first, then CreateMultipartUpload; on storage failure delete the draft and return the error.
- **AMB-3** _(resolved_by phase-03-videos/TD-09)_ — Stream/download behavior when video is not ready (processing/failed). Revision appended: stream/download when `status != ready` → domain exception mapped to 409 (`VIDEO_NOT_READY`-style) by the inherited error filter.
- **AMB-4** _(resolved_by phase-03-videos/TD-06)_ — 'Metadados' unspecified: which ffprobe fields are persisted. Revision appended: `duration` column + `metadata` jsonb with curated ffprobe subset (width, height, video codec, container format, bitrate).
- **IC-4** _(resolved_by phase-03-videos/TD-03)_ — TD-03 enqueue-then-flip order can overwrite the worker's terminal status. Revision appended: `ListParts` → `CompleteMultipartUpload` → conditional `draft → processing` → enqueue (`jobId` = video ID); a repeated complete in `processing` only re-enqueues; the worker writes `ready`/`failed` only from `processing`.
- **AMB-5** _(resolved_by phase-03-videos/TD-10)_ — Draft pre-registration: video owner (user vs channel) and initial fields. Revision appended: `videos.channel_id` FK (owner = `channel.user_id`); initiate takes `filename`, `size`, `contentType`; draft stores `title` = filename without extension, `description` null, `original_filename`, `size_bytes`, `mime_type`.
