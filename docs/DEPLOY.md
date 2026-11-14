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

## WhatsApp

La verificación del teléfono usa la API de WhatsApp Cloud de Meta.

1. En Meta Business, crea una app de tipo «Business», agrega el producto WhatsApp y registra el número que enviará los códigos.
2. En WhatsApp Manager crea una plantilla de categoría **Autenticación**, idioma español (México), con botón «Copiar código». Usa su nombre en `WHATSAPP_TEMPLATE`.
3. Crea un usuario del sistema con permiso `whatsapp_business_messaging` y genera un token permanente: va en `WHATSAPP_TOKEN`. El identificador del número va en `WHATSAPP_PHONE_NUMBER_ID`.
4. Reinicia el servidor. Desde ese momento, pasajeros y choferes deben verificar su teléfono; las cuentas anteriores lo harán al entrar.

Cada código tiene un costo que Meta cobra por conversación de autenticación; revisa la tarifa vigente para México.

## Mercado Pago

1. En el panel de desarrolladores de Mercado Pago crea una aplicación de tipo «Pagos online» con Checkout Pro.
2. Copia el **Access token de producción** en `MERCADOPAGO_ACCESS_TOKEN` y define `PUBLIC_ORIGIN` con tu dominio HTTPS: de ahí salen la página de regreso (`/pago`) y el aviso de pagos (`/api/payments/webhook`).
3. En la aplicación de Mercado Pago, configura las notificaciones (webhooks) hacia `https://tu-dominio/api/payments/webhook` con el evento «Pagos».
4. Elige el plazo de acreditación (al instante, 7 o 30 días) y pon su costo con IVA en **Central → Ajustes** («Pasarela con tarjeta»): se descuenta al chofer en cada viaje con tarjeta.

Un pago solo se registra después de consultarlo a Mercado Pago: un aviso falso no marca un viaje como pagado. El dinero de los viajes con tarjeta llega a la cuenta del operador; la central lo liquida a cada chofer desde **Flota → Saldos**.

## Respaldos

`scripts/backup.mjs` crea una copia coherente de la base **y de los documentos** (INE, licencias, selfies), con el servidor en marcha y permisos privados. Prográmalo a diario y copia el resultado fuera del servidor: los documentos son datos personales, guárdalos cifrados.

```bash
node --env-file=.env scripts/backup.mjs /ruta/de/respaldos
```

Para restaurar: detén el servicio, sustituye el archivo de `DATABASE_PATH` por el `cerca.sqlite` del respaldo (borra los archivos `-wal` y `-shm` si existen), copia la carpeta `documentos` a su lugar y vuelve a iniciar. Ensaya la restauración al menos una vez.

## Verificar

- `https://app.tudominio.mx/health` responde `{"ok":true}`; úsalo en tu monitor de disponibilidad.
- Registra un pasajero y un conductor en dos teléfonos, aprueba al conductor desde `/central` y completa un viaje.
- Revisa en **Central → Ajustes** las tarifas, tiempos y zonas antes de abrir al público.

## Al crecer

- Cambia `MAP_TILE_URL` y `GEOCODER_URL` a un proveedor contratado: los servidores públicos de OpenStreetMap no admiten tráfico comercial alto.
- Define `ROUTING_URL` (compatible con OSRM) para cotizar con distancia real por calles.
- Los límites por IP y el seguimiento de zonas viven en memoria: la app está pensada para **un solo proceso**. Varias instancias requieren migrar a Postgres y un almacén compartido.
