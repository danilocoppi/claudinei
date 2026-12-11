# Vídeo e áudio no visualizador — plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** Tocar vídeo e áudio dos arquivos do projeto no popup e no painel embutido, com pulo para qualquer ponto.

**Architecture:** O servidor ganha os tipos `video` e `audio` e responde a `Range` na rota de conteúdo; o web ganha os mesmos tipos e renderiza `<video>`/`<audio>` nativos no `FileBody`.

**Tech Stack:** Fastify + vitest (server, Node 24); React + vitest/testing-library (web).

**Spec:** `docs/superpowers/specs/2026-12-11-video-audio-visualizador-design.md`

## Global Constraints
- Extensões de vídeo: `.mp4`, `.webm`, `.mov`, `.m4v`, `.ogv`. Áudio: `.mp3`, `.wav`, `.ogg`, `.m4a`, `.aac`, `.flac`, `.opus`.
- MIME: mp4/m4v `video/mp4`, webm `video/webm`, mov `video/quicktime`, ogv `video/ogg`; mp3 `audio/mpeg`, wav `audio/wav`, ogg `audio/ogg`, m4a `audio/mp4`, aac `audio/aac`, flac `audio/flac`, opus `audio/ogg`.
- Cabeçalhos da mídia: `X-Content-Type-Options: nosniff`, `Content-Disposition: inline; filename="…"`, `Content-Security-Policy: sandbox`, `Accept-Ranges: bytes`.
- `preload="metadata"`, `controls`, sem `autoplay`. Texto de erro (pt-BR): "O navegador não toca este formato."
- Servidor: `PATH=/usr/local/n/versions/node/24.15.0/bin:$PATH`. Nunca reiniciar o serviço.

## Review Focus
1. `Range: bytes=100-` (sem fim) e `bytes=-500` (sufixo) → 206 com os bytes certos e `Content-Range` correto. (Task 1)
2. `Range` fora do arquivo (`bytes=999999999-`) → 416 com `Content-Range: bytes */<tamanho>`. (Task 1)
3. Pedido sem `Range` → 200 com o arquivo inteiro e `Accept-Ranges: bytes`. (Task 1)
4. `.mkv` continua binário (Download), e `.mov` que o navegador não decodifica mostra o texto de erro. (Task 2)
5. Painel embutido com vídeo: a altura vem da alça (style `height`), não `maxHeight`. (Task 2)

---

### Task 1: Servidor — tipos e Range

**Files:** Modify `server/src/files/scope.ts` (FileKind + kindOf), `server/src/routes/files.ts` (rota de conteúdo e rota de escrita). Test: `server/test/files-media.test.ts`.

**Interfaces:** Produces `FileKind` com `'video' | 'audio'`; `GET /api/files/content` serve mídia com Range.

- [ ] **Step 1: Testes que falham** (no molde dos testes existentes da rota de conteúdo, procurar em `server/test/` por `/api/files/content`): `kindOf('a.MP4')==='video'`, `kindOf('a.flac')==='audio'`, `kindOf('a.mkv')==='binary'`; GET sem Range → 200, corpo inteiro, `content-type: video/mp4`, `accept-ranges: bytes`, `content-disposition` começando com `inline`, `content-security-policy: sandbox`; `Range: bytes=2-5` → 206, corpo = bytes 2..5, `content-range: bytes 2-5/<n>`, `content-length: 4`; `bytes=100-` e `bytes=-3` → 206 corretos; `bytes=999999-` → 416 com `content-range: bytes */<n>`; Range malformado (`bytes=abc`) → 200 inteiro; POST /api/files/write num `.mp4` → 415.
- [ ] **Step 2:** Rodar → FAIL. **Step 3:** Implementar (só uma faixa; múltiplas faixas → responde 200 inteiro). **Step 4:** PASS + tsc do server + `test/files*.test.ts`.
- [ ] **Step 5:** Commit `feat: rota de conteúdo serve vídeo e áudio com Range`.

### Task 2: Web — tipos, player e painel

**Files:** Modify `web/src/files.ts` (FileKind + kindOfPath + extensões), `web/src/components/FileViewerModal.tsx` (`FileBody`), `web/src/components/InlineFileView.tsx` (vídeo é "embutido"), `web/src/styles.css`, i18n (`fileViewer.unsupportedMedia`). Test: `web/src/test/file-media.test.tsx`.

- [ ] **Step 1: Testes que falham:** `kindOfPath` para as extensões da lista (maiúsculas também) e `.mkv` → `'binary'`; `FileBody` vídeo → `<video controls preload="metadata">` com `src` = url e sem `autoplay`; áudio → `<audio controls preload="metadata">`; evento `error` no `<video>` → texto "O navegador não toca este formato." e link de Download; `InlineFileView` com vídeo → `style.height` definido e sem `maxHeight`; com áudio → `maxHeight` (barra compacta).
- [ ] **Step 2:** FAIL. **Step 3:** Implementar; no popup o vídeo usa `max-width:100%` e `max-height` do espaço útil; no painel, `flex:1; min-height:0; object-fit: contain`. **Step 4:** PASS + `src/test/i18n.test.tsx` + testes do visualizador (`src/test/*file*`).
- [ ] **Step 5:** Commit `feat: visualizador toca vídeo e áudio`.
