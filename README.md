# Cerca · Taxis de aquí

Plataforma de taxis para la Zona Metropolitana de Pachuca. Versión 1.1.0.

| Pieza | Para quién | Dónde |
| --- | --- | --- |
| APK **Cerca** | Pasajeros | `android/` (sabor `pasajero`) |
| APK **Cerca Conductor** | Choferes y propietarios | `android/` (sabor `conductor`) |
| **Central** (web) | Administración y operadores | `https://tu-dominio/central` |
| Servidor | Todo lo anterior | `server.mjs` + `backend/` (Node, SQLite) |

Las APK muestran la app web del servidor y le añaden lo propio del teléfono: GPS y avisos en segundo plano, cámara para la selfie, selector de documentos y mapa nativo de Google (opcional). La administración es solo web.

## Qué hace

**Pasajero**
- Registro con verificación del teléfono por WhatsApp.
- Recogida por GPS, búsqueda de dirección o toque en el mapa; precio fijo antes de pedir.
- **Tabulador oficial**: si recogida y destino están en puntos del tabulador, se cobra su tarifa; si no, banderazo de $45 hasta 4 km y $4 por km adicional. Recargo nocturno de 20 % de 00:01 a 04:59.
- Pago en **efectivo** o con **tarjeta** (Mercado Pago; la app nunca ve la tarjeta).
- Unidad accesible (servicio Preferente) si se necesita.
- Chofer en el mapa con tiempo estimado de llegada, placas, vehículo, PIN de inicio, chat, llamada, compartir viaje y SOS.
- Cancelación gratis antes de asignar y 2 minutos después; luego, cargo configurable.

**Chofer**
- Registro: dueño de su unidad, o chofer de la unidad de un propietario (se liga por placas y el propietario lo acepta).
- Documentos personales: selfie con cámara en vivo, INE (frente y reverso), licencia y tarjetón. Selfie al iniciar jornada cada 12 horas.
- Ofertas con cuenta regresiva, por **cercanía escalonada** (primero los 3 más cercanos, la ola crece cada 15 s); llegada, PIN, navegación, cobro, calificación del pasajero, pasajero ausente.
- Ganancias del día y la semana, saldo con la plataforma (tarjeta a favor, comisión de efectivo en contra).
- GPS y avisos de ofertas con la pantalla apagada (servicio de jornada de la APK).

**Propietario**
- Registra sus unidades con tarjeta de circulación, concesión, póliza y foto.
- Acepta o quita choferes; ve lo que produce cada unidad.

**Central (web)**
- Tablero: viajes, ventas, comisión y su reparto plataforma–gremio, choferes en línea y mapa en vivo.
- Choferes, propietarios y pasajeros con búsqueda; revisión de documentos con rechazo por motivo; aprobación de choferes y unidades; suspensión; códigos de recuperación.
- Tarifas, comisiones (porcentaje y fijo por viaje), reparto con el gremio, tabulador oficial, zonas de servicio, reglas de GPS.
- Alertas SOS y de zona, saldos y liquidaciones de choferes, reporte CSV.
- Cuentas de **operador**: operan la central sin acceso a tarifas ni dinero.

## Piloto en un servidor

Guía completa para DigitalOcean, con el droplet recomendado, despliegue en un clic desde GitHub y plan del piloto: [docs/PILOTO.md](docs/PILOTO.md). El instalador es `deploy/instalar.sh`.

## Ejecutar

Requiere **Node 22.13 o superior** (recomendado 24). Sin dependencias npm.

```bash
cp .env.example .env
```

```bash
node --env-file=.env server.mjs
```

Crear la cuenta administradora una sola vez (después borra `ADMIN_EMAIL` y `ADMIN_PASSWORD` de `.env`):

```bash
node --env-file=.env backend/admin.mjs
```

Para probar sin cuentas de Meta ni de Mercado Pago, usa `NODE_ENV=development`, `VERIFY_DEMO=1` y `PAYMENTS_DEMO=1`: el código de WhatsApp aparece en pantalla y los pagos con tarjeta se simulan. Ambos se ignoran en producción.

## Configuración para operar

Todas las variables están en [.env.example](.env.example). Imprescindibles antes de abrir al público:

| Qué | Variables | Guía |
| --- | --- | --- |
| Dominio HTTPS | `PUBLIC_ORIGIN`, `TRUST_PROXY=1` | [DEPLOY](docs/DEPLOY.md) |
| WhatsApp | `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TEMPLATE` | [DEPLOY](docs/DEPLOY.md#whatsapp) |
| Tarjeta | `MERCADOPAGO_ACCESS_TOKEN` | [DEPLOY](docs/DEPLOY.md#mercado-pago) |
| Datos legales | `LEGAL_NAME`, `SUPPORT_PHONE`, `SUPPORT_EMAIL` | Términos y aviso de privacidad |
| Escudo de Hidalgo | `STATE_EMBLEM` | Requiere autorización del Gobierno del Estado |

Después, en **Central → Ajustes**: importar el tabulador vigente y ubicar sus puntos, revisar tarifas, comisiones y reparto con el gremio, y crear las cuentas de operador.

## Pruebas

```bash
npm test
```

19 pruebas de servidor: viaje completo, despacho escalonado, cancelaciones, tarifas, tabulador, comisiones y reparto, pago con tarjeta (pasarela simulada), saldos, verificación por WhatsApp (API simulada), documentos, propietarios y choferes, operadores, migraciones y capa HTTP.

```bash
npm run test:ui
```

Recorre la app en navegadores móviles: registro con código y documentos, selfie con cámara simulada, aprobación, viaje en efectivo y con tarjeta, liquidación, propietario que acepta a un chofer y tabulador oficial. Requiere Playwright con Chromium. GitHub Actions corre ambas y compila las cuatro APK en cada cambio.

## Capacidad medida

Con 1,000 choferes conectados y 40 búsquedas simultáneas: 0.45 ms por consulta de estado y 0.04 ms por envío de ubicación. Con las consultas cada 3 segundos y la ubicación cada 5, eso ocupa menos de un tercio de un núcleo: **un servidor atiende los primeros 1,000 taxis**. Para 9,000 hay que migrar a Postgres, varias instancias y conexiones en tiempo real (ver [costos](docs/COSTOS.md)). Falta una prueba de carga con teléfonos reales antes de abrir.

## Costos y modelo de negocio

Estimaciones de lanzamiento, operación, costo para el gremio y ganancia por viaje: [docs/COSTOS.md](docs/COSTOS.md).

## Pendiente que no es código

- Cuentas de **Meta (WhatsApp)** y **Mercado Pago** a nombre del operador, y la plantilla de WhatsApp aprobada.
- **Revisión legal** de términos y aviso de privacidad; contrato entre gremio y plataforma.
- **Tabulador**: cargar la versión oficial completa y ubicar sus puntos (la app trae el importador, no los datos).
- **Autorización** para usar el escudo del Estado y, si aplica, registro ante la Secretaría de Movilidad y Transporte.
- **Validación automática de identidad** (comparación facial con la INE): hoy la central compara la selfie con la INE a ojo. Para automatizarlo se contrata un proveedor (Truora, MetaMap, Incode, Nubarium) e integra su API.
- **Botón de pánico al C5i**: el SOS avisa a la central; conectarlo al C5i requiere convenio con el Estado.
- **Google Play**: cuenta de desarrollador, firma de distribución, ficha, declaración de ubicación en segundo plano y prueba en teléfonos reales.
- **iPhone**: la web funciona en el navegador; una app para App Store es un proyecto aparte.
