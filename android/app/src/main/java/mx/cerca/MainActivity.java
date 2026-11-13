package mx.cerca;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.GeolocationPermissions;
import android.webkit.JsResult;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.*;
import android.view.*;
import com.google.android.gms.maps.*;
import com.google.android.gms.maps.model.*;
import org.json.*;

/** Contenedor de la app web de Cerca (HTTPS) con mapa nativo de Google opcional. */
public class MainActivity extends Activity {
    private WebView web;
    private FrameLayout root;
    private LinearLayout mapPanel;
    private MapView mapView;
    private String server;
    private GeolocationPermissions.Callback geoCallback;
    private String geoOrigin;
    private boolean nativeLocationRequested;
    private GoogleMap map;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        root=new FrameLayout(this);setContentView(root);
        // El conductor necesita la pantalla encendida para recibir ofertas.
        if("conductor".equals(BuildConfig.ROLE))getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        // En compilaciones de distribución el servidor queda fijo (CERCA_SERVER_URL).
        server=baked()?BuildConfig.SERVER_URL:getPreferences(0).getString("server", "");
        if(server.isEmpty())configure();else openWeb();
    }
    private boolean baked(){return !BuildConfig.SERVER_URL.isEmpty();}
    private String mapsKey(){try{String key=getPackageManager().getApplicationInfo(getPackageName(),PackageManager.GET_META_DATA).metaData.getString("com.google.android.geo.API_KEY", "");return key==null?"":key;}catch(Exception e){return "";}}
    private boolean valid(String value) {
        Uri u=Uri.parse(value);
        return "https".equals(u.getScheme())&&u.getHost()!=null&&u.getUserInfo()==null&&u.getQuery()==null&&u.getFragment()==null&&(u.getPath()==null||u.getPath().isEmpty()||"/".equals(u.getPath()));
    }
    private void configure() {
        EditText input=new EditText(this);input.setHint("https://demo.tudominio.mx");input.setInputType(17);input.setText(server);
        AlertDialog dialog=new AlertDialog.Builder(this).setTitle("Servidor compartido Cerca").setMessage("Introduce la misma URL HTTPS en pasajero y conductor.").setView(input).setCancelable(false).setPositiveButton("Conectar",null).create();
        dialog.setOnShowListener(v->dialog.getButton(-1).setOnClickListener(w->{String value=input.getText().toString().trim().replaceAll("/+$", "");if(!valid(value)){input.setError("Usa un origen HTTPS, sin ruta ni parámetros");return;}server=value;getPreferences(0).edit().putString("server",server).apply();dialog.dismiss();openWeb();}));dialog.show();
    }
    private void openWeb() {
        if(web!=null)web.destroy();root.removeAllViews();
        LinearLayout layout=new LinearLayout(this);layout.setOrientation(1);root.addView(layout,new FrameLayout.LayoutParams(-1,-1));
        // La barra nativa solo aparece si aporta algo: mapa de Google con clave, o servidor configurable.
        LinearLayout bar=new LinearLayout(this);
        if(!mapsKey().isEmpty()){Button maps=new Button(this);maps.setText("Mapa con tráfico");bar.addView(maps,new LinearLayout.LayoutParams(0,-2,1));maps.setOnClickListener(v->openMap());}
        if(!baked()){Button config=new Button(this);config.setText("Servidor");bar.addView(config);config.setOnClickListener(v->configure());}
        if(bar.getChildCount()>0)layout.addView(bar);
        web=new WebView(this);layout.addView(web,new LinearLayout.LayoutParams(-1,0,1));
        web.getSettings().setJavaScriptEnabled(true);web.getSettings().setDomStorageEnabled(true);web.getSettings().setGeolocationEnabled(true);web.getSettings().setAllowFileAccess(false);web.getSettings().setAllowContentAccess(false);web.getSettings().setMixedContentMode(0);
        web.setWebViewClient(new WebViewClient(){@Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request){Uri u=request.getUrl();if(sameOrigin(u))return false;String scheme=u.getScheme();if("https".equals(scheme)||"tel".equals(scheme)||"mailto".equals(scheme)||"sms".equals(scheme)){try{startActivity(new Intent(Intent.ACTION_VIEW,u));}catch(Exception e){}}return true;}});
        web.setWebChromeClient(new WebChromeClient(){@Override public boolean onJsConfirm(WebView view,String url,String message,JsResult result){new AlertDialog.Builder(MainActivity.this).setMessage(message).setPositiveButton("Confirmar",(dialog,which)->result.confirm()).setNegativeButton("Volver",(dialog,which)->result.cancel()).setOnCancelListener(dialog->result.cancel()).show();return true;}@Override public void onGeolocationPermissionsShowPrompt(String origin,GeolocationPermissions.Callback callback){if(!sameOrigin(Uri.parse(origin))){callback.invoke(origin,false,false);return;}if(checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)==PackageManager.PERMISSION_GRANTED){callback.invoke(origin,true,false);return;}geoCallback=callback;geoOrigin=origin;requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION,Manifest.permission.ACCESS_COARSE_LOCATION},11);}});
        web.loadUrl(server+"/"+BuildConfig.ROLE);
    }
    private boolean sameOrigin(Uri u){Uri allowed=Uri.parse(server);return "https".equals(u.getScheme())&&allowed.getHost().equals(u.getHost())&&allowed.getPort()==u.getPort();}
    private void openMap(){
        if(mapsKey().isEmpty())return;
        web.evaluateJavascript("JSON.stringify(window.cercaMapData||{})", value->{try{JSONObject data=new JSONObject(new JSONArray("["+value+"]").getString(0));showMap(data);}catch(Exception e){new AlertDialog.Builder(this).setMessage("Inicia sesión y abre un viaje para cargar sus puntos.").setPositiveButton("Aceptar",null).show();}});
    }
    private LatLng point(JSONObject p){if(p==null||!p.has("lat")||!p.has("lng"))return null;return new LatLng(p.optDouble("lat"),p.optDouble("lng"));}
    private void showMap(JSONObject data){
        if(mapView!=null){mapView.onPause();mapView.onDestroy();root.removeView(mapPanel);}
        mapPanel=new LinearLayout(this);mapPanel.setOrientation(1);mapPanel.setBackgroundColor(0xFFFFFFFF);root.addView(mapPanel,new FrameLayout.LayoutParams(-1,-1));
        Button back=new Button(this);back.setText("← Volver al viaje · actualizar datos");mapPanel.addView(back);back.setOnClickListener(v->closeMap());
        TextView note=new TextView(this);note.setText("Puntos del viaje al abrir el mapa. Usa Mi ubicación para tu GPS; vuelve y abre para actualizar al conductor.");note.setPadding(20,12,20,12);mapPanel.addView(note);
        mapView=new MapView(this);mapPanel.addView(mapView,new LinearLayout.LayoutParams(-1,0,1));mapView.onCreate(null);mapView.onResume();mapView.getMapAsync(m->{map=m;m.getUiSettings().setZoomControlsEnabled(true);m.setTrafficEnabled(true);
            JSONObject trip=data.optJSONObject("trip");LatLng pickup=point(trip==null?null:trip.optJSONObject("pickup")),destination=point(trip==null?null:trip.optJSONObject("destination")),location=point(data.optJSONObject("location"));
            marker(m,pickup,"Recogida",BitmapDescriptorFactory.HUE_AZURE);marker(m,destination,"Destino",BitmapDescriptorFactory.HUE_ROSE);marker(m,point(trip==null?null:trip.optJSONObject("driverLocation")),"Conductor al abrir",BitmapDescriptorFactory.HUE_ORANGE);
            JSONArray zones=data.optJSONArray("zones");if(zones!=null)for(int i=0;i<zones.length();i++){JSONObject z=zones.optJSONObject(i);if(z==null||!z.optBoolean("enabled"))continue;int color="restricted".equals(z.optString("purpose"))?0xFFEF5C81:0xFF3E64ED;if("circle".equals(z.optString("shape"))){LatLng center=point(z.optJSONObject("center"));if(center!=null)m.addCircle(new CircleOptions().center(center).radius(z.optDouble("radius")).strokeColor(color).fillColor((color&0xffffff)|0x22000000));}else{PolygonOptions polygon=new PolygonOptions().strokeColor(color).fillColor((color&0xffffff)|0x22000000);JSONArray vertices=z.optJSONArray("vertices");if(vertices!=null)for(int j=0;j<vertices.length();j++){LatLng p=point(vertices.optJSONObject(j));if(p!=null)polygon.add(p);}if(polygon.getPoints().size()>=3)m.addPolygon(polygon);}}
            LatLng center=pickup!=null?pickup:location!=null?location:new LatLng(20.12,-98.74);m.moveCamera(CameraUpdateFactory.newLatLngZoom(center,15));enableLocation();
        });
    }
    private void marker(GoogleMap m,LatLng p,String name,float hue){if(p!=null)m.addMarker(new MarkerOptions().position(p).title(name).icon(BitmapDescriptorFactory.defaultMarker(hue)));}
    private void enableLocation(){if(map==null)return;if(checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)==PackageManager.PERMISSION_GRANTED||checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)==PackageManager.PERMISSION_GRANTED){try{map.setMyLocationEnabled(true);}catch(SecurityException e){}}else{nativeLocationRequested=true;requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION,Manifest.permission.ACCESS_COARSE_LOCATION},11);}}
    private void closeMap(){if(mapView!=null){mapView.onPause();mapView.onDestroy();mapView=null;}if(mapPanel!=null)root.removeView(mapPanel);mapPanel=null;map=null;}
    @Override public void onRequestPermissionsResult(int code,String[] permissions,int[] results){super.onRequestPermissionsResult(code,permissions,results);boolean granted=checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)==PackageManager.PERMISSION_GRANTED||checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)==PackageManager.PERMISSION_GRANTED;if(geoCallback!=null){geoCallback.invoke(geoOrigin,granted,false);geoCallback=null;}if(nativeLocationRequested){nativeLocationRequested=false;if(granted)enableLocation();}}
    @Override public void onBackPressed(){if(mapPanel!=null)closeMap();else if(web!=null&&web.canGoBack())web.goBack();else super.onBackPressed();}
    @Override protected void onResume(){super.onResume();if(mapView!=null)mapView.onResume();}
    @Override protected void onPause(){if(mapView!=null)mapView.onPause();super.onPause();}
    @Override protected void onDestroy(){closeMap();if(web!=null)web.destroy();super.onDestroy();}
    @Override public void onLowMemory(){super.onLowMemory();if(mapView!=null)mapView.onLowMemory();}
}
