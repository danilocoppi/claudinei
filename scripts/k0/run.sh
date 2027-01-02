#!/usr/bin/env bash
# Linux, Node 24, bubblewrap e strace. Não há caminho alternativo sem isolamento.
set -euo pipefail
cd "$(dirname "$0")/../.."
if [[ -n "$(ss -H -ltn 'sport = :9198')" ]]; then echo '9198 ocupada' >&2; exit 1; fi
kimi=$(command -v kimi)
oc=$(command -v opencode)
node=$(command -v node)
d=$(mktemp -d /tmp/k0.XXXXXXXX)
trap 'rm -rf -- "$d"' EXIT
mkdir -p "$d"/{home/{cfg/opencode,data,state,cache,kimi},project,tmp}
cp scripts/k0/{channels,hermes,parent}.mjs scripts/k0-model.mjs "$d/"
cp scripts/k0/config.toml "$d/home/kimi/"
cp scripts/k0/opencode.json "$d/home/cfg/opencode/"
# A prova histórica continua usando exatamente os adaptadores analisados.
# O produto não inclui os canais antigos. Gerar o controle em outra pasta.
mkdir "$d/baseline"
git archive 869095a server/src server/test/legacy-kimi.ts shared scripts/k0/legacy.mjs scripts/k0-model.mjs | tar -x -C "$d/baseline"
NODE_PATH="$PWD/node_modules:$PWD/server/node_modules" node_modules/.bin/esbuild "$d/baseline/scripts/k0/legacy.mjs" --bundle --platform=node --format=cjs \
  --define:import.meta.main=false --outfile="$d/legacy.cjs"
rm -rf -- "$d/baseline"
box(){
  env -i PATH=/tools:/usr/bin:/bin LANG=C.UTF-8 HOME=/k/home TMPDIR=/k/tmp \
    XDG_CONFIG_HOME=/k/home/cfg XDG_DATA_HOME=/k/home/data XDG_CACHE_HOME=/k/home/cache \
    XDG_STATE_HOME=/k/home/state KIMI_CODE_HOME=/k/home/kimi KIMI_CODE_NO_AUTO_UPDATE=1 \
    DO_NOT_TRACK=1 OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_DISABLE_DEFAULT_PLUGINS=1 \
    OPENCODE_DISABLE_MODELS_FETCH=1 OPENCODE_DISABLE_SHARE=1 OPENCODE_DISABLE_LSP_DOWNLOAD=1 \
    OPENCODE_DISABLE_EXTERNAL_SKILLS=1 OPENCODE_DISABLE_CLAUDE_CODE=1 OPENCODE_DISABLE_PROJECT_CONFIG=1 \
    bwrap --unshare-all --die-with-parent --ro-bind /usr /usr --symlink usr/lib /lib \
      --symlink usr/lib64 /lib64 --symlink usr/bin /bin --ro-bind /etc /etc \
      --ro-bind "$kimi" /tools/kimi --ro-bind "$oc" /tools/opencode --ro-bind "$node" /tools/node \
      --proc /proc --dev /dev --bind "$d" /k --tmpfs /tmp --chdir /k/project \
      -- strace -D -f -qq -e trace=connect,sendto,sendmsg -o "/k/$1.net" "${@:2}"
}
box versions sh -c 'kimi --version && opencode --version' >"$d/versions.txt"
cat "$d/versions.txt" >&2
for mode in kp run kacp oacp serve kw; do
  box "$mode" node /k/channels.mjs "$mode" >&2
done
box parent node /k/parent.mjs >"$d/parent.jsonl"
box legacy node /k/legacy.cjs >"$d/legacy.jsonl"
# Não imprimir cargas nem cabeçalhos. Só o endereço, caso apareça uma tentativa externa.
grep -hoE 'inet_addr\("[^"]+"\)|inet_pton\(AF_INET6, "[^"]+"' "$d"/*.net | grep -vE '"(127.0.0.1|::1)"' | sort -u >&2 || true
node scripts/k0/clean.mjs "$d"

# As versões atuais têm de passar no servidor completo com as duas CLIs.
bash scripts/k0/k2.sh k1 >&2
bash scripts/k0/k2.sh k2 >&2
