#!/usr/bin/env bash
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
[[ ${1:-} =~ ^[a-zA-Z0-9+/]+={0,2}$ ]]
test -r /etc/ssh/ssh_host_ed25519_key.pub
user=claudinei-tunnel
home=/home/$user
file=/etc/ssh/sshd_config
marker='# Claudinei dedicated reverse tunnel'
[[ $EUID == 0 && -f $file && -x /usr/sbin/nologin ]]
for cmd in sshd ssh-keygen useradd systemctl ss; do command -v "$cmd" >/dev/null; done
if systemctl is-active --quiet ssh.service; then service=ssh.service
elif systemctl is-active --quiet sshd.service; then service=sshd.service
else echo 'SSH fora do systemd. Nenhuma alteração.' >&2; exit 1; fi
if getent passwd "$user" >/dev/null || [[ -e $home || -L $home ]] || grep -Fq "$marker" "$file"; then
  echo 'Conta, pasta ou configuração existente. Confira antes de continuar.' >&2
  exit 1
fi
if [[ -n $(ss -H -ltn 'sport = :19105') ]]; then
  echo 'Porta 19105 em uso. Nenhuma alteração.' >&2
  exit 1
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
printf 'ssh-ed25519 %s claudinei-tunnel\n' "$1" > "$work/key"
ssh-keygen -lf "$work/key"
cat > "$work/block" <<'BLOCK'

# Claudinei dedicated reverse tunnel
Match User claudinei-tunnel
    AuthenticationMethods publickey
    PubkeyAuthentication yes
    AuthorizedKeysFile .ssh/authorized_keys
    AllowTcpForwarding remote
    PermitListen 127.0.0.1:19105
    GatewayPorts no
    AllowStreamLocalForwarding no
    AllowAgentForwarding no
    PermitTunnel no
    X11Forwarding no
    PermitTTY no
    MaxSessions 0
Match all
BLOCK
cat "$file" "$work/block" > "$work/sshd_config"
/usr/sbin/sshd -t -f "$work/sshd_config"
/usr/sbin/sshd -T -f "$work/sshd_config" -C "user=$user,host=localhost,addr=127.0.0.1" > "$work/effective"
for rule in 'maxsessions 0' 'allowtcpforwarding remote' 'gatewayports no' 'permitlisten 127.0.0.1:19105' 'authenticationmethods publickey' 'disableforwarding no'; do
  grep -Fxq "$rule" "$work/effective" || { echo "Regra SSH incompatível: $rule" >&2; exit 1; }
done
useradd --create-home --user-group --home-dir "$home" --shell /usr/sbin/nologin "$user"
install -d -m 700 -o "$user" -g "$user" "$home/.ssh"
printf 'restrict,port-forwarding,permitlisten="127.0.0.1:19105" ' > "$work/authorized_keys"
cat "$work/key" >> "$work/authorized_keys"
install -m 600 -o "$user" -g "$user" "$work/authorized_keys" "$home/.ssh/authorized_keys"
cat "$work/block" >> "$file"
/usr/sbin/sshd -t
systemctl reload "$service"
echo 'Conta do túnel configurada. Nenhum túnel foi aberto.'
for cmd in nginx caddy apache2 httpd certbot docker; do command -v "$cmd" || true; done
ss -H -ltnp '( sport = :80 or sport = :443 )'
echo 'SSH host public key / Chave pública da VPS'
cut -d' ' -f1,2 /etc/ssh/ssh_host_ed25519_key.pub
