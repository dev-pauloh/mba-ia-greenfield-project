---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-15T17:56:18.803751297-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-15T17:56:18.791326269-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-15T17:55:06.613155744-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-14T16:14:13.723360932-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Deliver Upload e Processamento de Vídeos: an object storage service for videos and thumbnails and a background processing service (queue + worker), so that a video of up to 10GB is uploaded without impacting performance, is pre-registered as a draft when the upload starts, is processed automatically after upload (duration and metadata extraction, thumbnail generated from a frame), gets a unique URL with no conflict between videos, and can be played via streaming (without a full download) and downloaded by the user.

---

## Step Implementations

<!-- SIs will be written in Phase B -->

---

## Technical Specifications

### Data Model

#### Video (table `videos`)

| Field | Type | Constraints |
|-------|------|-------------|
| id | uuid | PK, generated — internal ID; keys the storage prefix *(per phase-03-videos/TD-12)* and is the queue `jobId` *(per phase-03-videos/TD-03, TD-11)*; never exposed in URLs |
| public_id | varchar(11) | unique, not null — random 11-char base64url identifier used in every video URL; generated on insert, retried on unique violation *(per phase-03-videos/TD-07)* |
| channel_id | uuid | FK → `channels.id`, not null, `ON DELETE RESTRICT` (no phase deletes channels yet) — owning channel; "owner" = `channel.user_id` equals the authenticated user *(per phase-03-videos/TD-10 revision)* |
| title | varchar(255) | not null — initialized as `filename` without its extension, or the whole `filename` when stripping the extension leaves it empty (e.g. `.mp4`); edited in Phase 04 *(per phase-03-videos/TD-10 revision)* |
| description | text | nullable — `null` at pre-registration *(per phase-03-videos/TD-10 revision)* |
| status | enum `videos_status_enum` (`draft`, `processing`, `ready`, `failed`) | not null, default `draft` — single lifecycle column `draft` → `processing` → `ready` \| `failed` *(per phase-03-videos/TD-10)* |
| failure_reason | text | nullable — set only when `status = 'failed'` *(per phase-03-videos/TD-10 revision, TD-11)* |
| original_filename | varchar(255) | not null — `filename` from the initiate request *(per phase-03-videos/TD-10 revision)* |
| size_bytes | bigint | not null — declared `size`, 1 … 10 GiB (10737418240); the entity maps it with a column transformer to `number` (the `pg` driver returns `bigint` as string; 10 GiB is far below `Number.MAX_SAFE_INTEGER`) *(per phase-03-videos/TD-04, TD-10 revision)* |
| mime_type | varchar(255) | not null — `content_type` from the initiate request *(per phase-03-videos/TD-10 revisions)* |
| upload_id | varchar(1024) | nullable — S3 multipart `UploadId` returned by `CreateMultipartUpload`; required by `ListParts` / `CompleteMultipartUpload` / `AbortMultipartUpload` *(per phase-03-videos/TD-02, TD-03)* |
| storage_key | varchar(1024) | not null — object key of the original file: `videos/{id}/original` *(per phase-03-videos/TD-12)* |
| thumbnail_key | varchar(1024) | nullable — object key of the JPEG thumbnail: `videos/{id}/thumbnail.jpg`; set when processing succeeds *(per phase-03-videos/TD-06, TD-12)* |
| duration | double precision | nullable — duration in seconds from ffprobe; set when processing succeeds *(per phase-03-videos/TD-06 revision)* |
| metadata | jsonb | nullable — curated ffprobe subset `{ "width", "height", "video_codec", "container_format", "bitrate" }`; raw ffprobe output is not stored *(per phase-03-videos/TD-06 revision)* |
| created_at | timestamptz | default now() |
| updated_at | timestamptz | default now(), updated on write |

**Relations:** `Channel` has many `Video` (one-to-many); `Video` belongs to one `Channel` (many-to-one via `channel_id`).
**Indexes:** unique on `public_id`; index on `channel_id`.
**Status transitions (conditional writes):** API `draft → processing` only `WHERE status = 'draft'` *(per phase-03-videos/TD-03 revision)*; worker `processing → ready | failed` only `WHERE status = 'processing'` *(per phase-03-videos/TD-03 revision, TD-11)*. The cancel flow deletes the row while `status = 'draft'` *(per phase-03-videos/TD-03 revision)*.
**Storage layout:** single bucket (name from config, e.g. `streamtube-media`; tests use a dedicated test bucket *(per phase-03-videos/TD-15)*); every object of a video lives under the prefix `videos/{id}/`; the original filename is stored only in the DB *(per phase-03-videos/TD-12)*.

### API Contracts

All endpoints are protected by the global JWT guard (no `@Public()`): `Authorization: Bearer <access_token>` is required on every request. Error bodies use the inherited envelope `{ statusCode, error, message }` *(per phase-02-auth/TD-07)*. Request and response bodies follow the project's snake_case field convention (as `new_password`, `refresh_token`, `access_token` in the auth module) *(per phase-03-videos/TD-08, TD-10 revisions)*.

Presigned URLs returned to clients are signed against the **public** storage endpoint `S3_PUBLIC_ENDPOINT` (e.g. `http://localhost:9000` in dev), and server-side storage calls use the **internal** endpoint `S3_ENDPOINT` (`http://minio:9000`, the Compose service name) *(per phase-03-videos/TD-13)*. The signature covers the `Host` header, so the host cannot be rewritten after signing. In the test environment the public endpoint is set to the internal service URL (`http://minio:9000`), so e2e tests running inside the `nestjs-api` container can reach the URLs they receive.

#### POST /videos (SI-03.5)

Initiates an upload: pre-registers the video as a draft, opens the S3 multipart upload and returns one presigned `UploadPart` URL per part. The file bytes never pass through the API; the client PUTs each part directly to storage *(per phase-03-videos/TD-02)*.

**Request headers:**
- Content-Type: application/json
- Authorization: Bearer <access_token>

**Request body:**
- filename: string, required — 1 to 255 characters
- size: integer, required — file size in bytes, min 1, max 10737418240 (10 GiB) *(per phase-03-videos/TD-04)*
- content_type: string, required — one of the video MIME allowlist `video/mp4`, `video/quicktime`, `video/webm`, `video/x-matroska` *(per phase-03-videos/TD-04)*; ffprobe in the worker stays the source of truth for "is it a video" *(per phase-03-videos/TD-04, TD-06)*

**Response 201:**
- public_id: string (11-char base64url)
- status: `"draft"`
- part_size: integer — part size from config, default 67108864 bytes (64 MiB); the test environment uses 5242880 (5 MiB, the S3 minimum) so multipart tests need only a few MiB *(per phase-03-videos/TD-04: limit values belong in config/constants)*
- part_count: integer — `ceil(size / part_size)` (≤ 160 for 10 GiB at the default part size)
- parts: array of `{ part_number: integer (1-based), url: string }` — presigned `UploadPart` URLs signed against the **public** storage endpoint *(per phase-03-videos/TD-13)*. TTL from config, default 24 h. URLs are not re-issued: if they expire before the upload finishes, the client cancels and starts over (known gap)

**Behavior:** insert the draft row first (its `id` keys the storage prefix), then call `CreateMultipartUpload` on `storage_key` with `ContentType` = `content_type`, so storage serves the object with the declared media type; if the storage call fails, delete the draft row and return the error, leaving no orphan draft *(per phase-03-videos/TD-02 revision)*.

**Error responses:**
- 400 VALIDATION_ERROR: body fails validation (missing field, `size` > 10 GiB or < 1, `filename` too long, `content_type` outside the allowlist)
- 401 (guard): missing or invalid access token
- 500: storage call failed after the compensation (draft deleted)

---

#### POST /videos/:publicId/complete (SI-03.6)

Finalizes the upload and starts asynchronous processing.

**Request headers:**
- Authorization: Bearer <access_token>

**Request body:** none.

**Response 202:**
- public_id: string
- status: `"processing"`

**Behavior** *(per phase-03-videos/TD-03 revision)*:
- `status = 'draft'`: `ListParts` and validate the uploaded parts against the part plan (count = `part_count`, every part except the last = `part_size`, last = remainder) *(per phase-03-videos/TD-04)* → `CompleteMultipartUpload` → post-completion verification: `HeadObject` size equals `size_bytes` *(per phase-03-videos/TD-04)* → conditional `UPDATE status = 'processing' WHERE status = 'draft'` → enqueue `video.process` with `jobId` = video `id`.
- `status = 'processing'` (repeated call): skip every storage step and only re-enqueue; the `jobId` deduplicates.

**Error responses:**
- 401 (guard): missing or invalid access token
- 404 VIDEO_NOT_FOUND: no video with this `publicId`, or the caller does not own it
- 409 UPLOAD_INCOMPLETE: uploaded parts do not match the part plan (the multipart upload stays open; the client can upload the missing parts and call complete again), or the post-completion size check fails (the object is deleted and the draft row removed, as in the cancel flow)
- 409 INVALID_VIDEO_STATUS: `status` is `ready` or `failed`

---

#### DELETE /videos/:publicId/upload (SI-03.7)

Cancels an abandoned or unwanted upload *(per phase-03-videos/TD-03 revision)*.

**Request headers:**
- Authorization: Bearer <access_token>

**Behavior:** valid only while `status = 'draft'`: `AbortMultipartUpload` → delete every object under the prefix `videos/{id}/` → delete the draft row.

**Response 204:** No content.

**Error responses:**
- 401 (guard): missing or invalid access token
- 404 VIDEO_NOT_FOUND: no video with this `publicId`, or the caller does not own it
- 409 INVALID_VIDEO_STATUS: `status` is not `draft`

---

#### GET /videos/:publicId (SI-03.9)

Returns the video and its processing state (used to poll until `ready` or `failed`).

**Request headers:**
- Authorization: Bearer <access_token>

**Response 200:**
- public_id: string
- title: string
- description: string | null
- status: `"draft"` | `"processing"` | `"ready"` | `"failed"`
- failure_reason: string | null
- original_filename: string
- size_bytes: integer
- mime_type: string
- duration: number | null (seconds)
- metadata: `{ width, height, video_codec, container_format, bitrate }` | null
- created_at: string (ISO-8601)
- updated_at: string (ISO-8601)

**Error responses:**
- 401 (guard): missing or invalid access token
- 404 VIDEO_NOT_FOUND: no video with this `publicId`, or the caller does not own it

---

#### GET /videos/:publicId/stream-url (SI-03.9)

Returns a presigned GET URL for playback. The player requests byte ranges directly from storage, which answers `206 Partial Content` natively *(per phase-03-videos/TD-08)*.

**Request headers:**
- Authorization: Bearer <access_token>

**Response 200:**
- url: string — presigned `GetObject` URL for `storage_key`, signed against the **public** storage endpoint *(per phase-03-videos/TD-13)*
- expires_at: string (ISO-8601) — TTL of a few hours, from config *(per phase-03-videos/TD-08)*

**Error responses:**
- 401 (guard): missing or invalid access token
- 404 VIDEO_NOT_FOUND: no video with this `publicId`, or the caller does not own it
- 409 VIDEO_NOT_READY: `status` is `draft`, `processing` or `failed` *(per phase-03-videos/TD-09 revision)*

---

#### GET /videos/:publicId/download-url (SI-03.9)

Returns a presigned GET URL that makes the browser save the file.

**Request headers:**
- Authorization: Bearer <access_token>

**Response 200:**
- url: string — presigned `GetObject` URL for `storage_key` with `ResponseContentDisposition: attachment; filename="{ASCII fallback}"; filename*=UTF-8''{percent-encoded original_filename}` (RFC 6266 / RFC 5987, so accents and quotes in names survive), signed against the **public** storage endpoint *(per phase-03-videos/TD-08, TD-13)*
- expires_at: string (ISO-8601) — TTL of minutes, from config *(per phase-03-videos/TD-08)*

**Error responses:**
- 401 (guard): missing or invalid access token
- 404 VIDEO_NOT_FOUND: no video with this `publicId`, or the caller does not own it
- 409 VIDEO_NOT_READY: `status` is `draft`, `processing` or `failed` *(per phase-03-videos/TD-09 revision)*

---

#### Validation Rules — videos

- `filename`: required, string, length 1–255
- `size`: required, integer, min 1, max 10737418240 (limit kept in config/constants, not scattered) *(per phase-03-videos/TD-04)*
- Part size (not a request field): from config, default 64 MiB, minimum 5 MiB (S3 lower bound for every part except the last) *(per phase-03-videos/TD-04)*
- `content_type`: required, one of `video/mp4`, `video/quicktime`, `video/webm`, `video/x-matroska` (allowlist kept in config/constants) *(per phase-03-videos/TD-04)*
- `publicId` (path): 11-char base64url; any other value resolves to 404 VIDEO_NOT_FOUND

### Authorization Matrix

Media access in Phase 03 is owner-only *(per phase-03-videos/TD-09)*. Owner = the authenticated user whose channel owns the video (`channel.user_id`) *(per phase-03-videos/TD-10 revision)*. A non-owner gets the same 404 VIDEO_NOT_FOUND as a missing video, so a video's existence is not revealed.

| Endpoint | Anonymous | Authenticated (non-owner) | Owner |
|----------|-----------|---------------------------|-------|
| POST /videos | ✗ (401) | ✓ (creates in own channel) | — |
| POST /videos/:publicId/complete | ✗ (401) | ✗ (404) | ✓ |
| DELETE /videos/:publicId/upload | ✗ (401) | ✗ (404) | ✓ |
| GET /videos/:publicId | ✗ (401) | ✗ (404) | ✓ |
| GET /videos/:publicId/stream-url | ✗ (401) | ✗ (404) | ✓ (only when `ready`) |
| GET /videos/:publicId/download-url | ✗ (401) | ✗ (404) | ✓ (only when `ready`) |

### Error Catalog

Domain errors extend the existing `DomainException` (`errorCode`, `httpStatus`, `message`) and are mapped to the inherited `{ statusCode, error, message }` envelope by the global domain exception filter *(per phase-02-auth/TD-07)*.

| errorCode | HTTP | Trigger |
|-----------|------|---------|
| VIDEO_NOT_FOUND | 404 | No video with the given `publicId`, or the caller is not the owner *(per phase-03-videos/TD-09)* |
| VIDEO_NOT_READY | 409 | Stream or download URL requested while `status` is `draft`, `processing` or `failed` *(per phase-03-videos/TD-09 revision)* |
| INVALID_VIDEO_STATUS | 409 | Complete requested when `status` is `ready` or `failed`; cancel requested when `status` is not `draft` *(per phase-03-videos/TD-03 revision)* |
| UPLOAD_INCOMPLETE | 409 | Uploaded parts do not match the part plan, or the post-completion size check fails *(per phase-03-videos/TD-03, TD-04)* |
| VALIDATION_ERROR | 400 | Request body or path fails validation (inherited validation filter) |

### Events/Messages

#### video.process

**Queue:** `video-processing` (BullMQ on Redis; key prefix from config, so tests use an isolated prefix) *(per phase-03-videos/TD-01, TD-15)*

**Payload:**

```json
{ "videoId": "uuid" }
```

**Job options:** `jobId` = `videoId` (deduplicates enqueues, so repeated completes are safe); `attempts: 3` with exponential `backoff` *(per phase-03-videos/TD-11)*.

**Producer:** the videos module, in the complete flow (`POST /videos/:publicId/complete`), after the `draft → processing` flip *(per phase-03-videos/TD-03 revision)*
**Consumer:** `VideoProcessor` (`@Processor` / `WorkerHost`) running in the video worker, the same NestJS codebase started from a separate entrypoint as its own Compose service *(per phase-03-videos/TD-01, TD-05)*
**Trigger:** the upload of a video was completed and its status moved to `processing`.
**Processing:**
1. Load the video by `videoId`; if `status` is not `processing`, finish without changes (redelivery after a terminal state).
2. Run `ffprobe` against a presigned GET URL signed for the **internal** storage endpoint (no local copy of the file) *(per phase-03-videos/TD-06, TD-13)*; extract `duration` and the curated `metadata` subset *(per phase-03-videos/TD-06 revision)*.
3. Run `ffmpeg` to capture the frame at 10% of the duration (clamped to the first second for very short clips), encoded as JPEG, and upload it to `thumbnail_key` = `videos/{id}/thumbnail.jpg` (deterministic key, overwritten on re-run) *(per phase-03-videos/TD-06, TD-12)*.
4. Conditional `UPDATE ... SET status = 'ready', duration, metadata, thumbnail_key WHERE status = 'processing'` *(per phase-03-videos/TD-03 revision)*.

**On success:** `status = 'ready'` with `duration`, `metadata` and `thumbnail_key` persisted.
**On failure:** permanent errors (ffprobe finds no decodable video stream) throw `UnrecoverableError` and skip retries; transient errors retry up to `attempts`. BullMQ emits the worker `failed` event on **every** failed attempt, so the handler treats the failure as final only when the error is an `UnrecoverableError` or `job.attemptsMade >= job.opts.attempts` (a job that exceeds the stalled limit after a worker crash also arrives here). On the final failure only, conditional `UPDATE ... SET status = 'failed', failure_reason WHERE status = 'processing'` *(per phase-03-videos/TD-10, TD-11)*. No automatic reprocessing after `failed`.
**Delivery semantics:** at-least-once; processing is idempotent (deterministic keys, same row fields overwritten, terminal state never overwritten) *(per phase-03-videos/TD-11)*

---

<!-- phase-a-complete -->

## Dependency Map

<!-- Dep Map will be written in Phase B -->

---

## Deliverables

<!-- Deliverables will be written in Phase B -->
