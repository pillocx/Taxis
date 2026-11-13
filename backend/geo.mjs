// Geometría sobre coordenadas WGS84. Sin dependencias.
export const fail = (status, message) =>
  Object.assign(new Error(message), { status });

export function point(p) {
  if (
    !p ||
    typeof p.lat !== "number" ||
    typeof p.lng !== "number" ||
    !Number.isFinite(p.lat) ||
    !Number.isFinite(p.lng) ||
    Math.abs(p.lat) > 90 ||
    Math.abs(p.lng) > 180
  )
    throw fail(400, "Coordenadas inválidas");
  return { lat: p.lat, lng: p.lng };
}

const rad = (x) => (x * Math.PI) / 180;

/** Distancia en metros entre dos puntos (haversine). */
export function distance(a, b) {
  const dlat = rad(b.lat - a.lat),
    dlng = rad(b.lng - a.lng),
    h =
      Math.sin(dlat / 2) ** 2 +
      Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dlng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/** ¿El punto está dentro de la zona (círculo o polígono)? */
export function inside(p, z) {
  if (z.shape === "circle") return distance(p, z.center) <= z.radius;
  let yes = false;
  for (let i = 0, j = z.vertices.length - 1; i < z.vertices.length; j = i++) {
    const a = z.vertices[i],
      b = z.vertices[j];
    if (
      a.lat > p.lat !== b.lat > p.lat &&
      p.lng < ((b.lng - a.lng) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lng
    )
      yes = !yes;
  }
  return yes;
}

/** Distancia en metros del punto al borde de la zona. */
export function edgeDistance(p, z) {
  if (z.shape === "circle") return Math.abs(distance(p, z.center) - z.radius);
  // Proyección local plana: suficiente para cercos urbanos.
  const kx = 111320 * Math.cos(rad(p.lat)),
    ky = 110540,
    xy = (q) => [(q.lng - p.lng) * kx, (q.lat - p.lat) * ky];
  let best = Infinity;
  for (let i = 0, j = z.vertices.length - 1; i < z.vertices.length; j = i++) {
    const [ax, ay] = xy(z.vertices[i]),
      [bx, by] = xy(z.vertices[j]),
      dx = bx - ax,
      dy = by - ay,
      len = dx * dx + dy * dy,
      t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}
