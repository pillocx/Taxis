# Despliegue

Se necesita un servidor con Node 22.13 o superior, **disco persistente** y HTTPS. GitHub Pages y los servicios con disco efímero no sirven: la base SQLite se perdería en cada reinicio.

## 1. Preparar

```bash
cp .env.example .env
```

Completa en `.env`: `PUBLIC_ORIGIN=https://app.tudominio.mx`, `TRUST_PROXY=1`, `LEGAL_NAME`, `SUPPORT_PHONE`, `SUPPORT_EMAIL` y una ruta persistente en `DATABASE_PATH`. Mantén `.env` fuera de Git.

Crea la cuenta de la central (y borra después `ADMIN_EMAIL` y `ADMIN_PASSWORD` del archivo):

```bash
node --env-file=.env backend/admin.mjs
```

## 2. HTTPS con Caddy

Deja `HOST=127.0.0.1` para que Node no quede expuesto y pon Caddy delante. Con DNS válido y los puertos 80 y 443 abiertos, Caddy obtiene y renueva el certificado.

```caddyfile
app.tudominio.mx {
    encode gzip
    reverse_proxy 127.0.0.1:3000
}
```

`TRUST_PROXY=1` hace que los límites por IP usen la dirección que informa Caddy. No lo actives si Node recibe tráfico directo de Internet.

## 3. Mantenerlo en marcha (systemd)

```ini
[Unit]
Description=Cerca
After=network.target

[Service]
User=cerca
WorkingDirectory=/opt/cerca
ExecStart=/usr/bin/node --env-file=.env server.mjs
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/opt/cerca/.data

[Install]
WantedBy=multi-user.target
```

El servidor escribe un registro JSON por línea en la salida estándar (`journalctl -u cerca`) y cierra de forma ordenada con `SIGTERM`.

## Alternativa: Docker

El `Dockerfile` del repositorio guarda la base en el volumen `/data`. No se pudo construir en el entorno donde se escribió; pruébalo antes de depender de él.

```bash
docker build -t cerca .
```

```bash
docker run -d --name cerca --restart unless-stopped -p 127.0.0.1:3000:3000 -v cerca-data:/data --env-file .env -e HOST=0.0.0.0 -e DATABASE_PATH=/data/cerca.sqlite cerca
```

## Respaldos

`scripts/backup.mjs` crea una copia coherente con el servidor en marcha, con permisos privados. Prográmalo a diario y copia el resultado fuera del servidor.

```bash
node --env-file=.env scripts/backup.mjs /ruta/de/respaldos
```

Para restaurar: detén el servicio, sustituye el archivo de `DATABASE_PATH` por el respaldo (borra los archivos `-wal` y `-shm` si existen) y vuelve a iniciar. Ensaya la restauración al menos una vez.

## Verificar

- `https://app.tudominio.mx/health` responde `{"ok":true}`; úsalo en tu monitor de disponibilidad.
- Registra un pasajero y un conductor en dos teléfonos, aprueba al conductor desde `/central` y completa un viaje.
- Revisa en **Central → Ajustes** las tarifas, tiempos y zonas antes de abrir al público.

## Al crecer

- Cambia `MAP_TILE_URL` y `GEOCODER_URL` a un proveedor contratado: los servidores públicos de OpenStreetMap no admiten tráfico comercial alto.
- Define `ROUTING_URL` (compatible con OSRM) para cotizar con distancia real por calles.
- Los límites por IP y el seguimiento de zonas viven en memoria: la app está pensada para **un solo proceso**. Varias instancias requieren migrar a Postgres y un almacén compartido.
