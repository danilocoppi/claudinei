#!/usr/bin/env bash
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
domain=$1
[[ $domain =~ ^[a-z0-9][a-z0-9.-]+$ ]]
conf=/etc/apache2/claudinei-phone.conf
unit=/etc/systemd/system/claudinei-phone.service
hook=/etc/letsencrypt/renewal-hooks/deploy/claudinei-phone
cert=/etc/letsencrypt/live/$domain
for path in "$conf" "$unit" "$hook"; do
  if [[ -e $path || -L $path ]]; then echo "Já existe: $path. Nada alterado."; exit 1; fi
done
for cmd in apache2 certbot ss systemctl openssl curl; do command -v "$cmd" >/dev/null; done
id www-data >/dev/null
for mod in mpm_event authz_core ssl socache_shmcb proxy proxy_http; do
  test -r "/usr/lib/apache2/modules/mod_$mod.so" || { echo "Falta módulo: $mod"; exit 1; }
done
port=''
for candidate in 9443 10443 11443 12443 13443; do
  listeners=$(ss -H -ltn "sport = :$candidate")
  if [[ -z $listeners ]]; then port=$candidate; break; fi
  echo "Porta $candidate ocupada, mantendo o serviço existente."
done
if [[ -z $port ]]; then echo 'Nenhuma porta HTTPS livre na lista. Nada alterado.'; exit 1; fi
echo "Porta HTTPS escolhida: $port"
if [[ ! -f "$cert/fullchain.pem" ]]; then
  if [[ -n $(ss -H -ltn 'sport = :80') ]]; then echo 'Porta 80 em uso. Confira a emissão do certificado.'; exit 1; fi
  certbot certonly --standalone "${@:2}" --cert-name "$domain" -d "$domain"
fi
openssl x509 -in "$cert/fullchain.pem" -noout -checkhost "$domain" -checkend 0
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/phone.conf" <<'APACHE'
ServerRoot "/etc/apache2"
ServerName DOMAIN
Listen PHONE_PORT https
PidFile /run/claudinei-phone/httpd.pid
DefaultRuntimeDir /run/claudinei-phone
ErrorLog /var/log/apache2/claudinei-phone-error.log
LogLevel warn
ServerTokens Prod
ServerSignature Off
TraceEnable Off
LoadModule mpm_event_module /usr/lib/apache2/modules/mod_mpm_event.so
LoadModule authz_core_module /usr/lib/apache2/modules/mod_authz_core.so
LoadModule socache_shmcb_module /usr/lib/apache2/modules/mod_socache_shmcb.so
LoadModule ssl_module /usr/lib/apache2/modules/mod_ssl.so
LoadModule proxy_module /usr/lib/apache2/modules/mod_proxy.so
LoadModule proxy_http_module /usr/lib/apache2/modules/mod_proxy_http.so
User www-data
Group www-data
Timeout 20
SSLSessionCache shmcb:/run/claudinei-phone/ssl(512000)
SSLProtocol all -SSLv3 -TLSv1 -TLSv1.1
<Directory />
    Require all denied
</Directory>
<VirtualHost *:PHONE_PORT>
    ServerName DOMAIN
    SSLEngine on
    SSLCertificateFile /etc/letsencrypt/live/DOMAIN/fullchain.pem
    SSLCertificateKeyFile /etc/letsencrypt/live/DOMAIN/privkey.pem
    ProxyRequests Off
    ProxyPreserveHost On
    ProxyAddHeaders Off
    ProxyPassMatch "^/(remote(?:/check)?|api/remote/phone|assets/[a-zA-Z0-9_.-]+)$" "http://127.0.0.1:19105/$1" retry=0 connectiontimeout=3
    <LocationMatch "^/(remote(?:/check)?|api/remote/phone|assets/[a-zA-Z0-9_.-]+)$">
        Require expr "%{HTTP_HOST} == 'DOMAIN:PHONE_PORT'"
        LimitRequestBody 65536
    </LocationMatch>
</VirtualHost>
APACHE
sed -i "s/PHONE_PORT/$port/g;s/DOMAIN/$domain/g" "$tmp/phone.conf"
cat > "$tmp/phone.service" <<'UNIT'
[Unit]
Description=Claudinei phone HTTPS proxy only
After=network.target

[Service]
Type=simple
RuntimeDirectory=claudinei-phone
ExecStartPre=/usr/sbin/apache2 -t -f /etc/apache2/claudinei-phone.conf
ExecStart=/usr/sbin/apache2 -f /etc/apache2/claudinei-phone.conf -DFOREGROUND
ExecReload=/bin/kill -USR1 $MAINPID
PrivateTmp=yes
NoNewPrivileges=yes

[Install]
WantedBy=multi-user.target
UNIT
cat > "$tmp/renew" <<'HOOK'
#!/bin/sh
if [ "$RENEWED_LINEAGE" = "/etc/letsencrypt/live/DOMAIN" ]; then
  systemctl reload claudinei-phone.service
fi
HOOK
sed -i "s/DOMAIN/$domain/g" "$tmp/renew"
install -d -m 755 /run/claudinei-phone
apache2 -t -f "$tmp/phone.conf"
install -m 644 "$tmp/phone.conf" "$conf"
install -m 644 "$tmp/phone.service" "$unit"
install -D -m 755 "$tmp/renew" "$hook"
systemctl daemon-reload
systemctl enable --now claudinei-phone.service
systemctl is-active claudinei-phone.service
for _ in {1..10}; do
  if curl --noproxy '*' --resolve "$domain:$port:127.0.0.1" --connect-timeout 2 --max-time 4 -sS -o /dev/null "https://$domain:$port/remote/check"; then
    echo "CLAUDINEI_HTTPS_PORT=$port"
    exit 0
  fi
  sleep 0.3
done
echo 'Falha na validação TLS local da VPS.'
exit 1
