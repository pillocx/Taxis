# Apps Android

`android/` contiene un proyecto Gradle con dos apps:

| App | Paquete | Abre |
| --- | --- | --- |
| **Cerca** | `app.cerca.pasajero` | `/pasajero` |
| **Cerca Conductor** | `app.cerca.conductor` | `/conductor` (choferes y propietarios) |

La administración no tiene APK: se usa en `/central` desde una computadora.

Cada APK muestra la app web de tu servidor HTTPS y añade:

- **Permisos**: ubicación, cámara (selfie con la cámara en vivo) y notificaciones.
- **Selector de documentos**: foto de la galería, de la cámara o PDF.
- **Servicio de jornada** (en primer plano, con aviso fijo): mientras el chofer está en línea o hay un viaje en curso, envía la ubicación y avisa de ofertas nuevas, llegada del taxi o cancelaciones aunque la pantalla esté apagada. Con la app a la vista no consulta nada, para no duplicar tráfico.
- **Mapa nativo de Google** con tráfico (botón «Mapa con tráfico»), si compilas con `MAPS_ANDROID_API_KEY`.
- Pantalla siempre encendida en la app del chofer.

## Compilar

Requiere JDK 17, Gradle 8.9 y Android SDK 35. El workflow **Android** de GitHub Actions compila las cuatro APK (depuración y distribución) en cada cambio de `android/` y las deja como artefacto «Cerca-Android».

```bash
gradle -p android assemblePasajeroDebug assembleConductorDebug
```

Para distribución, define en el entorno privado (nunca en Git):

| Variable | Para qué |
| --- | --- |
| `CERCA_SERVER_URL` | URL HTTPS del servidor; queda fija y se oculta el botón «Servidor». |
| `CERCA_KEYSTORE`, `CERCA_KEYSTORE_PASSWORD`, `CERCA_KEY_ALIAS`, `CERCA_KEY_PASSWORD` | Firma de distribución. |
| `MAPS_ANDROID_API_KEY` | Activa el mapa nativo de Google. |

```bash
gradle -p android bundlePasajeroRelease bundleConductorRelease
```

Guarda el almacén de claves en un lugar seguro: sin él no podrás publicar actualizaciones.

## Peso

La compilación de distribución usa R8 para quitar código y recursos sin uso y solo conserva recursos en español. La APK de pasajero de distribución pesa **115 KB** (la de depuración, 965 KB). El SDK de Google Maps se conserva: la mayor parte del mapa vive en Google Play Services del teléfono, por eso casi no suma peso.

## Google Maps nativo

Habilita Maps SDK for Android en Google Cloud, crea una clave restringida a los paquetes `app.cerca.pasajero` y `app.cerca.conductor` con la huella SHA-1 de tu firma, y compila con `MAPS_ANDROID_API_KEY`.

## Publicar en Google Play

1. Cuenta de desarrollador de Google Play (pago único de US$25), de preferencia de organización.
2. Sube los dos `.aab` firmados como apps separadas.
3. En la ficha: política de privacidad (`https://tu-dominio/privacidad`), clasificación de contenido y sección de seguridad de datos (ubicación, fotos, teléfono, nombre).
4. **Declaración de servicio en primer plano de ubicación**: Google pide un video corto que muestre al chofer conectándose y el aviso de «Jornada activa». La app no pide ubicación «todo el tiempo»; el servicio arranca con la app a la vista.
5. Prueba cerrada con choferes reales al menos 14 días antes de producción.

## Estado

- Las cuatro APK compilan en GitHub Actions.
- No se han probado en teléfonos físicos: verifica cámara, documentos, servicio de jornada y avisos en varios modelos (incluidos Xiaomi y Huawei, que cierran servicios en segundo plano agresivamente) antes de distribuir.
