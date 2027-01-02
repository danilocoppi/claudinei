#!/usr/bin/env bash
# Ensaio do adaptador e da tela. Não há caminho alternativo fora da caixa.
set -euo pipefail
cd "$(dirname "$0")/../.."
test -z "$(ss -H -ltn 'sport = :9198')" || { echo '9198 ocupada' >&2; exit 1; }
kimi=$(command -v kimi)
oc=$(command -v opencode)
mode=${1:-k2}
[[ "$mode" == k1 || "$mode" == k2 ]] || exit 1
node=$(command -v node)
chrome=${K2_CHROME:-$(node -p "require('playwright-core').chromium.executablePath()")}
test -x "$chrome" || { echo 'Chromium não encontrado ou sem permissão de execução. Defina K2_CHROME.' >&2; exit 1; }
d=$(mktemp -d /tmp/k2.XXXXXXXX)
trap 'rm -rf -- "$d"' EXIT
mkdir -p "$d"/{home/{cfg,data,state,cache,kimi},project,tmp,app/{server,web}}
cp scripts/k0-model.mjs scripts/k0/hermes.mjs scripts/m5/codex.mjs "$d/"
mkdir -p "$d/home/cfg/opencode"
cp scripts/k0/opencode.json "$d/home/cfg/opencode/"
cp scripts/k0/config.toml "$d/home/kimi/"
cp -r server/src server/hermes server/package.json scripts/k0/{k1,k2}.mjs "$d/app/server/"
cp -r shared package.json "$d/app/"
printf '#!/bin/sh\nexec /tools/node /k/codex.mjs "$@"\n' > "$d/codex"
chmod +x "$d/codex"
(cd web && ../node_modules/.bin/vite build --outDir "$d/app/web/dist" > "$d/build.log")
box(){
  env -i PATH=/tools:/usr/bin:/bin LANG=C.UTF-8 HOME=/k/home TMPDIR=/k/tmp \
    XDG_CONFIG_HOME=/k/home/cfg XDG_DATA_HOME=/k/home/data XDG_CACHE_HOME=/k/home/cache \
    XDG_STATE_HOME=/k/home/state KIMI_CODE_HOME=/k/home/kimi KIMI_CODE_NO_AUTO_UPDATE=1 \
    DO_NOT_TRACK=1 OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_DISABLE_DEFAULT_PLUGINS=1 \
    OPENCODE_DISABLE_MODELS_FETCH=1 OPENCODE_DISABLE_SHARE=1 OPENCODE_DISABLE_LSP_DOWNLOAD=1 \
    OPENCODE_DISABLE_EXTERNAL_SKILLS=1 OPENCODE_DISABLE_CLAUDE_CODE=1 OPENCODE_DISABLE_PROJECT_CONFIG=1 \
    bwrap --unshare-all --die-with-parent --ro-bind /usr /usr --symlink usr/lib /lib \
      --symlink usr/lib64 /lib64 --symlink usr/bin /bin --ro-bind /etc /etc \
      --ro-bind "$oc" /tools/opencode --ro-bind "$kimi" /tools/kimi --ro-bind "$node" /tools/node \
      --proc /proc --dev /dev --bind "$d" /k --tmpfs /tmp --chdir /k/project \
      --ro-bind "$(readlink -f node_modules)" /k/app/node_modules --ro-bind "$(readlink -f server/node_modules)" /k/app/server/node_modules --ro-bind "$(dirname "$chrome")" /chrome \
      -- strace -D -f -qq -e trace=connect,sendto,sendmsg -o "/k/$1.net" "${@:2}"
}
box "$mode" bash -c 'cd /k/app/server; exec node --import tsx "$2.mjs" "$1" "$3"' _ "/chrome/$(basename "$chrome")" "$mode" "${2:-0}"
grep -hoE 'inet_addr\("[^"]+"\)|inet_pton\(AF_INET6, "[^"]+"' "$d"/*.net | grep -vE '"(127.0.0.1|::1)"' | sort -u >&2 || true
out=$(mktemp -d /tmp/$mode-telas.XXXXXXXX)
cp "$d"/{390,1280}.png "$out/"
echo "$out"
