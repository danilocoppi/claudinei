#!/usr/bin/env bash
# Run locally. SSH reads the administrator password from the controlling terminal.
set -euo pipefail
host=${1:?Informe o host SSH da VPS}
key=${2:-"$HOME/.ssh/claudinei_tunnel.pub"}
port=${3:-22}
[[ $host =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*$ && $port =~ ^[0-9]+$ ]]
read -r type data _ < "$key"
[[ $type == ssh-ed25519 && $data =~ ^[a-zA-Z0-9+/]+={0,2}$ ]]
ssh-keygen -lf "$key"
ssh -T -p "$port" -o StrictHostKeyChecking=yes -o ClearAllForwardings=yes \
  -o ForwardAgent=no -o ForwardX11=no -o ControlPath=none "root@$host" "bash -s -- $data" < "$(dirname "$0")/remote/account.sh"
