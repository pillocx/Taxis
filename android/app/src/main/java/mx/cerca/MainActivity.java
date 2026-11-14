package mx.cerca;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import com.google.android.gms.maps.CameraUpdateFactory;
import com.google.android.gms.maps.GoogleMap;
import com.google.android.gms.maps.MapView;
import com.google.android.gms.maps.model.BitmapDescriptorFactory;
import com.google.android.gms.maps.model.CircleOptions;
import com.google.android.gms.maps.model.LatLng;
import com.google.android.gms.maps.model.MarkerOptions;
import com.google.android.gms.maps.model.PolygonOptions;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Contenedor de la app de Cerca. Muestra la app web del servidor HTTPS y le
 * añade lo que solo el teléfono puede dar: permisos de ubicación y cámara,
 * selector de archivos para documentos, servicio de jornada en segundo plano
 * (GPS y avisos con la pantalla apagada) y mapa nativo de Google opcional.
 */
public class MainActivity extends Activity {
    private static final int REQ_LOCATION = 11, REQ_CAMERA = 12, REQ_FILE = 13, REQ_NOTIFY = 14;

    private WebView web;
    private FrameLayout root;
    private LinearLayout mapPanel;
    private MapView mapView;
    private GoogleMap map;
    private String server;
    private volatile String currentUrl = "";
    private GeolocationPermissions.Callback geoCallback;
    private String geoOrigin;
    private PermissionRequest cameraRequest;
    private ValueCallback<Uri[]> fileCallback;
    private boolean nativeLocationRequested;
    /** Con la app a la vista, la interfaz ya envía la ubicación y consulta el viaje. */
    static volatile boolean visible;

    @Override
    public void onCreate(Bundle saved) {
        super.onCreate(saved);
        root = new FrameLayout(this);
        setContentView(root);
        if ("conductor".equals(BuildConfig.ROLE))
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        server = baked() ? BuildConfig.SERVER_URL : getPreferences(0).getString("server", "");
        if (server.isEmpty()) configure();
        else openWeb();
        askNotifications();
    }

    private boolean baked() {
        return !BuildConfig.SERVER_URL.isEmpty();
    }

    private String mapsKey() {
        try {
            String key = getPackageManager()
                    .getApplicationInfo(getPackageName(), PackageManager.GET_META_DATA)
                    .metaData.getString("com.google.android.geo.API_KEY", "");
            return key == null ? "" : key;
        } catch (Exception e) {
            return "";
        }
    }

    private boolean granted(String permission) {
        return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    /** Android 13+: el aviso de «jornada activa» necesita permiso de notificaciones. */
    private void askNotifications() {
        if (Build.VERSION.SDK_INT >= 33 && !granted(Manifest.permission.POST_NOTIFICATIONS))
            requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFY);
    }

    private boolean valid(String value) {
        Uri u = Uri.parse(value);
        return "https".equals(u.getScheme()) && u.getHost() != null && u.getUserInfo() == null
                && u.getQuery() == null && u.getFragment() == null
                && (u.getPath() == null || u.getPath().isEmpty() || "/".equals(u.getPath()));
    }

    private void configure() {
        EditText input = new EditText(this);
        input.setHint("https://app.tudominio.mx");
        input.setInputType(17);
        input.setText(server);
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle("Servidor de Cerca")
                .setMessage("Escribe la dirección HTTPS que te dio la central.")
                .setView(input)
                .setCancelable(false)
                .setPositiveButton("Conectar", null)
                .create();
        dialog.setOnShowListener(v -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(w -> {
            String value = input.getText().toString().trim().replaceAll("/+$", "");
            if (!valid(value)) {
                input.setError("Usa una dirección https:// sin ruta ni parámetros");
                return;
            }
            server = value;
            getPreferences(0).edit().putString("server", server).apply();
            dialog.dismiss();
            openWeb();
        }));
        dialog.show();
    }

    private boolean sameOrigin(Uri u) {
        Uri allowed = Uri.parse(server);
        return u != null && "https".equals(u.getScheme()) && allowed.getHost() != null
                && allowed.getHost().equals(u.getHost()) && allowed.getPort() == u.getPort();
    }

    private void openWeb() {
        if (web != null) web.destroy();
        root.removeAllViews();
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        root.addView(layout, new FrameLayout.LayoutParams(-1, -1));
        // La barra nativa solo aparece si aporta algo.
        LinearLayout bar = new LinearLayout(this);
        if (!mapsKey().isEmpty()) {
            Button maps = new Button(this);
            maps.setText("Mapa con tráfico");
            bar.addView(maps, new LinearLayout.LayoutParams(0, -2, 1));
            maps.setOnClickListener(v -> openMap());
        }
        if (!baked()) {
            Button config = new Button(this);
            config.setText("Servidor");
            bar.addView(config);
            config.setOnClickListener(v -> configure());
        }
        if (bar.getChildCount() > 0) layout.addView(bar);

        web = new WebView(this);
        layout.addView(web, new LinearLayout.LayoutParams(-1, 0, 1));
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setGeolocationEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.addJavascriptInterface(new Bridge(), "CercaNative");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                currentUrl = url;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (sameOrigin(u)) return false;
                // Pagos, mapas, llamadas y WhatsApp se abren fuera de la app.
                String scheme = u.getScheme();
                if ("https".equals(scheme) || "tel".equals(scheme) || "mailto".equals(scheme)
                        || "sms".equals(scheme) || "whatsapp".equals(scheme)) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, u));
                    } catch (Exception e) {
                        // Sin aplicación para abrirlo.
                    }
                }
                return true;
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setPositiveButton("Confirmar", (d, w) -> result.confirm())
                        .setNegativeButton("Volver", (d, w) -> result.cancel())
                        .setOnCancelListener(d -> result.cancel())
                        .show();
                return true;
            }

            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                if (!sameOrigin(Uri.parse(origin))) {
                    callback.invoke(origin, false, false);
                    return;
                }
                if (granted(Manifest.permission.ACCESS_FINE_LOCATION)) {
                    callback.invoke(origin, true, false);
                    return;
                }
                geoCallback = callback;
                geoOrigin = origin;
                requestPermissions(new String[] {Manifest.permission.ACCESS_FINE_LOCATION,
                        Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_LOCATION);
            }

            /** Cámara para la selfie: solo para nuestro servidor. */
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                runOnUiThread(() -> {
                    boolean video = false;
                    for (String r : request.getResources())
                        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) video = true;
                    if (!video || !sameOrigin(request.getOrigin())) {
                        request.deny();
                        return;
                    }
                    if (granted(Manifest.permission.CAMERA)) {
                        request.grant(new String[] {PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                        return;
                    }
                    cameraRequest = request;
                    requestPermissions(new String[] {Manifest.permission.CAMERA}, REQ_CAMERA);
                });
            }

            /** Selector de archivos para subir documentos (galería, cámara o PDF). */
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                try {
                    Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
                    pick.addCategory(Intent.CATEGORY_OPENABLE);
                    pick.setType("*/*");
                    pick.putExtra(Intent.EXTRA_MIME_TYPES, new String[] {"image/*", "application/pdf"});
                    startActivityForResult(Intent.createChooser(pick, "Elige el documento"), REQ_FILE);
                } catch (Exception e) {
                    fileCallback = null;
                    callback.onReceiveValue(null);
                    return false;
                }
                return true;
            }
        });
        web.loadUrl(server + "/" + BuildConfig.ROLE);
    }

    /** Puente con la app web: arranca o detiene el servicio de jornada. */
    private class Bridge {
        @JavascriptInterface
        public void sync(String token, boolean active) {
            if (!sameOrigin(Uri.parse(currentUrl))) return;
            runOnUiThread(() -> {
                Intent intent = new Intent(MainActivity.this, TripService.class);
                boolean location = granted(Manifest.permission.ACCESS_FINE_LOCATION)
                        || granted(Manifest.permission.ACCESS_COARSE_LOCATION);
                if (token != null && !token.isEmpty() && active && location) {
                    intent.putExtra("server", server);
                    intent.putExtra("token", token);
                    try {
                        if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent);
                        else startService(intent);
                    } catch (Exception e) {
                        // Android no permite iniciarlo ahora (app en segundo plano).
                    }
                } else stopService(intent);
            });
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code != REQ_FILE || fileCallback == null) return;
        Uri[] files = null;
        if (result == RESULT_OK && data != null && data.getData() != null)
            files = new Uri[] {data.getData()};
        fileCallback.onReceiveValue(files);
        fileCallback = null;
    }

    private void openMap() {
        if (mapsKey().isEmpty()) return;
        web.evaluateJavascript("JSON.stringify(window.cercaMapData||{})", value -> {
            try {
                JSONObject data = new JSONObject(new JSONArray("[" + value + "]").getString(0));
                showMap(data);
            } catch (Exception e) {
                new AlertDialog.Builder(this)
                        .setMessage("Inicia sesión para ver el mapa.")
                        .setPositiveButton("Aceptar", null)
                        .show();
            }
        });
    }

    private LatLng point(JSONObject p) {
        if (p == null || !p.has("lat") || !p.has("lng")) return null;
        return new LatLng(p.optDouble("lat"), p.optDouble("lng"));
    }

    private void showMap(JSONObject data) {
        closeMap();
        mapPanel = new LinearLayout(this);
        mapPanel.setOrientation(LinearLayout.VERTICAL);
        mapPanel.setBackgroundColor(0xFFFFFFFF);
        root.addView(mapPanel, new FrameLayout.LayoutParams(-1, -1));
        Button back = new Button(this);
        back.setText("← Volver");
        mapPanel.addView(back);
        back.setOnClickListener(v -> closeMap());
        TextView note = new TextView(this);
        note.setText("Puntos del viaje al abrir el mapa, con tráfico en tiempo real.");
        note.setPadding(20, 12, 20, 12);
        mapPanel.addView(note);
        mapView = new MapView(this);
        mapPanel.addView(mapView, new LinearLayout.LayoutParams(-1, 0, 1));
        mapView.onCreate(null);
        mapView.onResume();
        mapView.getMapAsync(m -> {
            map = m;
            m.getUiSettings().setZoomControlsEnabled(true);
            m.setTrafficEnabled(true);
            JSONObject trip = data.optJSONObject("trip");
            LatLng pickup = point(trip == null ? null : trip.optJSONObject("pickup"));
            LatLng destination = point(trip == null ? null : trip.optJSONObject("destination"));
            LatLng location = point(data.optJSONObject("location"));
            marker(m, pickup, "Recogida", BitmapDescriptorFactory.HUE_AZURE);
            marker(m, destination, "Destino", BitmapDescriptorFactory.HUE_ROSE);
            marker(m, point(trip == null ? null : trip.optJSONObject("driverLocation")), "Conductor",
                    BitmapDescriptorFactory.HUE_ORANGE);
            JSONArray zones = data.optJSONArray("zones");
            if (zones != null)
                for (int i = 0; i < zones.length(); i++) {
                    JSONObject z = zones.optJSONObject(i);
                    if (z == null || !z.optBoolean("enabled")) continue;
                    int color = "restricted".equals(z.optString("purpose")) ? 0xFFEF5C81 : 0xFF3E64ED;
                    int fill = (color & 0xffffff) | 0x22000000;
                    if ("circle".equals(z.optString("shape"))) {
                        LatLng center = point(z.optJSONObject("center"));
                        if (center != null)
                            m.addCircle(new CircleOptions().center(center).radius(z.optDouble("radius"))
                                    .strokeColor(color).fillColor(fill));
                    } else {
                        PolygonOptions polygon = new PolygonOptions().strokeColor(color).fillColor(fill);
                        JSONArray vertices = z.optJSONArray("vertices");
                        if (vertices != null)
                            for (int j = 0; j < vertices.length(); j++) {
                                LatLng p = point(vertices.optJSONObject(j));
                                if (p != null) polygon.add(p);
                            }
                        if (polygon.getPoints().size() >= 3) m.addPolygon(polygon);
                    }
                }
            LatLng center = pickup != null ? pickup : location != null ? location : new LatLng(20.12, -98.74);
            m.moveCamera(CameraUpdateFactory.newLatLngZoom(center, 15));
            enableLocation();
        });
    }

    private void marker(GoogleMap m, LatLng p, String name, float hue) {
        if (p != null)
            m.addMarker(new MarkerOptions().position(p).title(name).icon(BitmapDescriptorFactory.defaultMarker(hue)));
    }

    private void enableLocation() {
        if (map == null) return;
        if (granted(Manifest.permission.ACCESS_FINE_LOCATION) || granted(Manifest.permission.ACCESS_COARSE_LOCATION)) {
            try {
                map.setMyLocationEnabled(true);
            } catch (SecurityException e) {
                // Permiso retirado.
            }
        } else {
            nativeLocationRequested = true;
            requestPermissions(new String[] {Manifest.permission.ACCESS_FINE_LOCATION,
                    Manifest.permission.ACCESS_COARSE_LOCATION}, REQ_LOCATION);
        }
    }

    private void closeMap() {
        if (mapView != null) {
            mapView.onPause();
            mapView.onDestroy();
            mapView = null;
        }
        if (mapPanel != null) root.removeView(mapPanel);
        mapPanel = null;
        map = null;
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == REQ_CAMERA && cameraRequest != null) {
            if (granted(Manifest.permission.CAMERA))
                cameraRequest.grant(new String[] {PermissionRequest.RESOURCE_VIDEO_CAPTURE});
            else cameraRequest.deny();
            cameraRequest = null;
            return;
        }
        if (code != REQ_LOCATION) return;
        boolean ok = granted(Manifest.permission.ACCESS_FINE_LOCATION)
                || granted(Manifest.permission.ACCESS_COARSE_LOCATION);
        if (geoCallback != null) {
            geoCallback.invoke(geoOrigin, ok, false);
            geoCallback = null;
        }
        if (nativeLocationRequested) {
            nativeLocationRequested = false;
            if (ok) enableLocation();
        }
    }

    @Override
    public void onBackPressed() {
        if (mapPanel != null) closeMap();
        else if (web != null && web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onResume() {
        super.onResume();
        visible = true;
        if (mapView != null) mapView.onResume();
    }

    @Override
    protected void onPause() {
        visible = false;
        if (mapView != null) mapView.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        closeMap();
        if (web != null) web.destroy();
        super.onDestroy();
    }

    @Override
    public void onLowMemory() {
        super.onLowMemory();
        if (mapView != null) mapView.onLowMemory();
    }
}
