---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-16T15:27:39.967562311-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-15T17:56:18.791326269-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-16T15:20:29.869014096-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-14T16:14:13.723360932-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Deliver Upload e Processamento de Vídeos: an object storage service for videos and thumbnails and a background processing service (queue + worker), so that a video of up to 10GB is uploaded without impacting performance, is pre-registered as a draft when the upload starts, is processed automatically after upload (duration and metadata extraction, thumbnail generated from a frame), gets a unique URL with no conflict between videos, and can be played via streaming (without a full download) and downloaded by the user.

---

## Step Implementations

### SI-03.1 — Infra: dependências, serviços de storage e fila, ffmpeg e configuração

**Description:** Prepara a infraestrutura da fase: bibliotecas, MinIO e Redis no Compose, ffmpeg na imagem de desenvolvimento e os namespaces de configuração validados, para que os SIs de comportamento só escrevam código de domínio.

**Technical actions:**

1. Instalar `@nestjs/bullmq`, `bullmq`, `@aws-sdk/client-s3` e `@aws-sdk/s3-request-presigner` em `nestjs-project/package.json` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-02`).
2. Adicionar a `nestjs-project/compose.yaml` o serviço `minio` com imagem Chainguard fixada por digest (`cgr.dev/chainguard/minio@sha256:…`), volume de dados e healthcheck (per `phase-03-videos/TD-14`), e o serviço `redis` iniciado com `--maxmemory-policy noeviction` (per `phase-03-videos/TD-01`); `nestjs-api` passa a depender de ambos por nome de serviço. Nenhum serviço `minio-init`: o bucket é garantido pela aplicação em SI-03.3 (per `phase-03-videos/TD-12`).
3. Incluir `ffmpeg` (traz `ffprobe`) no `apt install` de `nestjs-project/Dockerfile.dev`, para que o worker e os testes do worker rodem na mesma imagem (per `phase-03-videos/TD-06`, `phase-03-videos/TD-15`).
4. Criar `src/config/storage.config.ts` (`S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_BUCKET`) (per `phase-03-videos/TD-13`, `phase-03-videos/TD-12`), `src/config/queue.config.ts` (`REDIS_HOST`, `REDIS_PORT`, `QUEUE_PREFIX`, `QUEUE_BACKOFF_DELAY_MS` — delay base do backoff exponencial, menor no ambiente de teste) (per `phase-03-videos/TD-01`, `phase-03-videos/TD-15`) e `src/config/videos.config.ts` (tamanho máximo 10737418240, `UPLOAD_PART_SIZE` default 67108864 com mínimo 5242880, allowlist de MIME, TTLs das URLs de parte, stream e download) (per `phase-03-videos/TD-04`, `phase-03-videos/TD-08`), todos com `registerAs` e as chaves validadas em `src/config/env.validation.ts` (per `phase-01-configuracao-base/TD-02`, `phase-01-configuracao-base/TD-03`).
5. Atualizar `nestjs-project/.env.example` com as novas chaves usando nomes de serviço Compose como host (`S3_ENDPOINT=http://minio:9000`, `REDIS_HOST=redis`) e documentar os valores de teste: bucket dedicado, `QUEUE_PREFIX` isolado, `S3_PUBLIC_ENDPOINT=http://minio:9000` e `UPLOAD_PART_SIZE=5242880` (per `phase-03-videos/TD-15`, `phase-03-videos/TD-13`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `envValidationSchema` | Integration: novas chaves obrigatórias e defaults (part size, TTLs, allowlist) | `src/config/env.validation.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- `docker compose up -d` sobe `minio` e `redis` saudáveis, e `nestjs-api` alcança ambos pelos nomes de serviço `minio` e `redis`.
- `redis-cli CONFIG GET maxmemory-policy` no serviço `redis` retorna `noeviction`.
- `ffprobe -version` e `ffmpeg -version` executam dentro do container `nestjs-api`.
- A aplicação não inicia quando falta uma chave obrigatória de storage ou fila, e o erro de validação nomeia a chave ausente.
- `UPLOAD_PART_SIZE` abaixo de 5242880 é rejeitado na validação do ambiente.

---

### SI-03.2 — Criar entidade Video, migration e VideosModule

**Description:** Materializa a tabela `videos` e o gerador de ID público, base de todos os fluxos de upload, processamento e acesso.

**Technical actions:**

1. Criar `src/videos/entities/video.entity.ts` com os campos do `### Data Model` → `Video`: enum `videos_status_enum` com default `draft`, transformer de `size_bytes` (bigint → number), `metadata` jsonb, `@ManyToOne` para `Channel` via `channel_id` e `created_at`/`updated_at` (per `phase-03-videos/TD-10`, `phase-03-videos/TD-06`, `phase-03-videos/TD-12`).
2. Criar `src/database/migrations/{timestamp}-CreateVideos.ts`: tipo enum, tabela, unique em `public_id`, índice em `channel_id` e FK para `channels.id` com `ON DELETE RESTRICT`, com `down` simétrico.
3. Criar `src/videos/public-id.util.ts` — 8 bytes de `node:crypto` codificados em base64url (11 caracteres), mais o validador de formato usado pelos endpoints (per `phase-03-videos/TD-07`).
4. Criar `src/videos/videos.module.ts` com `TypeOrmModule.forFeature([Video])` e registrá-lo em `AppModule`.
5. Incluir `DELETE FROM "videos"` antes de `channels` em `cleanAllTables` (`src/test/create-test-data-source.ts`), respeitando a FK.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: constraints, defaults (`status = 'draft'`), unique `public_id`, FK RESTRICT, transformer de `size_bytes` | `src/videos/entities/video.entity.integration-spec.ts` |
| Migration `CreateVideos` | Integration: `up`/`down` aplicam e revertem | `src/database/migrations.integration-spec.ts` |
| `public-id.util` | Unit: tamanho 11, alfabeto base64url, validador de formato | `src/videos/public-id.util.spec.ts` |
| `VideosModule` | Unit: compilation test | `src/videos/videos.module.spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- `npm run migration:run` cria a tabela `videos` com o tipo `videos_status_enum`, e `npm run migration:revert` remove os dois.
- Inserir um vídeo sem `status` persiste `status = 'draft'`.
- Inserir dois vídeos com o mesmo `public_id` falha por violação de unicidade.
- Remover um canal que possui vídeos falha por violação de FK.
- Um vídeo salvo com `size_bytes = 10737418240` é lido de volta como o número `10737418240`.

---

### SI-03.3 — Criar StorageModule (S3/MinIO com endpoints interno e público)

**Description:** Encapsula todo acesso ao object storage num módulo próprio, com um cliente interno para chamadas do servidor e outro público só para assinar URLs entregues a clientes.

**Technical actions:**

1. Criar `src/storage/storage.module.ts` com dois `S3Client` injetáveis a partir de `storage.config`: interno com `endpoint = S3_ENDPOINT` e público com `endpoint = S3_PUBLIC_ENDPOINT`, ambos com `forcePathStyle: true` e as mesmas credenciais (per `phase-03-videos/TD-13`, `phase-03-videos/TD-02`).
2. Criar `src/storage/storage.service.ts` com as operações de multipart pelo cliente interno: `createMultipartUpload` (com `ContentType`), `listParts`, `completeMultipartUpload` (partes em ordem crescente), `abortMultipartUpload`, `headObject`, `putObject` e `deletePrefix` (`ListObjectsV2` + `DeleteObjects`) (per `phase-03-videos/TD-02`, `phase-03-videos/TD-03`, `phase-03-videos/TD-12`).
3. Adicionar ao `StorageService` a assinatura de URLs: `presignUploadPart` e `presignGetObject` pelo cliente público, com `ResponseContentDisposition` opcional, e `presignInternalGetObject` pelo cliente interno para o worker (per `phase-03-videos/TD-08`, `phase-03-videos/TD-13`, `phase-03-videos/TD-06`).
4. Garantir o bucket configurado na inicialização do módulo (`HeadBucket` → `CreateBucket` só quando ausente, idempotente), de modo que o bucket de mídia e o bucket de teste sejam provisionados pela aplicação, sem serviço `minio-init` nem script de setup (per `phase-03-videos/TD-12`, `phase-03-videos/TD-15`).
5. Criar `src/storage/content-disposition.util.ts`, que monta `attachment; filename="{fallback ASCII}"; filename*=UTF-8''{nome percent-encoded}` conforme RFC 6266 / RFC 5987 (per `phase-03-videos/TD-08`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageService` | Integration: MinIO real no bucket de teste — multipart completo, `listParts`, `headObject`, `deletePrefix`, host de cada URL assinada (interno vs público), criação do bucket ausente | `src/storage/storage.service.integration-spec.ts` |
| `content-disposition.util` | Unit: nomes ASCII, com acento e com aspas | `src/storage/content-disposition.util.spec.ts` |
| `StorageModule` | Unit: compilation test | `src/storage/storage.module.spec.ts` |

**Dependencies:** SI-03.1 — SDK instalado, serviço `minio` e `storage.config` disponíveis.

**Acceptance criteria:**

- Um upload multipart de duas partes feito por URLs de `presignUploadPart` e concluído por `completeMultipartUpload` gera um objeto cujo `headObject` retorna o tamanho total enviado.
- URLs de `presignUploadPart` e `presignGetObject` carregam o host de `S3_PUBLIC_ENDPOINT`, e URLs de `presignInternalGetObject` carregam o host de `S3_ENDPOINT`.
- `GET` com header `Range: bytes=0-99` numa URL de `presignGetObject` retorna `206` com 100 bytes.
- Uma URL de `presignGetObject` com disposition de download retorna o header `Content-Disposition` com o `filename*` codificado.
- `deletePrefix('videos/{id}/')` remove todos os objetos sob o prefixo e nenhum fora dele.
- Com o bucket configurado ausente, a inicialização do módulo o cria; com o bucket já existente, a inicialização termina sem erro e sem alterar os objetos.

---

### SI-03.4 — Criar fila video-processing e o produtor de jobs

**Description:** Registra a fila BullMQ no Redis e expõe um produtor único que enfileira `video.process` com as opções de retry e deduplicação da fase.

**Technical actions:**

1. Criar `src/queue/queue.module.ts` com `BullModule.forRootAsync` lendo `queue.config` (`connection` no host `redis` e `prefix` configurável) e `BullModule.registerQueue({ name: 'video-processing' })` (per `phase-03-videos/TD-01`, `phase-03-videos/TD-15`).
2. Criar `src/queue/video-processing.producer.ts` com `enqueue(videoId)`, que adiciona o job `video.process` com payload `{ videoId }`, `jobId = videoId`, `attempts: 3` e `backoff` exponencial com delay base de `QUEUE_BACKOFF_DELAY_MS`, conforme `### Events/Messages` → `video.process` (per `phase-03-videos/TD-11`, `phase-03-videos/TD-03`).
3. Exportar o produtor e os nomes de fila e de job como constantes em `src/queue/queue.constants.ts`, consumidas pelo worker em SI-03.11.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessingProducer` | Integration: Redis real com prefixo de teste — payload, `jobId`, `attempts` e `backoff` do job; segundo `enqueue` do mesmo `videoId` não cria outro job | `src/queue/video-processing.producer.integration-spec.ts` |
| `QueueModule` | Unit: compilation test | `src/queue/queue.module.spec.ts` |

**Dependencies:** SI-03.1 — `bullmq`, serviço `redis` e `queue.config` disponíveis.

**Acceptance criteria:**

- `enqueue(videoId)` cria na fila `video-processing` um job `video.process` com id igual ao `videoId` e payload `{ "videoId": "<uuid>" }`.
- O job criado tem `attempts = 3` e backoff do tipo `exponential` com o delay configurado em `QUEUE_BACKOFF_DELAY_MS`.
- Chamar `enqueue` duas vezes com o mesmo `videoId` deixa um único job na fila.
- Jobs criados com o prefixo de teste não aparecem sob o prefixo padrão.

---

### SI-03.5 — Endpoint POST /videos (iniciar upload)

**Route:** POST /videos
**Test Specs:** see `nestjs-project/specs/videos-initiate.plan.md`
**Authorization:** Authenticated (cria o vídeo no canal do próprio usuário)

**Description:** Pré-cadastra o vídeo como rascunho e devolve o plano de partes com URLs assinadas, para que um arquivo de até 10GB suba direto ao storage sem passar pela API.

**Technical actions:**

1. Adicionar `findByUserId(userId)` ao `ChannelsService` (`src/channels/channels.service.ts`), que resolve o canal do usuário autenticado (users ↔ channels é 1:1) (per `phase-03-videos/TD-10`).
2. Criar `src/videos/part-plan.util.ts` com `computePartPlan(size, partSize)`, que retorna `part_count = ceil(size / part_size)` e o tamanho esperado de cada parte (todas `part_size`, exceto a última com o resto) (per `phase-03-videos/TD-04`).
3. Criar `src/videos/dto/initiate-upload.dto.ts` (`filename` 1–255, `size` inteiro 1…10737418240, `content_type` restrito à allowlist de `videos.config`) e o DTO de resposta conforme `### API Contracts` → `POST /videos` (per `phase-02-auth/TD-06`, `phase-03-videos/TD-04`).
4. Criar `src/videos/videos.service.ts` com `initiate()`: insere o rascunho (título = `filename` sem extensão, ou o `filename` inteiro quando sobra vazio; `public_id` com nova tentativa em violação de unicidade; `storage_key = videos/{id}/original`), chama `createMultipartUpload` com `ContentType = content_type`, grava `upload_id` e assina uma URL por parte com o TTL do config; se o storage falhar, apaga o rascunho e propaga o erro (per `phase-03-videos/TD-02`, `phase-03-videos/TD-07`, `phase-03-videos/TD-10`, `phase-03-videos/TD-12`).
5. Criar `src/videos/videos.controller.ts` com `POST /videos` (`@CurrentUser`, `201`) e decoradores `@ApiTags`, `@ApiBearerAuth`, `@ApiOperation`, `@ApiResponse` por status com o envelope de erro, e regenerar `openapi.json` via `npm run openapi:export` (per `openapi-docs-nestjs/TD-01`, `openapi-docs-nestjs/TD-02`, `phase-02-auth/TD-07`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `computePartPlan` | Unit: divisão exata, resto na última parte, arquivo menor que uma parte, 10 GiB → 160 partes | `src/videos/part-plan.util.spec.ts` |
| `VideosService.initiate` | Unit: derivação do título, nova tentativa de `public_id`, compensação quando o storage falha (mock repo/storage) | `src/videos/videos.service.spec.ts` |
| `VideosService.initiate` | Integration: DB + MinIO reais — rascunho persistido com `upload_id`, multipart aberto, URLs por parte | `src/videos/videos.service.integration-spec.ts` |
| `ChannelsService.findByUserId` | Integration: DB contract | `src/channels/channels.service.integration-spec.ts` |

**Dependencies:** SI-03.2 — entidade `Video` e gerador de `public_id`; SI-03.3 — multipart e assinatura de URLs.

**Acceptance criteria:**

- `POST /videos` com `{ filename: "aula.mp4", size: 12582912, content_type: "video/mp4" }` retorna `201` com `public_id` de 11 caracteres, `status: "draft"`, `part_size`, `part_count` e `parts` com uma URL por parte.
- Após o `201`, a linha em `videos` tem `status = 'draft'`, `title = "aula"`, `original_filename = "aula.mp4"`, `size_bytes`, `mime_type` e `upload_id` preenchidos, ligada ao canal do usuário.
- `POST /videos` com `size: 10737418241` retorna `400` com `error: "VALIDATION_ERROR"`.
- `POST /videos` com `content_type: "image/png"` retorna `400` com `error: "VALIDATION_ERROR"`.
- `POST /videos` sem `Authorization` retorna `401`.
- Quando `CreateMultipartUpload` falha, a resposta é `500` e nenhuma linha de rascunho permanece em `videos`.
- `PUT` do corpo de cada parte na URL recebida retorna `200` do storage.

---

### SI-03.6 — Endpoint POST /videos/:publicId/complete (concluir upload)

**Route:** POST /videos/:publicId/complete
**Test Specs:** see `nestjs-project/specs/videos-complete.plan.md`
**Authorization:** Owner (não-dono recebe 404)

**Description:** Fecha o upload multipart com verificação no servidor, move o vídeo para `processing` e dispara o processamento assíncrono, de forma idempotente.

**Technical actions:**

1. Adicionar `VideoNotFoundException` (`VIDEO_NOT_FOUND`, 404), `InvalidVideoStatusException` (`INVALID_VIDEO_STATUS`, 409), `UploadIncompleteException` (`UPLOAD_INCOMPLETE`, 409) e `VideoNotReadyException` (`VIDEO_NOT_READY`, 409) a `src/common/exceptions/domain.exception.ts`, conforme `### Error Catalog` (per `phase-02-auth/TD-07`, `phase-03-videos/TD-09`).
2. Adicionar `findOwnedByPublicId(publicId, userId)` ao `VideosService`: `publicId` com formato inválido, vídeo inexistente ou de outro canal lançam `VideoNotFoundException` (per `phase-03-videos/TD-09`, `phase-03-videos/TD-10`).
3. Adicionar `complete()` ao `VideosService`. Em `draft`: `listParts` validado contra `computePartPlan` (divergência → `UploadIncompleteException`, multipart segue aberto) → `completeMultipartUpload` → `headObject` com tamanho igual a `size_bytes` (divergência → `deletePrefix` + remoção do rascunho + `UploadIncompleteException`) → `UPDATE status = 'processing' WHERE status = 'draft'` → `VideoProcessingProducer.enqueue`. Em `processing`: apenas reenfileira. Em `ready`/`failed`: `InvalidVideoStatusException` (per `phase-03-videos/TD-03`, `phase-03-videos/TD-04`, `phase-03-videos/TD-11`).
4. Adicionar `POST /videos/:publicId/complete` ao `VideosController` (`202`, resposta `{ public_id, status }`) com `@ApiOperation`, `@ApiParam` e `@ApiResponse` por status, e regenerar `openapi.json` (per `openapi-docs-nestjs/TD-01`, `openapi-docs-nestjs/TD-02`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.complete` / `findOwnedByPublicId` | Unit: cada ramo de status, divergência no plano de partes, divergência no `HeadObject` com limpeza, dono vs não-dono (mock repo/storage/producer) | `src/videos/videos.service.spec.ts` |
| `VideosService.complete` | Integration: DB + MinIO + Redis (prefixo de teste) — objeto final, troca condicional de status, job enfileirado uma vez em chamadas repetidas | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.5 — rascunho, plano de partes e `VideosController`; SI-03.4 — produtor `video.process`.

**Acceptance criteria:**

- `POST /videos/:publicId/complete` após o envio de todas as partes retorna `202` com `{ public_id, status: "processing" }`, e a fila `video-processing` passa a ter um job com id igual ao `id` interno do vídeo.
- Uma segunda chamada com o vídeo em `processing` retorna `202` e a fila continua com um único job para o vídeo.
- Com uma parte faltando, a resposta é `409` com `error: "UPLOAD_INCOMPLETE"`, o vídeo segue em `draft` e enviar a parte faltante seguida de nova chamada conclui com `202`.
- Quando o tamanho do objeto final difere do `size` declarado, a resposta é `409` com `error: "UPLOAD_INCOMPLETE"`, e o objeto e a linha do rascunho deixam de existir.
- Com o vídeo em `ready` ou `failed`, a resposta é `409` com `error: "INVALID_VIDEO_STATUS"`.
- Um usuário autenticado que não é dono recebe `404` com `error: "VIDEO_NOT_FOUND"`, igual a um `publicId` inexistente.

---

### SI-03.7 — Endpoint DELETE /videos/:publicId/upload (cancelar upload)

**Route:** DELETE /videos/:publicId/upload
**Test Specs:** see `nestjs-project/specs/videos-cancel.plan.md`
**Authorization:** Owner (não-dono recebe 404)

**Description:** Permite ao dono descartar um upload abandonado ou indesejado, sem deixar multipart aberto, objetos ou rascunho órfãos.

**Technical actions:**

1. Adicionar `cancelUpload()` ao `VideosService`: exige `status = 'draft'` (senão `InvalidVideoStatusException`), chama `abortMultipartUpload`, `deletePrefix('videos/{id}/')` e remove a linha do rascunho (per `phase-03-videos/TD-03`, `phase-03-videos/TD-12`).
2. Adicionar `DELETE /videos/:publicId/upload` ao `VideosController` (`204`) com `@ApiOperation`, `@ApiParam` e `@ApiResponse` por status, e regenerar `openapi.json` (per `openapi-docs-nestjs/TD-01`, `openapi-docs-nestjs/TD-02`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.cancelUpload` | Unit: rascunho cancelado, status diferente de `draft` rejeitado (mock repo/storage) | `src/videos/videos.service.spec.ts` |
| `VideosService.cancelUpload` | Integration: DB + MinIO — multipart abortado, prefixo vazio e linha removida | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.6 — `findOwnedByPublicId` e exceções de vídeo.

**Acceptance criteria:**

- `DELETE /videos/:publicId/upload` sobre um rascunho com partes enviadas retorna `204`; em seguida, a linha deixa de existir em `videos` e não há objetos sob `videos/{id}/`.
- Após o cancelamento, um `PUT` numa URL de parte emitida antes falha no storage, porque o multipart foi abortado.
- Com o vídeo em `processing`, `ready` ou `failed`, a resposta é `409` com `error: "INVALID_VIDEO_STATUS"` e o vídeo permanece intacto.
- Um usuário autenticado que não é dono recebe `404` com `error: "VIDEO_NOT_FOUND"`.

---

### SI-03.8 — Criar serviço de mídia (ffprobe e ffmpeg)

**Description:** Isola a extração de duração e metadados e a captura de thumbnail num serviço que lê o vídeo por URL, sem copiar o arquivo para disco local.

**Technical actions:**

1. Criar `src/media/media.service.ts` com `probe(url)`, que executa `ffprobe -print_format json -show_format -show_streams <url>` via `child_process.execFile` e devolve `duration` e o subconjunto `{ width, height, video_codec, container_format, bitrate }` (per `phase-03-videos/TD-06`).
2. Classificar as falhas em `MediaService`: sem stream de vídeo decodificável → erro permanente (`NoVideoStreamError`); timeout, erro de rede ou HTTP → erro transitório, para o worker decidir entre `UnrecoverableError` e retry (per `phase-03-videos/TD-11`).
3. Adicionar `captureThumbnail(url, duration)`, que executa `ffmpeg -ss <t> -i <url> -frames:v 1` com `t` = 10% da duração (limitado ao primeiro segundo em clipes muito curtos) e devolve o JPEG em buffer (per `phase-03-videos/TD-06`).
4. Criar `src/media/media.module.ts` exportando `MediaService`.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `MediaService` | Integration: ffprobe/ffmpeg reais sobre fixtures geradas com `ffmpeg -f lavfi`, enviadas ao bucket de teste e lidas por `presignInternalGetObject` (o mesmo caminho do worker) — metadados, JPEG válido, arquivo sem vídeo classificado como permanente | `src/media/media.service.integration-spec.ts` |
| `MediaModule` | Unit: compilation test | `src/media/media.module.spec.ts` |

**Dependencies:** SI-03.1 — `ffmpeg`/`ffprobe` na imagem; SI-03.3 — fixtures servidas pelo MinIO via `presignInternalGetObject`.

**Acceptance criteria:**

- `probe` sobre um MP4 de 2 s em 320x240 H.264 retorna `duration ≈ 2`, `width: 320`, `height: 240`, `video_codec: "h264"`, além de `container_format` e `bitrate` preenchidos.
- `captureThumbnail` retorna um buffer que começa com a assinatura JPEG `FF D8 FF`.
- `probe` sobre um arquivo só de áudio falha com `NoVideoStreamError`.
- `probe` sobre uma URL inalcançável falha com um erro classificado como transitório.

---

### SI-03.9 — Endpoints GET /videos/:publicId, stream-url e download-url

**Route:** GET /videos/:publicId, GET /videos/:publicId/stream-url, GET /videos/:publicId/download-url
**Test Specs:** see `nestjs-project/specs/videos-read-and-media-urls.plan.md`
**Authorization:** Owner (não-dono recebe 404; URLs de mídia só com `status = 'ready'`)

**Description:** Expõe ao dono o estado do vídeo, para acompanhar o processamento, e URLs assinadas de streaming e download, com bytes servidos direto pelo storage.

**Technical actions:**

1. Criar `src/videos/dto/video-response.dto.ts` e `src/videos/dto/media-url-response.dto.ts` com os campos de `### API Contracts` → `GET /videos/:publicId` e `{ url, expires_at }` (per `phase-03-videos/TD-08`, `phase-03-videos/TD-10`).
2. Adicionar `getStreamUrl()` e `getDownloadUrl()` ao `VideosService`: exigem `status = 'ready'` (senão `VideoNotReadyException`) e assinam `GetObject` de `storage_key` pelo endpoint público com o TTL do config; o download usa `ResponseContentDisposition` de `content-disposition.util` com `original_filename`; `expires_at` = agora + TTL (per `phase-03-videos/TD-08`, `phase-03-videos/TD-09`, `phase-03-videos/TD-13`).
3. Adicionar as três rotas `GET` ao `VideosController`, todas via `findOwnedByPublicId`, com `@ApiOperation`, `@ApiParam` e `@ApiResponse` por status, e regenerar `openapi.json` (per `openapi-docs-nestjs/TD-01`, `openapi-docs-nestjs/TD-02`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.getStreamUrl` / `getDownloadUrl` | Unit: `draft`/`processing`/`failed` rejeitados, `expires_at` a partir do TTL (mock storage) | `src/videos/videos.service.spec.ts` |
| `VideosService.getStreamUrl` / `getDownloadUrl` | Integration: DB + MinIO — URL com o host público, `Range` responde `206`, `Content-Disposition` com `filename*` | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.6 — `findOwnedByPublicId` e exceções de vídeo; SI-03.3 — assinatura de `GetObject`.

**Acceptance criteria:**

- `GET /videos/:publicId` pelo dono retorna `200` com `public_id`, `title`, `status`, `size_bytes` numérico, `duration` e `metadata` (`null` até o processamento) e `created_at`/`updated_at` em ISO-8601.
- `GET /videos/:publicId/stream-url` com o vídeo em `ready` retorna `200` com `url` e `expires_at`, e um `GET` com `Range: bytes=0-1023` nessa `url` retorna `206` com 1024 bytes.
- `GET /videos/:publicId/download-url` com o vídeo em `ready` retorna uma `url` cuja resposta traz `Content-Disposition: attachment` com o nome original codificado em `filename*`.
- `stream-url` ou `download-url` com o vídeo em `draft`, `processing` ou `failed` retornam `409` com `error: "VIDEO_NOT_READY"`.
- Qualquer das três rotas chamada por um usuário que não é dono, ou com `publicId` inexistente ou malformado, retorna `404` com `error: "VIDEO_NOT_FOUND"`.

---

### SI-03.10 — Transições terminais de status no módulo de vídeos

**Description:** Concentra no módulo de vídeos as escritas `processing → ready` e `processing → failed` que o worker vai chamar, para que toda regra de status viva num só lugar e um estado terminal nunca seja sobrescrito.

**Technical actions:**

1. Adicionar `findById(id)` ao `VideosService`, que carrega o vídeo pelo `id` interno (o `videoId` do job) e devolve `null` quando ele não existe (per `phase-03-videos/TD-11`, `phase-03-videos/TD-12`).
2. Adicionar `markReady(id, { duration, metadata, thumbnailKey })` ao `VideosService`: `UPDATE ... SET status = 'ready', duration, metadata, thumbnail_key WHERE id = :id AND status = 'processing'`, retornando se a linha foi alterada, conforme `### Data Model` → Status transitions (per `phase-03-videos/TD-11`, `phase-03-videos/TD-03`, `phase-03-videos/TD-06`).
3. Adicionar `markFailed(id, reason)` ao `VideosService`: `UPDATE ... SET status = 'failed', failure_reason WHERE id = :id AND status = 'processing'`, retornando se a linha foi alterada (per `phase-03-videos/TD-11`, `phase-03-videos/TD-10`).
4. Exportar `VideosService` em `VideosModule`, para que o `WorkerModule` (SI-03.11) consuma as transições sem acessar o repositório de `Video` diretamente.

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService.findById` / `markReady` / `markFailed` | Integration: DB contract — escrita só a partir de `processing`, campos persistidos, estado terminal preservado | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.5 — `VideosService` criado; SI-03.2 — entidade `Video` com `duration`, `metadata`, `thumbnail_key` e `failure_reason`.

**Acceptance criteria:**

- `markReady` sobre um vídeo em `processing` deixa a linha com `status = 'ready'` e `duration`, `metadata` e `thumbnail_key` persistidos.
- `markFailed` sobre um vídeo em `processing` deixa a linha com `status = 'failed'` e `failure_reason` preenchido.
- `markReady` ou `markFailed` sobre um vídeo em `ready` ou `failed` não altera a linha e reporta que nada foi alterado.
- `markReady` ou `markFailed` sobre um vídeo em `draft` não altera a linha.
- `findById` com um `id` inexistente retorna `null`.

---

### SI-03.11 — Worker de processamento de vídeo (processor, entrypoint e serviço Compose)

**Description:** Consome `video.process` num processo separado da API e leva cada vídeo de `processing` a `ready`, com duração, metadados e thumbnail, ou a `failed` com o motivo, delegando toda escrita de status ao módulo de vídeos.

**Technical actions:**

1. Criar `src/worker/video.processor.ts` (`@Processor('video-processing')`, `WorkerHost`) com `process(job)`: carrega o vídeo por `VideosService.findById`; se ele não existe ou `status ≠ 'processing'`, termina sem mudanças; senão gera `presignInternalGetObject`, chama `MediaService.probe` e `captureThumbnail`, grava o JPEG em `videos/{id}/thumbnail.jpg` via `putObject` e chama `VideosService.markReady` com `duration`, `metadata` e `thumbnail_key`; `NoVideoStreamError` vira `UnrecoverableError`. O processor não grava `status` diretamente (per `phase-03-videos/TD-01`, `phase-03-videos/TD-06`, `phase-03-videos/TD-11`, `phase-03-videos/TD-12`).
2. Adicionar `@OnWorkerEvent('failed')` ao `VideoProcessor`, que trata a falha como final só quando o erro é `UnrecoverableError` ou `job.attemptsMade >= job.opts.attempts`, e então chama `VideosService.markFailed` com o `videoId` do job e um motivo curado (ex.: arquivo sem stream de vídeo decodificável; processamento falhou após esgotar as tentativas), nunca a mensagem crua do ffprobe/ffmpeg, que contém a URL assinada (per `phase-03-videos/TD-11`, `phase-03-videos/TD-10`).
3. Criar `src/worker/worker.module.ts`, que importa config, a conexão TypeORM a partir de `databaseConfig` com o grafo de entidades alcançado pelo `VideosModule` (`Video`, `Channel` e `User`, que a relação `@OneToOne` de `Channel` exige) (per `phase-01-configuracao-base/TD-01`, `phase-01-configuracao-base/TD-04`), `VideosModule`, `StorageModule`, `MediaModule`, `QueueModule` e o `VideoProcessor`, sem servidor HTTP, e `src/worker.ts`, que sobe `NestFactory.createApplicationContext(WorkerModule)` com shutdown hooks para fechar o worker em `SIGTERM`/`SIGINT` (per `phase-03-videos/TD-05`).
4. Criar `nestjs-project/tsconfig.worker.json` com saída própria (`dist-worker`) e um script de build do worker em `package.json`, para que o build do worker não dispute o `dist` do `nestjs-api` no volume compartilhado e o worker rode a partir do código compilado; adicionar `dist-worker` ao `.gitignore` e ao `exclude` de `tsconfig.json` e `tsconfig.build.json`, para que a saída compilada não seja versionada nem entre em `tsc --noEmit` e `nest build` (per `phase-03-videos/TD-05`).
5. Adicionar a `compose.yaml` o serviço `video-worker` com a mesma imagem de `Dockerfile.dev`, que compila e executa o entrypoint do worker a partir de `dist-worker` e depende de `db`, `redis` e `minio` por nome de serviço (per `phase-03-videos/TD-05`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessor.process` | Integration: worker em processo com DB, MinIO, Redis (prefixo de teste) e ffmpeg reais — caminho `ready`, vídeo sem stream → `failed` sem retry, job reentregue após estado terminal não altera nada, falha transitória única (`MediaService` sobrescrito via `overrideProvider` para falhar uma vez) termina em `ready` | `src/worker/video.processor.integration-spec.ts` |
| `VideoProcessor` (handler `failed`) | Unit: falha intermediária ignorada, falha final por `UnrecoverableError` e por tentativas esgotadas chamam `markFailed` com motivo curado (mock `VideosService`) | `src/worker/video.processor.spec.ts` |
| `WorkerModule` | Unit: compilation test com conexão real ao banco (inicializa a metadata do TypeORM) | `src/worker/worker.module.spec.ts` |

**Dependencies:** SI-03.10 — transições `findById`, `markReady` e `markFailed`; SI-03.8 — `MediaService`; SI-03.4 — fila e constantes; SI-03.3 — leitura e gravação no storage.

**Acceptance criteria:**

- Um vídeo válido em `processing` com job enfileirado chega a `status = 'ready'` com `duration`, `metadata` e `thumbnail_key = videos/{id}/thumbnail.jpg`, e o objeto JPEG existe no storage.
- Um arquivo sem stream de vídeo leva o vídeo a `status = 'failed'` com `failure_reason` preenchido após uma única tentativa.
- `failure_reason` é uma mensagem curada e não contém URL, host de storage nem saída bruta do ffprobe/ffmpeg.
- Uma falha transitória que se resolve dentro das 3 tentativas termina em `ready`, e a linha não passa por `failed`.
- Um job reentregue para um vídeo já em `ready` ou `failed` termina sem alterar a linha.
- `docker compose up -d video-worker` sobe o worker a partir de `dist-worker`, sem servidor HTTP, conectado ao banco sem erro de metadata do TypeORM, e ele consome jobs enfileirados pela API.
- `git status` após o build do worker não lista arquivos de `dist-worker`.

---

### SI-03.12 — Teste e2e do fluxo completo: upload, processamento e streaming

**Description:** Prova de ponta a ponta, com serviços reais, que um vídeo enviado em partes é processado e fica disponível para streaming com Range e para download.

**Technical actions:**

1. Criar `test/helpers/video-fixture.ts`, que gera com `ffmpeg -f lavfi` um MP4 pequeno, maior que uma parte de teste (5 MiB), num diretório temporário, sem binários commitados (per `phase-03-videos/TD-15`).
2. Criar `test/videos-flow.e2e-spec.ts`: autentica um usuário, inicia o upload, envia as partes por `PUT` nas URLs recebidas, conclui, sobe o `WorkerModule` em processo com o prefixo de fila de teste e consulta `GET /videos/:publicId` até `ready`; depois valida `stream-url` com `Range` → `206` e `download-url` com `Content-Disposition` (per `phase-03-videos/TD-15`, `phase-03-videos/TD-08`).
3. Isolar e serializar a suíte: bucket de teste, `QUEUE_PREFIX` de teste, limpeza de tabelas, do prefixo de objetos e da fila (`obliterate`) entre testes, e e2e em execução serial (`--runInBand` em `test:e2e`) para não disputar recursos compartilhados (per `phase-03-videos/TD-15`).

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| Fluxo upload → processamento → streaming/download | E2E: serviços reais (DB, MinIO, Redis, ffmpeg) e worker em processo | `test/videos-flow.e2e-spec.ts` |

**Dependencies:** SI-03.5, SI-03.6 e SI-03.9 — endpoints do fluxo; SI-03.11 — `WorkerModule` e `VideoProcessor`.

**Acceptance criteria:**

- Um vídeo iniciado, enviado em pelo menos duas partes e concluído chega a `status: "ready"` em `GET /videos/:publicId` com `duration` maior que zero e `metadata.width`/`metadata.height` preenchidos.
- A `url` de `stream-url` responde `206 Partial Content` a uma requisição com `Range`, sem baixar o arquivo inteiro.
- A `url` de `download-url` responde `200` com `Content-Disposition: attachment` e o corpo completo do arquivo enviado.
- O job da suíte não é consumido pelo serviço `video-worker` do Compose, que escuta outro prefixo.
- Duas execuções seguidas de `npm run test:e2e` passam sem resíduos de banco, bucket ou fila entre elas.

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
**Status transitions (conditional writes):** every status write lives in the videos module. The complete flow moves `draft → processing` only `WHERE status = 'draft'` *(per phase-03-videos/TD-03 revision)*. The terminal transitions are videos-module operations — `processing → ready` (persisting `duration`, `metadata` and `thumbnail_key`) and `processing → failed` (persisting `failure_reason`) — each applied only `WHERE status = 'processing'`, so a terminal state is never overwritten; the worker calls them and never writes `status` itself *(per phase-03-videos/TD-03 revision, TD-11 revision)*. The cancel flow deletes the row while `status = 'draft'` *(per phase-03-videos/TD-03 revision)*.
**Storage layout:** single bucket (name from config, e.g. `streamtube-media`; tests use a dedicated test bucket *(per phase-03-videos/TD-15)*); every object of a video lives under the prefix `videos/{id}/`; the original filename is stored only in the DB *(per phase-03-videos/TD-12)*. The storage module ensures its configured bucket exists when it initializes (checks for it and creates it only if missing), so both the media bucket and the test bucket are provisioned by the application, with no separate `minio-init` service in Compose *(per phase-03-videos/TD-12 revision)*.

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
**Consumer:** `VideoProcessor` (`@Processor` / `WorkerHost`) running in the video worker, the same NestJS codebase started from a separate entrypoint as its own Compose service, compiled into its own output directory (`dist-worker`) and run from that build *(per phase-03-videos/TD-01, TD-05, TD-05 revision)*. The processor orchestrates media work and delegates every status write to the videos module *(per phase-03-videos/TD-11 revision)*.
**Trigger:** the upload of a video was completed and its status moved to `processing`.
**Processing:**
1. Load the video by `videoId` through the videos module; if `status` is not `processing`, finish without changes (redelivery after a terminal state).
2. Run `ffprobe` against a presigned GET URL signed for the **internal** storage endpoint (no local copy of the file) *(per phase-03-videos/TD-06, TD-13)*; extract `duration` and the curated `metadata` subset *(per phase-03-videos/TD-06 revision)*.
3. Run `ffmpeg` to capture the frame at 10% of the duration (clamped to the first second for very short clips), encoded as JPEG, and upload it to `thumbnail_key` = `videos/{id}/thumbnail.jpg` (deterministic key, overwritten on re-run) *(per phase-03-videos/TD-06, TD-12)*.
4. Call the videos module's `processing → ready` transition with `duration`, `metadata` and `thumbnail_key`; it is a conditional write applied only `WHERE status = 'processing'` *(per phase-03-videos/TD-03 revision, TD-11 revision)*.

**On success:** `status = 'ready'` with `duration`, `metadata` and `thumbnail_key` persisted.
**On failure:** permanent errors (ffprobe finds no decodable video stream) throw `UnrecoverableError` and skip retries; transient errors retry up to `attempts`. BullMQ emits the worker `failed` event on **every** failed attempt, so the handler treats the failure as final only when the error is an `UnrecoverableError` or `job.attemptsMade >= job.opts.attempts` (a job that exceeds the stalled limit after a worker crash also arrives here). On the final failure only, call the videos module's `processing → failed` transition with the `failure_reason`; it is a conditional write applied only `WHERE status = 'processing'` *(per phase-03-videos/TD-10, TD-11, TD-11 revision)*. No automatic reprocessing after `failed`.
**Delivery semantics:** at-least-once; processing is idempotent (deterministic keys, same row fields overwritten, terminal state never overwritten) *(per phase-03-videos/TD-11)*

---

## Dependency Map

SI-03.1 (root)
├── SI-03.3 — depends on SI-03.1 (SDK, serviço `minio` e `storage.config`)
├── SI-03.4 — depends on SI-03.1 (`bullmq`, serviço `redis` e `queue.config`)
└── SI-03.8 — depends on SI-03.1 (`ffmpeg`/`ffprobe` na imagem) + SI-03.3 (fixtures servidas pelo MinIO)
SI-03.2 (root, independent)
SI-03.5 — depends on SI-03.2 (entidade `Video`) + SI-03.3 (multipart e URLs assinadas)
├── SI-03.6 — depends on SI-03.5 (rascunho e controller) + SI-03.4 (produtor `video.process`)
│   ├── SI-03.7 — depends on SI-03.6 (`findOwnedByPublicId` e exceções)
│   └── SI-03.9 — depends on SI-03.6 (`findOwnedByPublicId` e exceções) + SI-03.3 (assinatura de `GetObject`)
└── SI-03.10 — depends on SI-03.5 (`VideosService`) + SI-03.2 (colunas de resultado e falha)
    └── SI-03.11 — depends on SI-03.10 (`findById`, `markReady`, `markFailed`) + SI-03.8 (`MediaService`) + SI-03.4 (fila) + SI-03.3 (storage)
SI-03.12 — depends on SI-03.5 + SI-03.6 + SI-03.9 (endpoints do fluxo) + SI-03.11 (worker)

---

## Deliverables

- [ ] SI-03.1 — Infra: dependências, serviços de storage e fila, ffmpeg e configuração
- [ ] SI-03.2 — Criar entidade Video, migration e VideosModule
- [ ] SI-03.3 — Criar StorageModule (S3/MinIO com endpoints interno e público)
- [ ] SI-03.4 — Criar fila video-processing e o produtor de jobs
- [ ] SI-03.5 — Endpoint POST /videos (iniciar upload)
- [ ] SI-03.6 — Endpoint POST /videos/:publicId/complete (concluir upload)
- [ ] SI-03.7 — Endpoint DELETE /videos/:publicId/upload (cancelar upload)
- [ ] SI-03.8 — Criar serviço de mídia (ffprobe e ffmpeg)
- [ ] SI-03.9 — Endpoints GET /videos/:publicId, stream-url e download-url
- [ ] SI-03.10 — Transições terminais de status no módulo de vídeos
- [ ] SI-03.11 — Worker de processamento de vídeo (processor, entrypoint e serviço Compose)
- [ ] SI-03.12 — Teste e2e do fluxo completo: upload, processamento e streaming

**Full test suites:**

- [ ] Backend unit + integration tests pass (`docker compose exec nestjs-api npm test`)
- [ ] E2E tests pass (`docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type/compilation checks pass (`docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`docker compose exec nestjs-api npm run lint`)
- [ ] Project builds successfully (`docker compose exec nestjs-api npm run build`)
