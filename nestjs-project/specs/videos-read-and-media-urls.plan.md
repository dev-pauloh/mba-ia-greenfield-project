---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.9
target_file: test/videos-read-and-media-urls.e2e-spec.ts
---

# GET /videos/:publicId, stream-url e download-url — Test Plan

## Application Overview

Três endpoints de leitura restritos ao dono. `GET /videos/:publicId` devolve o vídeo e seu estado de processamento, usado para acompanhar até `ready` ou `failed`. `GET /videos/:publicId/stream-url` e `GET /videos/:publicId/download-url` devolvem `{ url, expires_at }` com uma URL `GetObject` assinada pelo endpoint público do storage. O player pede faixas de bytes direto ao storage, que responde `206`, e a URL de download força `Content-Disposition: attachment` com o nome original. As URLs de mídia só existem para vídeos em `ready`; para quem não é dono o vídeo responde como inexistente.

## Test Scenarios

### 1. Consultar o vídeo

**Setup:** `beforeAll` cria o app com `Test.createTestingModule({ imports: [AppModule] })` e reaplica a configuração global de `main.ts`; `beforeEach` executa `cleanAllTables`, limpa o prefixo `videos/` do bucket de teste, cria um usuário confirmado e autenticado e inicia um upload via `POST /videos` com `filename: "aula ção.mp4"`.

#### 1.1. dono-consulta-o-video

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-16T17:53:31Z

**Steps:**
  1. GET /videos/:publicId com o token do dono
    - expect: status `200`
    - expect: body com `public_id`, `title: "aula ção"`, `description: null`, `status: "draft"`, `failure_reason: null`, `original_filename: "aula ção.mp4"`, `size_bytes` numérico, `mime_type`, `duration: null`, `metadata: null` e `created_at`/`updated_at` em ISO-8601
    - expect: o body não expõe o `id` interno, `upload_id` nem as chaves de storage

### 2. URLs de streaming e download

**Setup:** mesmo do grupo 1, e para os cenários em `ready`: enviar as partes de um arquivo de teste, concluir o multipart diretamente pelo `StorageService` e atualizar a linha para `status = 'ready'` no banco (o worker não participa deste spec).

#### 2.1. stream-url-serve-range-206

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-16T17:53:31Z

**Steps:**
  1. GET /videos/:publicId/stream-url com o token do dono
    - expect: status `200` com `url` e `expires_at` em ISO-8601 no futuro
    - expect: o host da `url` é o de `S3_PUBLIC_ENDPOINT`
  2. GET na `url` com header `Range: bytes=0-1023`
    - expect: status `206 Partial Content` com 1024 bytes no corpo

#### 2.2. download-url-forca-anexo-com-nome-original

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-16T17:53:31Z

**Steps:**
  1. GET /videos/:publicId/download-url com o token do dono
    - expect: status `200` com `url` e `expires_at`
  2. GET na `url`
    - expect: status `200` com header `Content-Disposition` contendo `attachment` e `filename*=UTF-8''aula%20%C3%A7%C3%A3o.mp4`
    - expect: o corpo é o arquivo completo enviado

#### 2.3. urls-de-midia-exigem-ready

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-16T17:53:31Z

**Steps:**
  1. Para cada status `draft`, `processing` e `failed`: deixar o vídeo nesse status e chamar GET /videos/:publicId/stream-url
    - expect: status `409` com `error: "VIDEO_NOT_READY"`
  2. Repetir com GET /videos/:publicId/download-url
    - expect: status `409` com `error: "VIDEO_NOT_READY"`

### 3. Propriedade e identificadores inválidos

**Setup:** mesmo do grupo 1, mais um segundo usuário confirmado e autenticado.

#### 3.1. nao-dono-inexistente-e-malformado-retornam-404

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-16T17:53:31Z

**Steps:**
  1. Chamar GET /videos/:publicId, GET /videos/:publicId/stream-url e GET /videos/:publicId/download-url com o token do segundo usuário
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"` nas três rotas
  2. Repetir as três rotas com o token do dono e um `publicId` bem formado inexistente (`AAAAAAAAAAA`)
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
  3. Repetir as três rotas com o token do dono e um `publicId` malformado (`abc`)
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`, não `400`
