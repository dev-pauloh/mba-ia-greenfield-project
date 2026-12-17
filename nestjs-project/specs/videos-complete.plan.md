---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.6
target_file: test/videos-complete.e2e-spec.ts
---

# POST /videos/:publicId/complete — Test Plan

## Application Overview

`POST /videos/:publicId/complete` fecha o upload multipart de um rascunho: confere no servidor (`ListParts`) se as partes enviadas batem com o plano de partes, conclui o multipart, verifica com `HeadObject` se o tamanho final é o declarado, move o vídeo de `draft` para `processing` com escrita condicional e enfileira `video.process` com `jobId` igual ao id interno do vídeo. Chamadas repetidas com o vídeo em `processing` só reenfileiram (deduplicadas pelo `jobId`). O endpoint é restrito ao dono: para qualquer outro usuário o vídeo responde como inexistente.

## Test Scenarios

### 1. Concluir upload e disparar o processamento

**Setup:** `beforeAll` cria o app com `Test.createTestingModule({ imports: [AppModule] })` e reaplica a configuração global de `main.ts`; `beforeEach` executa `cleanAllTables`, limpa o prefixo `videos/` do bucket de teste, esvazia a fila `video-processing` sob o `QUEUE_PREFIX` de teste (`obliterate`), cria um usuário confirmado e autenticado e inicia um upload via `POST /videos` (`size: 12582912`, `part_size` de teste 5 MiB → 3 partes). O serviço `video-worker` do Compose não consome o prefixo de teste.

#### 1.1. concluir-upload-enfileira-processamento

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-16T17:53:31Z

**Steps:**
  1. PUT das 3 partes nas URLs recebidas
    - expect: o storage responde `200` em cada parte
  2. POST /videos/:publicId/complete com o token do dono
    - expect: status `202` com body `{ "public_id": "<publicId>", "status": "processing" }`
  3. Consultar o vídeo no banco e a fila de teste
    - expect: `status = 'processing'` na linha
    - expect: a fila `video-processing` tem um job `video.process` com id igual ao `id` interno do vídeo e payload `{ "videoId": "<id>" }`

#### 1.2. conclusao-repetida-e-idempotente

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-16T17:53:31Z

**Steps:**
  1. Enviar as 3 partes e chamar POST /videos/:publicId/complete
    - expect: status `202`
  2. Chamar POST /videos/:publicId/complete de novo
    - expect: status `202` com `status: "processing"`
    - expect: a fila continua com um único job para o vídeo

### 2. Upload incompleto ou divergente

**Setup:** mesmo do grupo 1.

#### 2.1. parte-faltando-retorna-409-e-permite-retomar

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-16T17:53:31Z

**Steps:**
  1. Enviar só as partes 1 e 2 e chamar POST /videos/:publicId/complete
    - expect: status `409` com `error: "UPLOAD_INCOMPLETE"`
    - expect: o vídeo continua com `status = 'draft'` e nenhum job foi enfileirado
  2. Enviar a parte 3 e chamar POST /videos/:publicId/complete de novo
    - expect: status `202` com `status: "processing"`

#### 2.2. tamanho-final-divergente-apaga-objeto-e-rascunho

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-16T17:53:31Z

**Steps:**
  1. Recriar o app com `overrideProvider(StorageService)` delegando ao serviço real, exceto `headObject`, que retorna um tamanho diferente do declarado
    - expect: o app sobe normalmente
  2. Iniciar um upload, enviar todas as partes e chamar POST /videos/:publicId/complete
    - expect: status `409` com `error: "UPLOAD_INCOMPLETE"`
  3. Consultar o banco e o bucket
    - expect: a linha do vídeo deixa de existir em `videos`
    - expect: não há objetos sob `videos/{id}/`
    - expect: nenhum job foi enfileirado

### 3. Status e propriedade

**Setup:** mesmo do grupo 1, mais um segundo usuário confirmado e autenticado.

#### 3.1. status-terminal-retorna-409

**Covers AC:** #5
**Source:** auto
**Last sync:** 2026-12-16T17:53:31Z

**Steps:**
  1. Atualizar o vídeo no banco para `status = 'ready'` e chamar POST /videos/:publicId/complete
    - expect: status `409` com `error: "INVALID_VIDEO_STATUS"`
  2. Atualizar o vídeo para `status = 'failed'` e chamar de novo
    - expect: status `409` com `error: "INVALID_VIDEO_STATUS"`

#### 3.2. nao-dono-e-inexistente-retornam-404

**Covers AC:** #6
**Source:** auto
**Last sync:** 2026-12-16T17:53:31Z

**Steps:**
  1. POST /videos/:publicId/complete com o token do segundo usuário
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
    - expect: o vídeo continua em `draft`
  2. POST /videos/AAAAAAAAAAA/complete (publicId bem formado e inexistente) com o token do dono
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`, mesmo corpo do passo 1
