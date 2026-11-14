package mx.cerca;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Looper;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

/**
 * Servicio de jornada: mientras el chofer está en línea o hay un viaje en
 * curso, envía la ubicación y avisa de ofertas y cambios del viaje aunque la
 * pantalla esté apagada o la app en segundo plano. Se detiene solo al
 * terminar la jornada, al cerrar sesión o si la sesión vence.
 */
public class TripService extends Service implements LocationListener {
    private static final String CHANNEL_ON = "jornada", CHANNEL_ALERT = "avisos";
    private static final int ONGOING = 1, ALERT = 2;
    private static final long POLL_MS = 4000, SEND_MS = 5000;

    private LocationManager locations;
    private HandlerThread thread;
    private Handler worker;
    private volatile String server = "", token = "";
    private volatile Location last;
    private long lastSent;
    private String lastTrip = "", lastStatus = "";
    private boolean listening;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(new NotificationChannel(CHANNEL_ON, "Jornada activa",
                    NotificationManager.IMPORTANCE_LOW));
            NotificationChannel alerts = new NotificationChannel(CHANNEL_ALERT, "Viajes y avisos",
                    NotificationManager.IMPORTANCE_HIGH);
            alerts.enableVibration(true);
            nm.createNotificationChannel(alerts);
        }
        thread = new HandlerThread("cerca-jornada");
        thread.start();
        worker = new Handler(thread.getLooper());
        locations = getSystemService(LocationManager.class);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && intent.getStringExtra("token") != null) {
            server = intent.getStringExtra("server");
            token = intent.getStringExtra("token");
        }
        boolean driver = "conductor".equals(BuildConfig.ROLE);
        Notification ongoing = notification(CHANNEL_ON,
                driver ? "Jornada activa" : "Viaje en curso",
                driver ? "Compartiendo tu ubicación para recibir viajes." : "Te avisaremos cuando llegue tu taxi.",
                false);
        if (Build.VERSION.SDK_INT >= 29)
            startForeground(ONGOING, ongoing, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        else startForeground(ONGOING, ongoing);
        if (token.isEmpty()) {
            stopSelf();
            return START_NOT_STICKY;
        }
        startLocation();
        worker.removeCallbacksAndMessages(null);
        worker.post(this::poll);
        return START_NOT_STICKY;
    }

    private void startLocation() {
        if (listening) return;
        boolean fine = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        boolean coarse = checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
        if (!fine && !coarse) return;
        try {
            if (fine && locations.isProviderEnabled(LocationManager.GPS_PROVIDER))
                locations.requestLocationUpdates(LocationManager.GPS_PROVIDER, SEND_MS, 10, this, Looper.getMainLooper());
            if (locations.isProviderEnabled(LocationManager.NETWORK_PROVIDER))
                locations.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, SEND_MS, 10, this, Looper.getMainLooper());
            listening = true;
        } catch (SecurityException | IllegalArgumentException e) {
            listening = false;
        }
    }

    @Override
    public void onLocationChanged(Location location) {
        // Se conserva la lectura más precisa reciente.
        Location prev = last;
        if (prev == null || location.getAccuracy() <= prev.getAccuracy()
                || location.getTime() - prev.getTime() > 10000)
            last = location;
    }

    @Override
    public void onStatusChanged(String provider, int status, Bundle extras) {}

    @Override
    public void onProviderEnabled(String provider) {}

    @Override
    public void onProviderDisabled(String provider) {}

    /** Ciclo en segundo plano: envía la ubicación y consulta el viaje. */
    private void poll() {
        if (MainActivity.visible) {
            worker.postDelayed(this::poll, POLL_MS);
            return;
        }
        try {
            Location loc = last;
            long now = System.currentTimeMillis();
            if (loc != null && now - lastSent >= SEND_MS) {
                JSONObject data = new JSONObject()
                        .put("lat", loc.getLatitude())
                        .put("lng", loc.getLongitude())
                        .put("accuracy", (double) loc.getAccuracy());
                if (Build.VERSION.SDK_INT >= 31 ? loc.isMock() : loc.isFromMockProvider())
                    data.put("mock", true);
                request("POST", "/api/command", new JSONObject().put("action", "location").put("data", data).toString());
                lastSent = now;
            }
            String body = request("GET", "/api/state", null);
            if (body != null) watch(new JSONObject(body));
        } catch (SessionEnded e) {
            stopSelf();
            return;
        } catch (Exception e) {
            // Sin red: se reintenta en el siguiente ciclo.
        }
        worker.postDelayed(this::poll, POLL_MS);
    }

    /** Avisa de los cambios importantes del viaje y termina si ya no hay nada activo. */
    private void watch(JSONObject state) {
        JSONObject user = state.optJSONObject("user");
        JSONObject trip = state.optJSONObject("trip");
        String id = trip == null ? "" : trip.optString("id"), status = trip == null ? "" : trip.optString("status");
        boolean driver = "conductor".equals(BuildConfig.ROLE);
        if (driver && "requested".equals(status) && !id.equals(lastTrip))
            alert("Nuevo viaje disponible", trip.optString("origin") + " · $" + trip.optInt("estimate"));
        if (!driver && id.equals(lastTrip) && !status.equals(lastStatus)) {
            if ("accepted".equals(status)) alert("Tu conductor va en camino", "Abre Cerca para ver su ubicación");
            if ("arrived".equals(status)) alert("Tu taxi llegó", "Dale tu PIN al conductor al subir");
        }
        // Un viaje asignado que desaparece: el servidor dice en «last» cómo terminó.
        JSONObject ended = state.optJSONObject("last");
        if (!lastTrip.isEmpty() && !id.equals(lastTrip) && ended != null
                && lastTrip.equals(ended.optString("id")) && "cancelled".equals(ended.optString("status"))
                && ("accepted".equals(lastStatus) || "arrived".equals(lastStatus))) {
            JSONObject why = ended.optJSONObject("cancellation");
            String by = why == null ? "" : why.optString("by");
            if (!(driver ? "conductor" : "pasajero").equals(by))
                alert("El viaje fue cancelado", why == null ? "" : why.optString("reason", ""));
        }
        lastTrip = id;
        lastStatus = status;
        boolean online = user != null && user.optBoolean("online");
        boolean open = trip != null && !"completed".equals(status) && !"cancelled".equals(status);
        if (!(driver ? online || open : open)) stopSelf();
    }

    private static class SessionEnded extends Exception {}

    private String request(String method, String path, String json) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(server + path).openConnection();
        try {
            c.setRequestMethod(method);
            c.setConnectTimeout(10000);
            c.setReadTimeout(10000);
            c.setRequestProperty("Authorization", "Bearer " + token);
            if (json != null) {
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json");
                try (OutputStream out = c.getOutputStream()) {
                    out.write(json.getBytes(StandardCharsets.UTF_8));
                }
            }
            int code = c.getResponseCode();
            if (code == 401) throw new SessionEnded();
            if (code >= 400) return null;
            try (InputStream in = c.getInputStream()) {
                ByteArrayOutputStream buf = new ByteArrayOutputStream();
                byte[] chunk = new byte[8192];
                int n;
                while ((n = in.read(chunk)) > 0) buf.write(chunk, 0, n);
                return buf.toString("UTF-8");
            }
        } finally {
            c.disconnect();
        }
    }

    private Notification notification(String channel, String title, String text, boolean loud) {
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(this, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, channel)
                : new Notification.Builder(this);
        b.setSmallIcon(android.R.drawable.ic_menu_mylocation)
                .setContentTitle(title)
                .setContentText(text)
                .setContentIntent(tap)
                .setOngoing(!loud)
                .setAutoCancel(loud);
        if (loud && Build.VERSION.SDK_INT < 26)
            b.setPriority(Notification.PRIORITY_HIGH).setDefaults(Notification.DEFAULT_ALL);
        return b.build();
    }

    private void alert(String title, String text) {
        getSystemService(NotificationManager.class).notify(ALERT, notification(CHANNEL_ALERT, title, text, true));
    }

    @Override
    public void onDestroy() {
        try {
            locations.removeUpdates(this);
        } catch (Exception e) {
            // Nada que detener.
        }
        worker.removeCallbacksAndMessages(null);
        thread.quitSafely();
        super.onDestroy();
    }
}
