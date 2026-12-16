---
subproject: backend
runner: jest+supertest
scope: phase-03-videos
si: SI-03.7
target_file: test/videos-cancel.e2e-spec.ts
---

# DELETE /videos/:publicId/upload — Test Plan

## Application Overview

`DELETE /videos/:publicId/upload` permite ao dono descartar um upload abandonado ou indesejado enquanto o vídeo está em `draft`: aborta o multipart no storage, apaga todos os objetos sob `videos/{id}/` e remove a linha do rascunho. Fora de `draft` a operação é recusada com `409`, e para quem não é dono o vídeo responde como inexistente.

## Test Scenarios

### 1. Cancelar um upload em rascunho

**Setup:** `beforeAll` cria o app com `Test.createTestingModule({ imports: [AppModule] })` e reaplica a configuração global de `main.ts`; `beforeEach` executa `cleanAllTables`, limpa o prefixo `videos/` do bucket de teste, cria um usuário confirmado e autenticado e inicia um upload via `POST /videos` (`size: 12582912` → 3 partes de teste).

#### 1.1. cancelar-rascunho-remove-tudo

**Covers AC:** #1
**Source:** auto
**Last sync:** 2026-12-16T17:53:31Z

**Steps:**
  1. PUT das partes 1 e 2 nas URLs recebidas
    - expect: o storage responde `200` em cada parte
  2. DELETE /videos/:publicId/upload com o token do dono
    - expect: status `204` sem corpo
  3. Consultar o banco e o bucket
    - expect: a linha deixa de existir em `videos`
    - expect: não há objetos sob `videos/{id}/`

#### 1.2. url-de-parte-antiga-falha-apos-cancelar

**Covers AC:** #2
**Source:** auto
**Last sync:** 2026-12-16T17:53:31Z

**Steps:**
  1. DELETE /videos/:publicId/upload com o token do dono
    - expect: status `204`
  2. PUT do conteúdo da parte 3 na URL emitida antes do cancelamento
    - expect: o storage responde com erro (`404 NoSuchUpload`), porque o multipart foi abortado

### 2. Status e propriedade

**Setup:** mesmo do grupo 1, mais um segundo usuário confirmado e autenticado.

#### 2.1. fora-de-draft-retorna-409

**Covers AC:** #3
**Source:** auto
**Last sync:** 2026-12-16T17:53:31Z

**Steps:**
  1. Para cada status `processing`, `ready` e `failed`: atualizar o vídeo no banco e chamar DELETE /videos/:publicId/upload com o token do dono
    - expect: status `409` com `error: "INVALID_VIDEO_STATUS"`
    - expect: a linha do vídeo continua existindo, com o mesmo status

#### 2.2. nao-dono-retorna-404

**Covers AC:** #4
**Source:** auto
**Last sync:** 2026-12-16T17:53:31Z

**Steps:**
  1. DELETE /videos/:publicId/upload com o token do segundo usuário
    - expect: status `404` com `error: "VIDEO_NOT_FOUND"`
    - expect: o vídeo continua em `draft` e o multipart segue aberto (a parte 3 ainda aceita `PUT`)
