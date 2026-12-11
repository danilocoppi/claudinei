# Vídeo e áudio no visualizador de arquivos — design curto

Data: 11/12/2026 · Branch: `midia-visualizador` · Aprovado pelo Danilo em 11/12/2026

## Intenção
Os agentes entregam vídeos e áudios (ex.: `docs/demo/video/marketing/en/M00-gancho.mp4`) e o
Danilo quer assisti-los e ouvi-los no Claudinei. Hoje um `.mp4` cai como "binário": "No preview
available" e só Download. Além disso, a alça do painel embutido não muda nada nesse caso, porque
para tudo que não é PDF/HTML ela só muda o teto da altura e o conteúdo curto não cresce.

## Objetivos
- Reconhecer vídeo (`.mp4`, `.webm`, `.mov`, `.m4v`, `.ogv`) e áudio (`.mp3`, `.wav`, `.ogg`,
  `.m4a`, `.aac`, `.flac`, `.opus`).
- Tocar no popup e no painel embutido com o player do navegador (`controls`), sem tocar sozinho
  (`preload="metadata"`, sem `autoplay`).
- Pular para qualquer ponto sem baixar o arquivo inteiro: a rota de conteúdo responde a `Range`
  (206 Partial Content, `Accept-Ranges: bytes`, 416 para faixa inválida).
- Painel embutido: o vídeo ocupa a altura escolhida na alça (como o PDF); o áudio é uma barra
  compacta.
- Formato que o navegador não toca (erro de mídia): "O navegador não toca este formato." + Download.

## Não-objetivos
- Converter formatos, gerar miniaturas, legendas, playlists.
- Editar ou gravar mídia (a rota de escrita recusa, como recusa imagem e PDF).

## Abordagens
- Escolhida: `<video>`/`<audio>` nativos servidos pela rota de conteúdo existente, com suporte a
  `Range`. Descartadas: player de terceiros (peso e dependência sem ganho) e servir pelo
  `@fastify/static` (a rota de conteúdo concentra a regra de escopo e segurança).

## Restrições
- Mesma regra de escopo/acesso da rota de conteúdo (`resolveInScope`).
- Segurança: `X-Content-Type-Options: nosniff`, `Content-Disposition: inline`,
  `Content-Security-Policy: sandbox` (mídia não executa script; o sandbox protege quem abrir a URL
  direto).
- Sem GPU: nada toca sozinho; só metadados até o play.
- Textos de interface nos três idiomas.

## Deixado ao builder
- Tamanho exato do vídeo no popup (ocupar o espaço útil sem rolagem), estilos.
