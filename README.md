# Cerca · Taxis locales de Pachuca

Proyecto reconstruido, versión 0.7. Pasajero, conductor y central comparten un backend Node y SQLite. Diseño móvil con azul profundo, coral y tarjetas, navegación inferior y pantallas por rol. El código está separado de las credenciales y los datos privados.

## Ejecutar

Requiere **Node 24 o superior**. No hay dependencias npm de ejecución.

```bash
cp .env.example .env
node --env-file=.env server.mjs
```

Abrir el puerto configurado del servidor. Rutas:

- `/pasajero`: registro y solicitud, recogida/destino, PIN, mensajes y calificación.
- `/conductor`: registro, disponibilidad, ofertas, aceptar/rechazar, llegada, PIN, viaje y efectivo.
- `/central`: inicio de sesión del administrador, aprobación de conductores, viajes, incidencias y cercos.

Crear la central una sola vez: completar `ADMIN_EMAIL` y `ADMIN_PASSWORD` en el archivo privado `.env`, ejecutar `node --env-file=.env backend/admin.mjs` y retirar ambas variables. No hay una contraseña por defecto. Aprobar una cuenta no verifica INE ni tarjetón ante una autoridad.

## Probar un viaje

1. Registrar pasajero y conductor en navegadores o dispositivos separados.
2. Aprobar al conductor desde central. Activar su GPS y disponibilidad; una lectura de menos de 2 minutos permite recibir ofertas.
3. Marcar los puntos en Google Maps, usar GPS para recogida o ingresar coordenadas. Completar referencia y solicitar.
4. El conductor acepta, confirma llegada y utiliza el PIN que muestra la app del pasajero. Las ofertas vencen a los 45 segundos; otro conductor no puede aceptar un viaje ya asignado.
5. Ambos pueden enviarse mensajes. El conductor finaliza y registra efectivo; el pasajero califica la unidad.

Los tres roles consultan el servidor cada 2 segundos con la app abierta. Sin Internet, no se garantiza entrega de mensajes, GPS ni SOS. No hay cobros reales.

## Google Maps y Android

El mapa web usa **Maps JavaScript API** si `GOOGLE_MAPS_WEB_KEY` está configurada. Restringir la clave por los dominios del despliegue y por API; requiere proyecto Google Cloud con facturación. Sin clave se muestra un aviso, no un mapa simulado. GPS funciona independientemente del mapa, bajo HTTPS o localhost.

`android/` contiene el proyecto de **dos aplicaciones Android** con flavors pasajero y conductor, y **Maps SDK for Android 19.2.0**. La interfaz conectada se carga desde el servidor HTTPS indicado en cada teléfono; el mapa nativo muestra los puntos, cercos y posición del conductor disponibles al abrirlo. Lee [la guía Android](docs/ANDROID.md) antes de compilar. Esta reconstrucción todavía no generó ni probó APK nuevas; las APK anteriores no se restauraron.

La navegación con instrucciones se abre en Google Maps externo. No se implementaron Google Routes, Places ni Navigation SDK, ni ETA con tráfico.

## Cercos virtuales

La central configura círculos (100–50000 m) o polígonos (3–80 puntos). La cobertura y las zonas restringidas pueden bloquear nuevas recogidas al habilitar la regla. No detienen un viaje iniciado. Se visualizan sobre el mapa; la central puede dibujar polígonos o definir círculos por coordenadas.

Los eventos GPS esperan al menos dos muestras durante un periodo configurable (20 s por defecto), descartan precisión insuficiente y usan un margen de incertidumbre en círculos. **El margen de borde no se aplica aún a polígonos**. La confirmación es por zona; la cobertura de recogidas acepta la unión de zonas. El monitor temporal se reinicia al reiniciar el servidor; las incidencias ya confirmadas permanecen en SQLite. No incluye un límite municipal oficial precargado.

## Tarifas y alcance recuperado

Referencia de las imágenes compartidas: banderazo $45 / 4 km y $4 por km adicional. El precio actual es una **estimación por distancia recta**, no una cotización oficial por calles. La matriz completa y el recargo nocturno no se reconstruyeron: necesitan transcripción y revisión de vigencia. Cancelación del pasajero antes del inicio registra solo $45; rechazar o liberar la asignación del conductor no genera ese cargo. Nada se cobra automáticamente.

El escudo y los recursos originales no se recuperaron y no se inventó una afiliación gubernamental.

## Seguridad y datos

- Contraseñas scrypt con sal, tokens aleatorios con hash en el servidor y caducidad de 24 horas; cierre de sesión revocable.
- Autorización de rol y pertenencia en cada operación; aceptación dentro de transacción SQLite; claves de idempotencia para comandos de interfaz.
- Consultas parametrizadas, límites de petición, limitación básica por IP, lista de orígenes y CSP. No es una auditoría de seguridad.
- SQLite persistente en `.data/`, archivo 0600, directorio 0700. Proteger y respaldar ese directorio; probar restauración. No se cifra la base con una clave adicional.
- Sesión web en localStorage y WebView: no tiene cifrado adicional con Keystore en esta reconstrucción. No guardar datos reales sensibles antes de revisar seguridad y privacidad.
- GPS de la app abierta, filtros básicos de precisión/saltos, gráfica y procesamiento antifraude avanzados pendientes. Una ubicación puede ser falsificada; no es validación antifraude.
- SOS registra una incidencia visible en la central; **no se integra con C5, 911 ni un servicio de respuesta**.

Faltan pagos con tarjeta, verificación oficial de documentos, recuperación de contraseña, correo verificado, notificaciones push, seguimiento en segundo plano, reintentos durables sin red, soporte operativo y pruebas de carga. No se declara un porcentaje de preparación para producción.

## Desplegar y alojamiento gratuito

GitHub almacena el código y ejecuta las pruebas; **GitHub Pages no ejecuta este backend**. Se necesita Node 24 con almacenamiento persistente y HTTPS. El dominio público debe configurarse en `PUBLIC_ORIGIN`; usa un proxy como Caddy y conserva el puerto Node privado. No se desplegó un servidor público por publicar este repositorio.

Supabase fue la alternativa gratuita comentada: requiere una migración de SQLite a Postgres/Auth y políticas de acceso. **Esa migración aún no está implementada**. No subir SQLite a un servicio con almacenamiento efímero como si fuera persistente ni usar esta demo para 1000 taxis sin pruebas de capacidad.

## Verificación

```bash
npm test
# Prueba opcional de tres navegadores móviles; requiere Python Playwright y Chromium.
python scripts/check-ui.py
```

Las pruebas de backend cubren el ciclo de viaje, aprobación, aceptación exclusiva, privacidad del PIN, mensajes, SOS, efectivo, calificación, sesión, persistencia, idempotencia, cercos, cancelación y HTTP. El test UI usa GPS de prueba explícito y no demuestra GPS físico ni autorización de Google Maps. GitHub Actions ejecuta las pruebas Node en cada push.
