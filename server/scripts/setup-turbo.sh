#!/usr/bin/env bash
# Optional Linux backend. The service never runs this installer.
set -euo pipefail
umask 077
base="${CLAUDINEI_SPEECH:-$HOME/.claudinei/speech}"
if [[ $(uname -sm) != 'Linux x86_64' ]] || ! /usr/bin/nvidia-smi -L >/dev/null; then
  echo 'Whisper Turbo requires Linux x86_64 and a CUDA-capable NVIDIA GPU.' >&2
  exit 1
fi
command -v uv >/dev/null || { echo 'Install uv first.' >&2; exit 1; }
mkdir -p "$base"
if [[ -e "$base/turbo" ]]; then
  echo "Already installed in $base/turbo"
  exit 0
fi
stage=$(mktemp -d "$base/.turbo-XXXXXX")
trap 'rm -rf -- "$stage"' EXIT
uv venv --python 3.12 "$stage/env"
python="$stage/env/bin/python"
uv pip install --python "$python" faster-whisper==1.2.1 ctranslate2==4.9.4 \
  nvidia-cudnn-cu12==9.10.2.21 nvidia-cublas-cu12==12.6.4.1
"$python" -I - "$stage" <<'PY'
import os, shutil, sys
from pathlib import Path
from huggingface_hub import hf_hub_download

target = Path(sys.argv[1]) / 'model'
target.mkdir()
for name in ['config.json', 'preprocessor_config.json', 'tokenizer.json', 'vocabulary.json', 'model.bin']:
    source = Path(hf_hub_download('mobiuslabsgmbh/faster-whisper-large-v3-turbo', name,
                  revision='0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf')).resolve()
    try:
        os.link(source, target / name)
    except OSError:
        shutil.copyfile(source, target / name)
PY
mv -T "$stage" "$base/turbo"
trap - EXIT
echo 'Whisper Turbo installed. Select Hybrid or Balanced in Settings → Voice.'
