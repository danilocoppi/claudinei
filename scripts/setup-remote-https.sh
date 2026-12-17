#!/usr/bin/env bash
# Run on the workstation. Create a separate Apache instance on the VPS.
set -euo pipefail
host=${1:?Informe o host SSH}
domain=${2:?Informe o nome DNS para HTTPS}
[[ $host =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ && $domain =~ ^[a-z0-9][a-z0-9.-]+$ ]]
local_conf=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/claudinei.service.d/remote-vps.conf
if [[ ! -f $local_conf || -L $local_conf ]] || ! grep -Fxq "Environment=CLAUDINEI_REMOTE_SSH=claudinei-tunnel@$host" "$local_conf" ||
   ! grep -Fq "Environment=CLAUDINEI_REMOTE_ORIGIN=https://$domain:" "$local_conf"; then
  echo "Confira a configuração local em $local_conf"; exit 1
fi
log=$(mktemp)
trap 'rm -f "$log"' EXIT
ssh -T -o StrictHostKeyChecking=yes -o ClearAllForwardings=yes -o ForwardAgent=no \
  -o ForwardX11=no -o ControlPath=none "root@$host" "bash -s -- $domain --non-interactive" < "$(dirname "$0")/remote/https.sh" | tee "$log"
port=$(sed -n 's/^CLAUDINEI_HTTPS_PORT=//p' "$log")
case "$port" in
  9443|10443|11443|12443|13443) ;;
  *) echo 'A VPS não confirmou a porta. Configuração local preservada.'; exit 1 ;;
esac
origin="https://$domain:$port"
sed -i "s|^Environment=CLAUDINEI_REMOTE_ORIGIN=.*|Environment=CLAUDINEI_REMOTE_ORIGIN=$origin|" "$local_conf"
systemctl --user daemon-reload
echo "Endereço configurado: $origin/remote. Nenhum túnel aberto e nenhum reinício do Claudinei."
if ! curl --noproxy '*' -sS --connect-timeout 5 --max-time 8 -o /dev/null "$origin/remote/check"; then
  echo "HTTPS externo ainda não confirmado. Verifique DNS e firewall TCP $port."
else
  echo 'HTTPS externo confirmado. Com o túnel desligado, HTTP 503 é esperado.'
fi
