# Dos apps Android

Proyecto Gradle estándar en `android/`. Requiere JDK 17+, Gradle 8.9 y Android SDK 35. Abrir esa carpeta en Android Studio o configurar `ANDROID_HOME` y usar Gradle instalado. No se incluyen binarios de Gradle Wrapper que no hayan sido verificados.

1. Habilitar Maps SDK for Android y facturación en Google Cloud.
2. Crear clave restringida por paquete y huella SHA-1 del certificado: `app.cerca.pasajero` y `app.cerca.conductor`. Restringir la API a Maps SDK for Android. No publicar claves ni contraseñas en Git.
3. Definir `MAPS_ANDROID_API_KEY` en el entorno privado de compilación. La clave web es diferente y debe tener restricciones de dominio.
4. Desde `android/`: `gradle assemblePasajeroDebug assembleConductorDebug`. Las APK estarán en `app/build/outputs/apk/`.
5. Introducir el mismo origen HTTPS de servidor en ambas apps. Completar registro y aprobar al conductor desde `/central`.

Sin clave Android, el botón nativo informa que falta configuración. La web puede funcionar sin mapa, usando coordenadas y GPS. El mapa nativo muestra una instantánea de los puntos y cercos del viaje al abrirlo, con capa de tráfico y ubicación propia provista por Google. Volver a abrirlo actualiza los datos de la contraparte; no ofrece seguimiento continuo del conductor en esa superficie. El mapa web sí recibe la posición compartida por consulta periódica.

La interfaz web viaja por HTTPS desde tu backend y es la que mide y envía GPS mientras está abierta. Permiso de ubicación solicitado al utilizar GPS; no hay servicio de segundo plano. El mapa nativo no calcula rutas; la navegación con instrucciones se abre en Google Maps externo.

Estado de esta reconstrucción: fuentes Android añadidas, **compilación y prueba en dispositivo pendientes** por no disponer todavía de Android SDK/Gradle en este entorno. No se entregan APK nuevas como si hubieran sido verificadas. La firma anterior no se recuperó: una nueva APK debug puede exigir desinstalar la anterior y perder su caché local. Usar firma de distribución propia antes de publicar.

El workflow **Build both Android demos** en GitHub Actions intenta compilar ambos perfiles y adjunta sus APK debug como artifact. Revisar que el job termine correctamente antes de descargarlas. No inyecta una clave Maps: sirven para el flujo web conectado; Google Maps nativo pedirá una clave habilitada. Estas APK necesitan el servidor HTTPS. La publicación del código no prueba que ese workflow haya terminado.
