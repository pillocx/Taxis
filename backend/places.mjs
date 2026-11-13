// Búsqueda de direcciones y distancia por calles mediante servicios
// externos opcionales. Si no están configurados o fallan, la app sigue
// funcionando con puntos marcados en el mapa y distancia estimada.
const TIMEOUT_MS = 5000;

export function places({
  geocoderUrl = "",
  routingUrl = "",
  center = { lat: 20.12, lng: -98.74 },
  country = "mx",
  userAgent = "CercaTaxis/1.0",
  fetchImpl = fetch,
} = {}) {
  const cache = new Map();
  let queue = Promise.resolve(),
    last = 0;

  const remember = (key, value) => {
    cache.set(key, value);
    if (cache.size > 1000) cache.delete(cache.keys().next().value);
    return value;
  };
  async function json(url) {
    const r = await fetchImpl(url, {
      headers: { "User-Agent": userAgent, Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!r.ok) throw Error("HTTP " + r.status);
    return r.json();
  }
  /** Los geocodificadores públicos exigen un máximo de 1 consulta por segundo. */
  function throttled(url) {
    const run = queue.then(async () => {
      const wait = last + 1000 - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      last = Date.now();
      return json(url);
    });
    queue = run.catch(() => {});
    return run;
  }
  function label(item) {
    const a = item.address || {},
      street = [a.road || a.pedestrian || item.name, a.house_number]
        .filter(Boolean)
        .join(" "),
      area = a.neighbourhood || a.suburb || a.quarter || a.village || "",
      city = a.city || a.town || a.municipality || "",
      parts = String(item.display_name || "").split(", ");
    return {
      name: item.name || street || parts[0] || "Punto marcado",
      detail:
        [item.name && street !== item.name ? street : "", area, city]
          .filter(Boolean)
          .join(", ") || parts.slice(1, 3).join(", "),
    };
  }

  return {
    enabled: { search: !!geocoderUrl, route: !!routingUrl },
    async search(q) {
      q = String(q || "")
        .trim()
        .slice(0, 120);
      if (!geocoderUrl || q.length < 3) return [];
      const key = "s:" + q.toLowerCase();
      if (cache.has(key)) return cache.get(key);
      const box = [
        center.lng - 0.35,
        center.lat + 0.35,
        center.lng + 0.35,
        center.lat - 0.35,
      ].join(",");
      try {
        const items = await throttled(
          `${geocoderUrl}/search?format=jsonv2&addressdetails=1&limit=6&accept-language=es&countrycodes=${country}&viewbox=${box}&q=${encodeURIComponent(q)}`,
        );
        return remember(
          key,
          (Array.isArray(items) ? items : [])
            .map((i) => ({ ...label(i), lat: Number(i.lat), lng: Number(i.lon) }))
            .filter((i) => Number.isFinite(i.lat) && Number.isFinite(i.lng)),
        );
      } catch {
        return [];
      }
    },
    async reverse(p) {
      if (!geocoderUrl) return null;
      const key = `r:${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
      if (cache.has(key)) return cache.get(key);
      try {
        const item = await throttled(
          `${geocoderUrl}/reverse?format=jsonv2&addressdetails=1&zoom=18&accept-language=es&lat=${p.lat}&lon=${p.lng}`,
        );
        return remember(key, item?.error ? null : label(item));
      } catch {
        return null;
      }
    },
    /** Distancia y duración por calles (API compatible con OSRM). */
    async route(a, b) {
      if (!routingUrl) return null;
      try {
        const data = await json(
          `${routingUrl}/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=false`,
        );
        const r = data?.routes?.[0];
        return r && Number.isFinite(r.distance) && Number.isFinite(r.duration)
          ? { meters: r.distance, seconds: r.duration }
          : null;
      } catch {
        return null;
      }
    },
  };
}
