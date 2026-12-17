---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.5
target_file: test/videos-initiate.e2e-spec.ts
---

# POST /videos — Test Plan

## Application Overview

`POST /videos` inicia o upload de um vídeo: valida `filename`, `size` (1 … 10 GiB) e `content_type` (allowlist de MIME de vídeo), pré-cadastra o vídeo como rascunho no canal do usuário autenticado, abre um upload multipart no storage e devolve o plano de partes com uma URL `UploadPart` assinada por parte. Os bytes do arquivo nunca passam pela API: o cliente envia cada parte direto ao storage. Se a abertura do multipart falhar, o rascunho é apagado e nenhuma linha órfã permanece.

## Test Scenarios

### 1. Iniciar upload e receber o plano de partes

**Setup:** `beforeAll` cria o app com `Test.createTestingModule({ imports: [AppModule] })` e reaplica a configuração global de `main.ts` (`ValidationPipe`, filtros de exceção); `beforeEach` executa `cleanAllTables`, limpa o prefixo `videos/` do bucket de teste e cria um usuário confirmado e autenticado (access token via fluxo de auth). Ambiente de teste: bucket dedicado, `S3_PUBLIC_ENDPOINT=http://minio:9000`, `UPLOAD_PART_SIZE=5242880`.

#### 1.1. iniciar-upload-retorna-plano-de-partes

**Covers AC:** #1, #2, #7
**Source:** auto
**Last sync:** 2026-12-16T17:53:31Z

**Steps:**
  1. POST /videos com `Authorization: Bearer <token>` e body `{ "filename": "aula.mp4", "size": 12582912, "content_type": "video/mp4" }`
    - expect: status `201`
    - expect: body com `public_id` de 11 caracteres base64url, `status: "draft"`, `part_size: 5242880`, `part_count: 3` e `parts` com 3 itens `{ part_number, url }` numerados de 1 a 3
  2. Consultar a tabela `videos` pelo `public_id` retornado
    - expect: uma linha com `status = 'draft'`, `title = 'aula'`, `original_filename = 'aula.mp4'`, `size_bytes = 12582912`, `mime_type = 'video/mp4'`, `upload_id` preenchido e `channel_id` igual ao canal do usuário
  3. PUT do conteúdo de cada parte (5 MiB, 5 MiB, 2 MiB) na `url` correspondente
    - expect: o storage responde `200` em cada parte

#### 1.2. falha-no-storage-compensa-o-rascunho

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-16T17:53:31Z

**Steps:**
  1. Recriar o app com `overrideProvider(StorageService)` fazendo `createMultipartUpload` rejeitar
    - expect: o app sobe normalmente
  2. POST /videos com body válido e token
    - expect: status `500`
  3. Contar as linhas em `videos`
    - expect: zero linhas — o rascunho foi apagado na compensação

### 2. Validação do corpo da requisição

**Setup:** mesmo do grupo 1.

#### 2.1. corpo-invalido-retorna-400

**Covers AC:** #3, #4
**Source:** auto
**Last sync:** 2026-12-16T17:53:31Z

**Steps:**
  1. POST /videos com `size: 10737418241` e os demais campos válidos
    - expect: status `400` com `error: "VALIDATION_ERROR"`
  2. POST /videos com `content_type: "image/png"` e os demais campos válidos
    - expect: status `400` com `error: "VALIDATION_ERROR"`
  3. Contar as linhas em `videos`
    - expect: zero linhas — nenhum rascunho criado

### 3. Autenticação

**Setup:** mesmo do grupo 1, sem token.

#### 3.1. sem-token-retorna-401

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-16T17:53:31Z

**Steps:**
  1. POST /videos com body válido e sem header `Authorization`
    - expect: status `401`
    - expect: nenhuma linha criada em `videos`
