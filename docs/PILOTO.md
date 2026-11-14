# Piloto en DigitalOcean

Guía para tener Cerca en línea y empezar el piloto con 10–30 taxis. Si ya tienes la cuenta de DigitalOcean, el servidor queda listo en unos 30 minutos.

## 1. Qué droplet contratar

DigitalOcean no tiene centro de datos en México. Elige el más cercano de Estados Unidos: la diferencia para esta app es de unos milisegundos.

| | Piloto (10–50 taxis) | Operación (hasta 1,000 taxis) |
| --- | --- | --- |
| Tipo | Basic · Regular SSD | Basic · Regular o Premium |
| Tamaño | 1 vCPU · 2 GB RAM · 50 GB | 2 vCPU · 4 GB RAM · 80 GB |
| Precio aproximado | US$12–18 al mes | US$24 al mes |
| Sistema | Ubuntu 24.04 LTS | Ubuntu 24.04 LTS |
| Región | **Atlanta (ATL1)**; si no aparece, Nueva York (NYC3) o San Francisco (SFO3) | La misma |
| Respaldos de DigitalOcean | Activados (+20 %) | Activados (+20 %) |
| Monitoreo | Activado (gratis) | Activado (gratis) |

Los precios vienen de comparadores y no coinciden entre sí. Confírmalos al crear el droplet. Para pasar del piloto a la operación se cambia el tamaño desde el panel (*Resize*) sin reinstalar nada.

No necesitas comprar dominio para el piloto: el instalador usa `<ip>.sslip.io` (por ejemplo `164-90-12-34.sslip.io`) con HTTPS real. Cuando tengas dominio, lo cambias (ver paso 6).

## 2. Crear el droplet

1. En tu computadora, crea una llave SSH para el despliegue (en Windows, en PowerShell):

   ```bash
   ssh-keygen -t ed25519 -f cerca-deploy -N ""
   ```

   Se crean dos archivos: `cerca-deploy` (privada, no la compartas) y `cerca-deploy.pub` (pública).
2. En DigitalOcean: **Create → Droplets**, con la región y el tamaño de la tabla. En **Authentication** elige *SSH Key → New SSH Key* y pega el contenido de `cerca-deploy.pub`. Activa *Backups* y *Monitoring*.
3. Copia la **IP** del droplet.

## 3. Desplegar desde GitHub (recomendado)

En GitHub: **Settings → Secrets and variables → Actions**.

**Secrets** (pestaña *Secrets*):

| Nombre | Valor |
| --- | --- |
| `DEPLOY_HOST` | La IP del droplet |
| `DEPLOY_SSH_KEY` | Todo el contenido del archivo `cerca-deploy` (la privada) |
| `ADMIN_EMAIL` | Correo de la cuenta administradora |
| `ADMIN_PASSWORD` | Contraseña de al menos 10 caracteres |

**Variables** (pestaña *Variables*):

| Nombre | Valor |
| --- | --- |
| `CERCA_SERVER_URL` | `https://` + la IP con guiones + `.sslip.io` (ej. `https://164-90-12-34.sslip.io`) |
| `DOMINIO` | Déjala sin crear hasta tener dominio propio |

Después: **Actions → Desplegar → Run workflow**. GitHub solo muestra ese botón cuando los flujos están en la rama principal: primero hay que unir esta rama (`claude/intelligent-wright-gh7bb4`) a `main` con un pull request. El flujo corre las pruebas, copia el código, instala Node, Caddy (HTTPS), el servicio, el firewall y el respaldo diario, crea la cuenta administradora y comprueba que el sitio responda. Al final muestra la dirección de la central.

Para **actualizar** después de cualquier cambio: el mismo botón. Los datos y la configuración se conservan.

### Alternativa: desde la consola del droplet

En DigitalOcean, abre la consola del droplet (*Access → Launch Droplet Console*) y ejecuta (GitHub te pedirá tu usuario y un token de acceso personal con permiso de lectura del repositorio):

```bash
git clone https://github.com/pillocx/Taxis.git /root/cerca-src
```

```bash
cd /root/cerca-src && git checkout claude/intelligent-wright-gh7bb4
```

```bash
ADMIN_EMAIL=tu@correo.mx ADMIN_PASSWORD='una-contraseña-larga' bash deploy/instalar.sh
```

## 4. Configurar antes del piloto

En el droplet, edita `/etc/cerca/cerca.env` y reinicia con `systemctl restart cerca`:

- `LEGAL_NAME`, `SUPPORT_PHONE`, `SUPPORT_EMAIL`: aparecen en los términos y en la ayuda.
- `STATE_EMBLEM=1` solo con autorización del Gobierno del Estado (viene en 0).
- WhatsApp y Mercado Pago: déjalos vacíos para el piloto en efectivo y sin código; agrégalos cuando tengas las cuentas ([DEPLOY](DEPLOY.md)).

En la central (`https://…/central`):

1. **Ajustes → Tarifas**: confirma banderazo, km, recargo nocturno, comisión y reparto con el gremio.
2. **Ajustes → Tabulador oficial**: pega la matriz y ubica sus puntos.
3. **Ajustes → Operadores**: crea una cuenta por persona de la central.
4. **Ajustes → Zonas** (opcional): cobertura del piloto.

## 5. APK para los teléfonos

Con la variable `CERCA_SERVER_URL` creada, ejecuta **Actions → Android → Run workflow**. Al terminar, descarga el artefacto **Cerca-Android** y usa:

- `app-conductor-debug.apk` para choferes y propietarios.
- `app-pasajero-debug.apk` para pasajeros.

Compártelas por WhatsApp. En el teléfono hay que permitir «Instalar apps de origen desconocido». Las APK de depuración son para el piloto; para Google Play se usan las firmadas ([ANDROID](ANDROID.md)).

## 6. Dominio propio (cuando lo tengas)

1. En tu proveedor de dominio, crea un registro **A** de `app.tudominio.mx` hacia la IP del droplet.
2. En el droplet, cambia `PUBLIC_ORIGIN=https://app.tudominio.mx` en `/etc/cerca/cerca.env`.
3. En GitHub, crea la variable `DOMINIO=app.tudominio.mx`, cambia `CERCA_SERVER_URL` y vuelve a ejecutar **Desplegar** y **Android**. Reparte las APK nuevas.

## 7. Plan del piloto

| Etapa | Duración | Quiénes | Qué se prueba |
| --- | --- | --- | --- |
| Preparación | 1–2 días | Central y 3 choferes de confianza | Servidor, tarifas, tabulador, altas y documentos |
| Arranque | Semana 1 | 10 taxis, 30–50 pasajeros conocidos | Viajes de día en efectivo |
| Ampliación | Semana 2 | 30 taxis, público de la zona | Horario nocturno (recargo), cancelaciones, SOS de prueba |
| Pagos | Semanas 3–4 | Los mismos | WhatsApp y tarjeta, cuando estén las cuentas |

### Lista de verificación en teléfonos reales

Hazla con al menos tres marcas distintas (incluye Xiaomi o Huawei si los usan los choferes).

**Chofer**
- [ ] Se registra, recibe el código (si WhatsApp está activo) y sube los 5 documentos.
- [ ] La selfie abre la cámara frontal; un documento se sube desde la galería y otro con la cámara.
- [ ] La central lo aprueba y le llega el aviso en la app.
- [ ] Se conecta: aparece el aviso fijo «Jornada activa».
- [ ] Con la **pantalla apagada** recibe la notificación de un viaje nuevo.
- [ ] Acepta, navega con Google Maps, marca llegada, valida PIN, termina y cobra.
- [ ] Reporta pasajero ausente después de la espera.
- [ ] Al desconectarse desaparece el aviso fijo.
- [ ] Batería: anota cuánto gasta en 4 horas de jornada.

**Propietario**
- [ ] Registra una unidad, sube sus 4 documentos y acepta a un chofer.

**Pasajero**
- [ ] Pide con su ubicación y con una dirección buscada; ve el precio antes de pedir.
- [ ] Ve al chofer acercarse y el tiempo estimado; recibe aviso cuando llega con la app en segundo plano.
- [ ] Cancela gratis antes de los 2 minutos; usa chat, llamada y compartir viaje.
- [ ] Califica al terminar.

**Central**
- [ ] Ve los viajes en curso y a los choferes en el mapa.
- [ ] Recibe un SOS de prueba y lo marca atendido.
- [ ] Descarga el reporte CSV del día.

### Qué medir cada semana

- Viajes pedidos, completados y cancelados (y por quién).
- Tiempo desde que se pide hasta que un chofer acepta.
- Viajes que se cancelan solos por falta de chofer: si son muchos, sube el radio de búsqueda.
- Quejas y calificaciones bajas.
- Fallas de GPS o avisos que no llegaron, con la marca del teléfono.

## 8. Operación diaria

- **Registros**: `journalctl -u cerca -f`
- **Estado**: `https://…/health` (agrégalo al monitoreo de DigitalOcean como *Uptime check*).
- **Respaldos**: cada noche en `/var/lib/cerca/respaldos` (14 días) más los de DigitalOcean.
- **Volver a una versión anterior**: en GitHub, ejecuta **Desplegar** sobre el commit anterior.
- **Restaurar datos**: ver [DEPLOY](DEPLOY.md#respaldos).

## Costo del piloto (4 semanas)

| Concepto | Costo |
| --- | --- |
| Droplet 2 GB con respaldos | US$15–22 al mes (≈ $300–450) |
| Dominio (opcional) | $250–400 al año |
| Datos móviles de choferes | Los de su plan actual |
| Calcomanías o avisos en 30 unidades | $1,500–3,000 |
| **Total** | **≈ $2,000–4,000** |
