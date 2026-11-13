# Despliegue Node con HTTPS

Usar una máquina o plataforma con Node 24 y disco persistente. Copiar `.env.example` a `.env`, completar `PUBLIC_ORIGIN=https://demo.tudominio.mx` y una ruta persistente `DATABASE_PATH`. Mantener `.env` fuera de Git. Crear el administrador con el comando documentado y ejecutar Node con supervisor que reinicie ante fallos.

Caddyfile de ejemplo (sustituir dominio y configurar DNS):

```caddyfile
demo.tudominio.mx {
    reverse_proxy 127.0.0.1:3000
}
```

Con Caddy instalado, DNS válido y puertos 80/443 accesibles, Caddy gestiona HTTPS. Dejar `HOST=127.0.0.1` y no exponer directamente 3000. Verificar `/health`, registro, aprobación y viaje entre dos dispositivos. CORS solo permite el origen propio/configurado; no usar comodín.

Hacer copias SQLite coherentes mediante backup de SQLite o detener el servicio antes de copiar; respaldar con permisos privados. Medir carga, almacenamiento y privacidad antes de un piloto real. Los límites por IP de esta demo no usan cabeceras de proxy sin validación: tras un proxy todos los usuarios pueden compartir la misma cuota. Ajustar con un proxy confiable antes de escalar.

El código público en GitHub no despliega ni contrata este servidor. Supabase requiere una adaptación independiente y no es el backend actual.
