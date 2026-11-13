let loading;
export async function googleMap(
  node,
  { location, pickup, destination, zones = [], driver, track = [], onPick },
) {
  const { googleMapsKey } = await fetch("/config").then((r) => r.json());
  if (!googleMapsKey) {
    node.innerHTML =
      '<div class="map-placeholder"><span class="eyebrow">Mapa pendiente de configuración</span><h2>Google Maps</h2><p>Configura GOOGLE_MAPS_WEB_KEY en el servidor. Mientras tanto puedes usar GPS y coordenadas en el formulario. No se muestran calles ficticias.</p></div>';
    return null;
  }
  loading ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src =
      "https://maps.googleapis.com/maps/api/js?key=" +
      encodeURIComponent(googleMapsKey) +
      "&loading=async";
    s.onload = resolve;
    s.onerror = () => reject(Error("Google Maps no disponible"));
    document.head.append(s);
  });
  await loading;
  const map = new google.maps.Map(node, {
    center: pickup || location || { lat: 20.12, lng: -98.74 },
    zoom: 15,
    disableDefaultUI: true,
    zoomControl: true,
    gestureHandling: "greedy",
    styles: [{ featureType: "poi.business", stylers: [{ visibility: "off" }] }],
  });
  map.cercaMarkers = {};
  for (const [p, title, color] of [
    [location, "Tu ubicación", "#3e64ed"],
    [pickup, "Recogida", "#3e64ed"],
    [destination, "Destino", "#ef5c81"],
    [driver, "Conductor", "#f1a641"],
  ])
    if (p)
      map.cercaMarkers[
        title === "Tu ubicación"
          ? "location"
          : title === "Conductor"
            ? "driver"
            : title
      ] = new google.maps.Marker({
        map,
        position: p,
        title,
        icon: {
          path: google.maps.SymbolPath.CIRCLE,
          scale: 9,
          fillColor: color,
          fillOpacity: 1,
          strokeColor: "white",
          strokeWeight: 3,
        },
      });
  for (const z of zones.filter((z) => z.enabled)) {
    const opts = {
      map,
      strokeColor: z.purpose === "restricted" ? "#ef5c81" : "#3e64ed",
      fillOpacity: 0.12,
      strokeWeight: 2,
    };
    if (z.shape === "circle")
      new google.maps.Circle({ ...opts, center: z.center, radius: z.radius });
    else new google.maps.Polygon({ ...opts, paths: z.vertices });
  }
  if (track.length > 1)
    new google.maps.Polyline({
      map,
      path: track,
      strokeColor: "#3e64ed",
      strokeWeight: 5,
    });
  const traffic = new google.maps.TrafficLayer();
  traffic.setMap(map);
  map.addListener("click", (e) =>
    onPick?.({ lat: e.latLng.lat(), lng: e.latLng.lng() }),
  );
  return map;
}
