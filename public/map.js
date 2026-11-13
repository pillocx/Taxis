// Mapa con una misma interfaz para dos proveedores:
// Leaflet + teselas (por defecto) o Google Maps si hay clave configurada.
const COLORS = {
  me: "#3e64ed",
  pickup: "#182449",
  destination: "#ef5c81",
  driver: "#f1a641",
  vertex: "#182449",
};
const esc = (x) =>
  String(x ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
const loaders = {};
function script(src) {
  return (loaders[src] ??= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.onload = resolve;
    s.onerror = () => {
      delete loaders[src];
      reject(Error("No se pudo cargar el mapa. Revisa tu conexión."));
    };
    document.head.append(s);
  }));
}
const zoneStyle = (z) => ({
  color: z.purpose === "restricted" ? COLORS.destination : COLORS.me,
  weight: 2,
  fillOpacity: 0.08,
});

/**
 * createMap(node, config, onClick) → { update, fit, resize }
 * update({ markers:[{id,lat,lng,kind,label,title}], zones, track })
 */
export function createMap(node, config, onClick) {
  return config.googleMapsKey
    ? googleMap(node, config, onClick)
    : leafletMap(node, config, onClick);
}

async function leafletMap(node, config, onClick) {
  if (!document.querySelector("link[data-leaflet]")) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "/vendor/leaflet/leaflet.css";
    link.dataset.leaflet = "1";
    document.head.append(link);
  }
  await script("/vendor/leaflet/leaflet.js");
  const L = window.L,
    map = L.map(node, { zoomControl: false }).setView(
      [config.center.lat, config.center.lng],
      14,
    );
  map.attributionControl.setPrefix(false);
  L.control.zoom({ position: "bottomright" }).addTo(map);
  if (config.tiles)
    L.tileLayer(config.tiles, {
      maxZoom: 19,
      attribution: config.tileAttribution,
    }).addTo(map);
  map.on("click", (e) => onClick?.({ lat: e.latlng.lat, lng: e.latlng.lng }));
  const markers = new Map();
  let zoneKey = "",
    zoneLayers = [],
    line = null;
  return {
    update({ markers: list = [], zones = [], track = [] }) {
      const seen = new Set();
      for (const m of list) {
        seen.add(m.id);
        const signature = m.kind + "|" + (m.label ?? "");
        let marker = markers.get(m.id);
        if (marker && marker.signature !== signature) {
          marker.remove();
          marker = null;
        }
        if (!marker) {
          marker = L.marker([m.lat, m.lng], {
            icon: L.divIcon({
              className: "",
              html: `<span class="pin pin-${m.kind}">${esc(m.label)}</span>`,
              iconSize: [30, 30],
              iconAnchor: [15, 15],
            }),
            title: m.title || "",
            keyboard: false,
            interactive: !!m.title,
            zIndexOffset: m.kind === "me" ? -100 : 0,
          }).addTo(map);
          marker.signature = signature;
          markers.set(m.id, marker);
        } else marker.setLatLng([m.lat, m.lng]);
      }
      for (const [id, marker] of markers)
        if (!seen.has(id)) {
          marker.remove();
          markers.delete(id);
        }
      const key = JSON.stringify(zones);
      if (key !== zoneKey) {
        zoneKey = key;
        zoneLayers.forEach((layer) => layer.remove());
        zoneLayers = zones.map((z) =>
          (z.shape === "circle"
            ? L.circle([z.center.lat, z.center.lng], {
                radius: z.radius,
                ...zoneStyle(z),
                interactive: false,
              })
            : L.polygon(
                z.vertices.map((v) => [v.lat, v.lng]),
                { ...zoneStyle(z), interactive: false },
              )
          ).addTo(map),
        );
      }
      const path = track.map((p) => [p.lat, p.lng]);
      if (path.length > 1) {
        if (line) line.setLatLngs(path);
        else
          line = L.polyline(path, {
            color: COLORS.me,
            weight: 5,
            opacity: 0.8,
            interactive: false,
          }).addTo(map);
      } else if (line) {
        line.remove();
        line = null;
      }
    },
    fit(points) {
      const list = points.filter(Boolean);
      if (list.length === 1)
        map.setView([list[0].lat, list[0].lng], Math.max(map.getZoom(), 15));
      else if (list.length > 1)
        map.fitBounds(
          L.latLngBounds(list.map((p) => [p.lat, p.lng])),
          { padding: [48, 48], maxZoom: 16 },
        );
    },
    resize() {
      map.invalidateSize();
    },
  };
}

async function googleMap(node, config, onClick) {
  await script(
    "https://maps.googleapis.com/maps/api/js?key=" +
      encodeURIComponent(config.googleMapsKey),
  );
  const G = window.google.maps,
    map = new G.Map(node, {
      center: config.center,
      zoom: 14,
      disableDefaultUI: true,
      zoomControl: true,
      gestureHandling: "greedy",
      clickableIcons: false,
      styles: [{ featureType: "poi.business", stylers: [{ visibility: "off" }] }],
    });
  new G.TrafficLayer().setMap(map);
  map.addListener("click", (e) =>
    onClick?.({ lat: e.latLng.lat(), lng: e.latLng.lng() }),
  );
  const markers = new Map();
  let zoneKey = "",
    zoneLayers = [],
    line = null;
  return {
    update({ markers: list = [], zones = [], track = [] }) {
      const seen = new Set();
      for (const m of list) {
        seen.add(m.id);
        const signature = m.kind + "|" + (m.label ?? "");
        let marker = markers.get(m.id);
        if (marker && marker.signature !== signature) {
          marker.setMap(null);
          marker = null;
        }
        if (!marker) {
          marker = new G.Marker({
            map,
            position: m,
            title: m.title || "",
            label: m.label
              ? { text: String(m.label), color: "white", fontSize: "11px" }
              : undefined,
            zIndex: m.kind === "me" ? 1 : 10,
            icon: {
              path: G.SymbolPath.CIRCLE,
              scale: m.kind === "me" ? 8 : 11,
              fillColor: COLORS[m.kind] || COLORS.me,
              fillOpacity: 1,
              strokeColor: "white",
              strokeWeight: 3,
            },
          });
          marker.signature = signature;
          markers.set(m.id, marker);
        } else marker.setPosition(m);
      }
      for (const [id, marker] of markers)
        if (!seen.has(id)) {
          marker.setMap(null);
          markers.delete(id);
        }
      const key = JSON.stringify(zones);
      if (key !== zoneKey) {
        zoneKey = key;
        zoneLayers.forEach((layer) => layer.setMap(null));
        zoneLayers = zones.map((z) => {
          const s = zoneStyle(z),
            options = {
              map,
              strokeColor: s.color,
              strokeWeight: s.weight,
              fillColor: s.color,
              fillOpacity: s.fillOpacity,
              clickable: false,
            };
          return z.shape === "circle"
            ? new G.Circle({ ...options, center: z.center, radius: z.radius })
            : new G.Polygon({ ...options, paths: z.vertices });
        });
      }
      if (track.length > 1) {
        if (line) line.setPath(track);
        else
          line = new G.Polyline({
            map,
            path: track,
            strokeColor: COLORS.me,
            strokeWeight: 5,
            clickable: false,
          });
      } else if (line) {
        line.setMap(null);
        line = null;
      }
    },
    fit(points) {
      const list = points.filter(Boolean);
      if (list.length === 1) {
        map.setCenter(list[0]);
        map.setZoom(Math.max(map.getZoom(), 15));
      } else if (list.length > 1) {
        const bounds = new G.LatLngBounds();
        list.forEach((p) => bounds.extend(p));
        map.fitBounds(bounds, 48);
      }
    },
    resize() {},
  };
}
