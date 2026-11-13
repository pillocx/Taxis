# Apps Android

`android/` contiene un proyecto Gradle con dos apps: **Cerca** (`app.cerca.pasajero`) y **Cerca Conductor** (`app.cerca.conductor`). Cada una abre la app web de su rol desde tu servidor HTTPS y gestiona el permiso de ubicación. La app del conductor mantiene la pantalla encendida.

Requiere JDK 17, Gradle 8.9 y Android SDK 35.

## Compilar para pruebas

```bash
gradle -p android assemblePasajeroDebug assembleConductorDebug
```

Las APK quedan en `android/app/build/outputs/apk/`. Sin configuración adicional, la app pregunta la URL del servidor al abrirse.

## Compilar para distribución

Define estas variables en el entorno privado de compilación (nunca en Git):

| Variable | Para qué |
| --- | --- |
| `CERCA_SERVER_URL` | URL HTTPS del servidor; queda fija y se oculta el botón «Servidor». |
| `CERCA_KEYSTORE` | Ruta del almacén de claves de firma. |
| `CERCA_KEYSTORE_PASSWORD`, `CERCA_KEY_ALIAS`, `CERCA_KEY_PASSWORD` | Datos de la clave de firma. |
| `MAPS_ANDROID_API_KEY` | Opcional: activa el botón «Mapa con tráfico» (Google Maps nativo). |

```bash
gradle -p android bundlePasajeroRelease bundleConductorRelease
```

Guarda el almacén de claves y sus contraseñas en un lugar seguro: sin ellos no podrás publicar actualizaciones.

## Google Maps nativo (opcional)

La app ya muestra el mapa web. Si además quieres la capa de tráfico de Google, habilita Maps SDK for Android en Google Cloud, crea una clave restringida por paquete y huella SHA-1 para ambos paquetes y compila con `MAPS_ANDROID_API_KEY`. Sin clave el botón no aparece.

## Estado

- El workflow **Android** de GitHub Actions compila ambas APK de depuración en cada cambio de `android/` y las adjunta como artefacto.
- No se ha probado en dispositivos físicos ni se ha generado un paquete firmado.
- La ubicación se envía solo con la app abierta: no hay servicio en segundo plano ni notificaciones push. Para un conductor esto significa mantener la app en pantalla durante la jornada.
- Publicar en Google Play requiere, además, la ficha de la tienda, la declaración de uso de ubicación y la política de privacidad pública (`/privacidad`).
