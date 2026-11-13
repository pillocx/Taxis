# Cerca · Taxis de aquí

Plataforma de taxis locales con tres aplicaciones conectadas: **pasajero**, **conductor** y **central**. Versión 1.0.0.

Backend Node sin dependencias npm de ejecución y base SQLite. La interfaz es una app web instalable (PWA) que también se empaqueta para Android.

## Qué incluye

**Pasajero**
- Recogida por GPS, por búsqueda de dirección o tocando el mapa.
- Precio fijo antes de pedir; pago en efectivo al conductor.
- Seguimiento del conductor en el mapa, placas y vehículo, PIN de inicio, chat, llamada, compartir viaje y SOS.
- Cancelación sin costo antes de la asignación y durante el tiempo de cortesía; calificación al terminar.

**Conductor**
- Conexión y desconexión de jornada; ofertas solo de viajes dentro de su radio, con cuenta regresiva.
- Flujo guiado: llegar, validar PIN, navegar, finalizar, cobrar y calificar al pasajero.
- Reporte de pasajero ausente tras el tiempo de espera; ganancias del día y de la semana.

**Central**
- Tablero con viajes, ingresos, comisión y conductores en línea; mapa en vivo.
- Aprobación y suspensión de cuentas, códigos de recuperación de contraseña.
- Tarifas configurables (banderazo, km, minuto, mínimo, recargo nocturno, cancelación, comisión, radio y tiempos).
- Zonas de cobertura o restringidas, alertas SOS y de zona, cancelación de viajes y reporte CSV.

**Plataforma**
- Contraseñas con scrypt, sesiones revocables de 30 días, bloqueo por intentos fallidos, límites por IP.
- Permisos por rol en cada operación, operaciones idempotentes, asignación de viajes en transacción.
- CSP, HSTS, cabeceras de seguridad y archivos estáticos de lista cerrada.
- Edición de perfil, cambio de contraseña y eliminación de cuenta; términos y aviso de privacidad.
- Migración automática de bases creadas con la versión 0.7.

## Ejecutar

Requiere **Node 22.13 o superior** (recomendado 24).

```bash
cp .env.example .env
```

```bash
node --env-file=.env server.mjs
```

Rutas: `/pasajero`, `/conductor` y `/central`.

Crear la cuenta de la central una sola vez: completa `ADMIN_EMAIL` y `ADMIN_PASSWORD` en `.env`, ejecuta el comando y después borra ambas variables.

```bash
node --env-file=.env backend/admin.mjs
```

No existe una contraseña por defecto.

## Configuración

Todas las variables están documentadas en [.env.example](.env.example). Las que conviene definir antes de abrir al público:

| Variable | Para qué |
| --- | --- |
| `PUBLIC_ORIGIN` | Dominio HTTPS de la app; activa HSTS. |
| `TRUST_PROXY=1` | Si hay un proxy propio delante, para limitar por la IP real. |
| `LEGAL_NAME`, `SUPPORT_PHONE`, `SUPPORT_EMAIL` | Aparecen en los textos legales y en la ayuda de la app. |
| `CITY_NAME`, `MAP_CENTER` | Ciudad y centro inicial del mapa. |
| `MAP_TILE_URL`, `GEOCODER_URL`, `ROUTING_URL` | Proveedores de mapa, direcciones y rutas. |

### Mapa, direcciones y distancia

- **Mapa:** Leaflet (incluido en `public/vendor`) con teselas de OpenStreetMap. Si defines `GOOGLE_MAPS_WEB_KEY`, la web usa Google Maps.
- **Direcciones:** API compatible con Nominatim. El servidor hace las consultas, las guarda en caché y respeta el máximo de una por segundo.
- **Distancia:** sin `ROUTING_URL` la tarifa usa la distancia en línea recta multiplicada por el «factor de calles» (1.3 por defecto, ajustable en la central). Con un servicio compatible con OSRM usa la distancia real por calles.

Los servidores públicos de OpenStreetMap y Nominatim sirven para arrancar, pero su política de uso no admite tráfico comercial alto. Al crecer, contrata un proveedor de teselas y geocodificación (o aloja los tuyos) y cambia las tres URL.

## Reglas del servicio

- La tarifa es un **precio fijo** que se calcula al pedir. Valores iniciales: banderazo de $45 con 4 km incluidos y $4 por km adicional. Ajusta todo en **Central → Ajustes** y confirma que coincida con la tarifa autorizada.
- Cancelar es gratis mientras no haya conductor y durante 2 minutos tras la asignación. Después, o si el conductor ya llegó, se registra el cargo de cancelación.
- Si nadie acepta en 5 minutos, la búsqueda se cancela sola y sin cargo.
- El cobro es en efectivo, directo al conductor. Los cargos por cancelación quedan **registrados**, no se cobran automáticamente.

## Pruebas

```bash
npm test
```

Cubre el ciclo completo del viaje, despacho por cercanía, cancelaciones, tarifas y comisión, cuentas, migración, cercos, direcciones y rutas simuladas, y la capa HTTP.

```bash
npm run test:ui
```

Recorre la app en tres navegadores móviles (pasajero, conductor y central) contra un servidor real. Requiere Playwright con Chromium.

## Operación

- Despliegue con HTTPS, Docker y supervisión: [docs/DEPLOY.md](docs/DEPLOY.md).
- Apps Android: [docs/ANDROID.md](docs/ANDROID.md).
- Respaldo de la base con el servidor en marcha:

```bash
node --env-file=.env scripts/backup.mjs
```

## Pendiente antes de operar con público

Esto no se resuelve con código de este repositorio y conviene tenerlo claro:

- **Pago con tarjeta.** Solo hay efectivo. Requiere contratar una pasarela (Mercado Pago, Stripe, Conekta) e integrarla.
- **Revisión legal.** Los términos y el aviso de privacidad son un punto de partida; un abogado debe revisarlos y completar la identidad y el domicilio del responsable.
- **Permisos y tarifa oficial.** La app no valida tarjetón, licencia ni INE ante ninguna autoridad; la aprobación es una decisión de la central.
- **Notificaciones con la app cerrada.** Los avisos funcionan con la app abierta. Las notificaciones push y el GPS en segundo plano requieren Firebase y un servicio nativo en Android.
- **Recuperación de contraseña por correo o SMS.** Hoy la central entrega un código de un solo uso; el envío automático requiere un proveedor de mensajería.
- **Emergencias.** El SOS avisa a la central; no contacta al 911 ni al C5.
- **Escala.** SQLite en un solo servidor es adecuado para una operación local. No se han hecho pruebas de carga; para varias ciudades conviene migrar a Postgres.
- **Publicación en tiendas.** Falta generar la firma de distribución, las fichas de Google Play y probar en dispositivos físicos.
