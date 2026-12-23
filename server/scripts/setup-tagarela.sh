#!/usr/bin/env bash
# Parakeet TDT TAGARELA v2 (pt-BR), ONNX INT8. Install explicitly as the service user.
set -euo pipefail
umask 077
base="${CLAUDINEI_SPEECH:-$HOME/.claudinei/speech}"
target="$base/tagarela-v2"
revision=2d1480965d6aad9047be5b2baf97dcb486f33e2e
url="https://huggingface.co/alefiury/parakeet-tdt-tagarela-v2-onnx/resolve/$revision"
verify() {
  (cd "$1/model" && sha256sum -c - <<'SHA'
6a2577a06b9de8dc201d08722d2fe8b27c5ba13cd5386ed3cf1edaa8807e7102  config.json
ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d  vocab.txt
a9fde1486ebfcc08f328d75ad4610c67835fea58c73ba57e3209a6f6cf019e9f  nemo128.onnx
e482533d2cf4529358b370fd3ea91b5da180d7a17c036aee57132af3e88c8811  decoder_joint-model.int8.onnx
f60d2ae818e51b39ad3b8a06fe0bc045874b84a91f2b721adb3e8a1f1aad187d  encoder-model.int8.onnx
SHA
  )
  "$1/env/bin/python" -I - "$1/model" <<'PY'
import sys, onnx_asr, onnxruntime as rt
options = rt.SessionOptions()
options.intra_op_num_threads = 2
onnx_asr.load_model('nemo-conformer-tdt', sys.argv[1], quantization='int8',
                    sess_options=options, providers=['CPUExecutionProvider'])
PY
}
if [[ -e "$target" ]]; then
  verify "$target"
  echo "TAGARELA v2 already installed in $target"
  exit 0
fi
for tool in uv curl sha256sum; do
  command -v "$tool" >/dev/null || { echo "Install $tool first." >&2; exit 1; }
done
mkdir -p "$base"
stage=$(mktemp -d "$base/.tagarela-v2-XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
uv venv --relocatable --python 3.12 "$stage/env"
uv pip install --python "$stage/env/bin/python" --only-binary=:all: \
  onnx-asr==0.13.0 onnxruntime==1.32.0 numpy==2.5.5
mkdir "$stage/model"
for file in config.json vocab.txt nemo128.onnx decoder_joint-model.int8.onnx encoder-model.int8.onnx; do
  curl -fsSL --retry 3 --connect-timeout 15 --proto '=https' "$url/$file" -o "$stage/model/$file"
done
verify "$stage"
mv -T "$stage" "$target"
trap - EXIT
echo 'TAGARELA v2 installed. Check Settings → Voice.'
