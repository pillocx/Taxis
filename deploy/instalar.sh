#!/usr/bin/env bash
# Instala o actualiza Cerca en un servidor Ubuntu 24.04 (por ejemplo, un
# droplet de DigitalOcean). Se ejecuta como root desde la carpeta del código:
#
#   sudo bash deploy/instalar.sh
#
# Variables opcionales (solo se usan la primera vez):
#   DOMINIO        Dominio ya apuntado al servidor. Sin él se usa <ip>.sslip.io.
#   ADMIN_EMAIL    Correo de la cuenta administradora de la central.
#   ADMIN_PASSWORD Contraseña inicial de esa cuenta (mínimo 10 caracteres).
#
# Volver a ejecutarlo actualiza el código y conserva datos y configuración.
set -euo pipefail

ORIGEN="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP=/opt/cerca
DATOS=/var/lib/cerca
CONFIG=/etc/cerca/cerca.env

[ "$(id -u)" -eq 0 ] || { echo "Ejecuta como root: sudo bash deploy/instalar.sh"; exit 1; }
[ -f "$ORIGEN/server.mjs" ] || { echo "No encuentro server.mjs en $ORIGEN"; exit 1; }
paso() { printf '\n\033[1m==> %s\033[0m\n' "$1"; }

paso "Paquetes del sistema"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q curl ca-certificates gnupg ufw rsync unattended-upgrades debian-keyring debian-archive-keyring apt-transport-https

if ! swapon --show | grep -q .; then
  paso "Memoria de intercambio (1 GB)"
  fallocate -l 1G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q '/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 24 ]; then
  paso "Node.js 24"
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y -q nodejs
fi

if ! command -v caddy >/dev/null; then
  paso "Caddy (HTTPS automático)"
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q
  apt-get install -y -q caddy
fi

paso "Usuario y carpetas"
id cerca >/dev/null 2>&1 || useradd --system --home "$DATOS" --shell /usr/sbin/nologin cerca
install -d -o cerca -g cerca -m 700 "$DATOS" "$DATOS/respaldos"
install -d -m 755 "$APP" /etc/cerca

paso "Código de la aplicación"
rsync -a --delete --exclude .git --exclude android --exclude test --exclude docs \
  --exclude .data --exclude node_modules --exclude '.env*' "$ORIGEN/" "$APP/"
chown -R root:root "$APP"

if [ ! -f "$CONFIG" ]; then
  paso "Configuración inicial"
  IP="$(curl -fsS4 https://api.ipify.org || hostname -I | awk '{print $1}')"
  DOMINIO="${DOMINIO:-${IP//./-}.sslip.io}"
  umask 077
  cat > "$CONFIG" <<CONF
NODE_ENV=production
HOST=127.0.0.1
PORT=3000
TRUST_PROXY=1
PUBLIC_ORIGIN=https://$DOMINIO
DATABASE_PATH=$DATOS/cerca.sqlite
DOCUMENTS_PATH=$DATOS/documentos
CITY_NAME=Pachuca
MAP_CENTER=20.12,-98.74
TIME_ZONE=America/Mexico_City
REQUIRE_DOCUMENTS=1
STATE_EMBLEM=0
LEGAL_NAME=
SUPPORT_PHONE=
SUPPORT_EMAIL=
WHATSAPP_TOKEN=
WHATSAPP_PHONE_NUMBER_ID=
WHATSAPP_TEMPLATE=codigo_verificacion
MERCADOPAGO_ACCESS_TOKEN=
CONF
  chmod 600 "$CONFIG"
  echo "Configuración en $CONFIG (dominio: $DOMINIO)"
fi
DOMINIO="$(sed -n 's#^PUBLIC_ORIGIN=https://##p' "$CONFIG")"

paso "Servicio del sistema"
cat > /etc/systemd/system/cerca.service <<UNIT
[Unit]
Description=Cerca, plataforma de taxis
After=network-online.target
Wants=network-online.target

[Service]
User=cerca
Group=cerca
WorkingDirectory=$APP
EnvironmentFile=$CONFIG
ExecStart=/usr/bin/node --no-warnings server.mjs
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$DATOS
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable cerca >/dev/null
systemctl restart cerca

paso "HTTPS con Caddy ($DOMINIO)"
cat > /etc/caddy/Caddyfile <<CADDY
$DOMINIO {
	encode gzip
	reverse_proxy 127.0.0.1:3000
}
CADDY
systemctl reload caddy || systemctl restart caddy

paso "Firewall"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null

paso "Respaldo diario (se conservan 14 días)"
cat > /etc/cron.d/cerca-respaldo <<CRON
SHELL=/bin/bash
30 3 * * * cerca cd $APP && DATABASE_PATH=$DATOS/cerca.sqlite DOCUMENTS_PATH=$DATOS/documentos /usr/bin/node --no-warnings scripts/backup.mjs $DATOS/respaldos >/dev/null && find $DATOS/respaldos -mindepth 1 -maxdepth 1 -mtime +14 -exec rm -rf {} +
CRON
chmod 644 /etc/cron.d/cerca-respaldo

paso "Comprobando el servidor"
for _ in $(seq 1 20); do
  curl -fsS http://127.0.0.1:3000/health >/dev/null 2>&1 && break
  sleep 1
done
curl -fsS http://127.0.0.1:3000/health || { journalctl -u cerca -n 40 --no-pager; exit 1; }
echo

if [ -n "${ADMIN_EMAIL:-}" ] && [ -n "${ADMIN_PASSWORD:-}" ]; then
  paso "Cuenta administradora"
  (cd "$APP" && runuser -u cerca -- env ADMIN_EMAIL="$ADMIN_EMAIL" ADMIN_PASSWORD="$ADMIN_PASSWORD" \
    DATABASE_PATH="$DATOS/cerca.sqlite" DOCUMENTS_PATH="$DATOS/documentos" /usr/bin/node --no-warnings backend/admin.mjs) \
    || echo "La cuenta ya existía o la contraseña es muy corta (mínimo 10 caracteres)."
fi

cat <<FIN

Listo. Cerca está en línea:
  Central:     https://$DOMINIO/central
  Pasajeros:   https://$DOMINIO/pasajero
  Choferes:    https://$DOMINIO/conductor
  Estado:      https://$DOMINIO/health

El certificado HTTPS puede tardar un minuto la primera vez.
Configuración: $CONFIG  (después de editarla: systemctl restart cerca)
Registros:     journalctl -u cerca -f
FIN
