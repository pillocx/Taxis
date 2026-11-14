import http from "node:http";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative, sep } from "node:path";
import { service, fail, point } from "./backend/service.mjs";
import { places } from "./backend/places.mjs";
import { payments } from "./backend/payments.mjs";
import { whatsapp } from "./backend/whatsapp.mjs";

export const VERSION = "1.1.0";
const PUBLIC = fileURLToPath(new URL("./public/", import.meta.url));
const TYPES = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  webmanifest: "application/manifest+json",
  txt: "text/plain; charset=utf-8",
};
const PAGES = {
  "/": "index.html",
  "/pasajero": "index.html",
  "/conductor": "index.html",
  "/central": "index.html",
  "/propietario": "index.html",
  "/terminos": "terminos.html",
  "/privacidad": "privacidad.html",
  "/pago": "pago.html",
};
// Peticiones por minuto. Los accesos se limitan por IP; el resto, por sesión,
// porque muchos teléfonos comparten IP en la red celular. El tope por IP es alto
// y solo frena abusos.
const LIMITS = { auth: 30, places: 40, api: 300, ip: 6000 };

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}
const LITE = { lite: true };
const escapeHtml = (x) =>
  String(x).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );

export function createApp({
  database = ":memory:",
  env = process.env,
  fetchImpl = fetch,
  now = Date.now,
  log = () => {},
} = {}) {
  const [lat, lng] = String(env.MAP_CENTER || "")
      .split(",")
      .map(Number),
    center =
      Number.isFinite(lat) && Number.isFinite(lng)
        ? { lat, lng }
        : { lat: 20.12, lng: -98.74 };
  const settings = {
    version: VERSION,
    city: env.CITY_NAME || "Pachuca",
    center,
    tiles:
      env.MAP_TILE_URL ?? "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    tileAttribution:
      env.MAP_TILE_ATTRIBUTION ?? "© colaboradores de OpenStreetMap",
    googleMapsKey: env.GOOGLE_MAPS_WEB_KEY || "",
    supportPhone: env.SUPPORT_PHONE || "",
    supportEmail: env.SUPPORT_EMAIL || "",
    legalName: env.LEGAL_NAME || "",
  };
  const demo = env.NODE_ENV !== "production";
  const wa = whatsapp({
    token: env.WHATSAPP_TOKEN || "",
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID || "",
    template: env.WHATSAPP_TEMPLATE || "codigo_verificacion",
    language: env.WHATSAPP_LANGUAGE || "es_MX",
    apiUrl: (env.WHATSAPP_API_URL || "https://graph.facebook.com/v21.0").replace(
      /\/+$/,
      "",
    ),
    // En demostración el código se muestra en pantalla: nunca en producción.
    demo: env.VERIFY_DEMO === "1" && demo,
    fetchImpl,
  });
  const store = service(database, {
      now,
      timeZone: env.TIME_ZONE || "America/Mexico_City",
      requirePhone: !!wa.mode,
      requireDocuments: env.REQUIRE_DOCUMENTS !== "0",
      files: env.DOCUMENTS_PATH || null,
    }),
    geo = places({
      geocoderUrl: (
        env.GEOCODER_URL ?? "https://nominatim.openstreetmap.org"
      ).replace(/\/+$/, ""),
      routingUrl: (env.ROUTING_URL || "").replace(/\/+$/, ""),
      center,
      userAgent: `CercaTaxis/${VERSION}${settings.supportEmail ? ` (${settings.supportEmail})` : ""}`,
      fetchImpl,
    }),
    pay = payments({
      accessToken: env.MERCADOPAGO_ACCESS_TOKEN || "",
      apiUrl: (env.MERCADOPAGO_API_URL || "https://api.mercadopago.com").replace(
        /\/+$/,
        "",
      ),
      publicOrigin: env.PUBLIC_ORIGIN || "",
      // El modo demostración simula pagos aprobados: nunca en producción.
      demo: env.PAYMENTS_DEMO === "1" && demo,
      fetchImpl,
    }),
    buckets = new Map(),
    development = env.NODE_ENV === "development",
    secure = String(env.PUBLIC_ORIGIN || "").startsWith("https://");
  settings.search = geo.enabled.search;
  settings.card = pay.mode; // "live", "demo" o "" (solo efectivo)
  settings.emblem = env.STATE_EMBLEM !== "0";
  settings.verify = wa.mode; // "live", "demo" o "" (sin verificación)
  settings.documents = env.REQUIRE_DOCUMENTS !== "0";

  // Archivos estáticos: lista cerrada leída al arrancar (sin rutas del cliente).
  const files = new Map();
  function load(name) {
    let body = readFileSync(join(PUBLIC, name));
    if (name.endsWith(".html"))
      body = Buffer.from(
        body
          .toString()
          .replaceAll("{{CITY}}", escapeHtml(settings.city))
          .replaceAll(
            "{{LEGAL_NAME}}",
            escapeHtml(settings.legalName || "el operador del servicio Cerca"),
          )
          .replaceAll(
            "{{SUPPORT}}",
            escapeHtml(
              [settings.supportEmail, settings.supportPhone]
                .filter(Boolean)
                .join(" · ") || "los datos de contacto publicados en la app",
            ),
          ),
      );
    return {
      body,
      type: TYPES[name.split(".").pop()] || "application/octet-stream",
      etag: '"' + createHash("sha1").update(body).digest("base64url") + '"',
    };
  }
  for (const path of walk(PUBLIC)) {
    const name = relative(PUBLIC, path).split(sep).join("/");
    files.set(name, load(name));
  }

  const tileHost = settings.tiles
    ? new URL(settings.tiles.replace(/\{[^}]+\}/g, "x")).origin.replace(
        "//x.",
        "//*.",
      )
    : "";
  const csp = [
    "default-src 'self'",
    "script-src 'self' https://maps.googleapis.com https://maps.gstatic.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    `img-src 'self' data: blob: ${tileHost} https://*.googleapis.com https://*.gstatic.com https://*.google.com https://*.ggpht.com`,
    "font-src 'self' https://fonts.gstatic.com",
    "connect-src 'self' https://*.googleapis.com https://maps.gstatic.com",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

  function clientIp(req) {
    // Solo se confía en X-Forwarded-For detrás de un proxy propio.
    if (env.TRUST_PROXY === "1") {
      const hops = String(req.headers["x-forwarded-for"] || "")
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
      if (hops.length) return hops[hops.length - 1];
    }
    return req.socket.remoteAddress || "";
  }
  function limit(who, kind) {
    const key = who + "|" + kind,
      at = Date.now();
    let bucket = buckets.get(key);
    if (!bucket || at > bucket.until) {
      bucket = { n: 0, until: at + 60000 };
      buckets.set(key, bucket);
    }
    if (++bucket.n > LIMITS[kind])
      throw fail(429, "Demasiadas solicitudes. Espera un momento.");
    if (buckets.size > 10000)
      for (const [k, v] of buckets) if (v.until < at) buckets.delete(k);
  }
  async function raw(req, max) {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > max) throw fail(413, "El archivo pesa más de 8 MB");
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  async function body(req) {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 100000) throw fail(413, "Petición demasiado grande");
      chunks.push(chunk);
    }
    try {
      const value = JSON.parse(Buffer.concat(chunks).toString() || "{}");
      return value && typeof value === "object" ? value : {};
    } catch {
      throw fail(400, "JSON inválido");
    }
  }

  async function api(req, res, url, send) {
    const path = url.pathname,
      method = req.method,
      kind = /\/(login|register|reset|verify\/check)$/.test(path)
        ? "auth"
        : /\/(places|reverse)$/.test(path)
          ? "places"
          : "api";
    limit(clientIp(req), kind === "auth" ? "auth" : "ip");
    const upload = path === "/api/documents" && method === "POST";
    const d = method === "POST" && !upload ? await body(req) : {};
    if (path === "/api/register" && method === "POST")
      return send(201, store.register(d));
    if (path === "/api/login" && method === "POST")
      return send(200, store.login(d));
    if (path === "/api/reset" && method === "POST")
      return send(200, store.reset(d));
    if (path === "/api/payments/webhook" && method === "POST") {
      // Aviso de la pasarela. No se confía en su contenido: se consulta el
      // pago y solo se registra si la pasarela lo confirma como aprobado.
      const type =
          url.searchParams.get("type") ||
          url.searchParams.get("topic") ||
          d.type ||
          d.topic,
        id =
          url.searchParams.get("data.id") ||
          url.searchParams.get("id") ||
          d.data?.id ||
          d.id;
      if (pay.mode === "live" && type === "payment") {
        const p = await pay.payment(id);
        if (p?.approved)
          store.confirmPayment(p.tripId, { ...p, provider: "mercadopago" });
      }
      return send(200, { ok: true });
    }

    const token = req.headers.authorization?.replace(/^Bearer /, ""),
      user = store.authenticate(token);
    limit(user.id, kind);
    if (path === "/api/state" && method === "GET")
      return send(200, store.snapshot(user.id, LITE));
    if (upload) {
      const data = await raw(req, 8 * 1024 * 1024),
        mime = String(req.headers["content-type"] || "").split(";")[0].trim();
      return send(
        201,
        store.upload(
          user.id,
          url.searchParams.get("kind"),
          mime,
          data,
          url.searchParams.get("vehicle"),
        ),
      );
    }
    if (path.startsWith("/api/documents/") && method === "GET") {
      const file = store.readDocument(user.id, path.slice(15));
      res.writeHead(200, {
        "Content-Type": file.mime,
        "Content-Length": file.data.length,
        "Cache-Control": "private, no-store",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Content-Disposition": "inline",
      });
      return res.end(file.data);
    }
    if (path === "/api/verify/send" && method === "POST") {
      if (!wa.mode) throw fail(400, "La verificación no está disponible");
      const { code, phone } = store.otpIssue(user.id);
      try {
        await wa.sendCode(phone, code);
      } catch (e) {
        log({ level: "error", path, error: String(e) });
        throw fail(502, "No pudimos enviar el WhatsApp. Intenta de nuevo.");
      }
      return send(200, { ok: true, ...(wa.mode === "demo" ? { code } : {}) });
    }
    if (path === "/api/verify/check" && method === "POST") {
      store.otpCheck(user.id, d.code);
      return send(200, { state: store.snapshot(user.id, LITE) });
    }
    if (path === "/api/history" && method === "GET")
      return send(200, { history: store.history(user.id) });
    if (path === "/api/pay" && method === "POST") {
      const info = store.payable(user.id, d.tripId);
      if (!pay.mode) throw fail(400, "El pago con tarjeta no está disponible");
      if (pay.mode === "demo") return send(200, { demo: true });
      let checkout = info.checkout;
      if (!checkout || Date.now() - checkout.created > 12 * 3600000) {
        try {
          checkout = await pay.createCheckout(info);
        } catch (e) {
          log({ level: "error", path, error: String(e) });
          throw fail(502, "No pudimos abrir el pago. Intenta de nuevo.");
        }
        store.saveCheckout(info.tripId, checkout);
      }
      return send(200, { url: checkout.url });
    }
    if (path === "/api/pay/check" && method === "POST") {
      // El pasajero volvió de pagar: se pregunta a la pasarela.
      const info = store.payable(user.id, d.tripId);
      if (pay.mode === "live") {
        const p = await pay.findApproved(info.tripId).catch(() => null);
        if (p) store.confirmPayment(p.tripId, { ...p, provider: "mercadopago" });
      }
      return send(200, { state: store.snapshot(user.id, LITE) });
    }
    if (path === "/api/pay/demo" && method === "POST") {
      if (pay.mode !== "demo") throw fail(404, "No encontrado");
      const info = store.payable(user.id, d.tripId);
      store.confirmPayment(info.tripId, {
        id: "demo-" + Date.now(),
        amount: info.amount,
        provider: "demo",
      });
      return send(200, { state: store.snapshot(user.id, LITE) });
    }
    if (path === "/api/logout" && method === "POST") {
      store.logout(token);
      return send(200, { ok: true });
    }
    if (path === "/api/command" && method === "POST") {
      const data = d.data && typeof d.data === "object" ? d.data : {},
        ctx = { token, card: !!pay.mode };
      if (["quote", "request"].includes(d.action) && geo.enabled.route)
        ctx.route = await geo.route(
          point(data.pickup),
          point(data.destination),
        );
      const result = store.command(
        user.id,
        d.action,
        data,
        req.headers["idempotency-key"],
        ctx,
      );
      if (result.ok === false) throw fail(400, result.error);
      if (result.deleted) return send(200, result);
      // La posición se envía a menudo; el estado llega por /api/state.
      if (d.action === "location") return send(200, result);
      return send(200, { ...result, state: store.snapshot(user.id, LITE) });
    }
    if (path === "/api/places" && method === "GET")
      return send(200, {
        results: await geo.search(url.searchParams.get("q")),
      });
    if (path === "/api/reverse" && method === "GET")
      return send(200, {
        place: await geo.reverse(
          point({
            lat: Number(url.searchParams.get("lat")),
            lng: Number(url.searchParams.get("lng")),
          }),
        ),
      });
    const isStaff = ["admin", "operador"].includes(user.role);
    if (path === "/api/admin/documents" && method === "GET")
      return send(
        200,
        store.reviewDocuments(
          user.id,
          url.searchParams.get("user"),
          url.searchParams.get("vehicle"),
        ),
      );
    if (path === "/api/admin/users" && method === "GET") {
      if (!isStaff) throw fail(403, "Solo central");
      return send(
        200,
        store.users({
          role: url.searchParams.get("role"),
          query: url.searchParams.get("q") || "",
          filter: url.searchParams.get("filter") || "",
          offset: url.searchParams.get("offset") || 0,
        }),
      );
    }
    if (path === "/api/admin/fares" && method === "GET") {
      if (!isStaff) throw fail(403, "Solo central");
      return send(200, { places: store.farePlaces() });
    }
    if (path === "/api/admin/fares/geocode" && method === "POST") {
      // Ubica automáticamente hasta 10 puntos por llamada (1 consulta por segundo).
      if (user.role !== "admin") throw fail(403, "Solo la administración");
      const missing = store.farePlaces().filter((p) => p.lat == null);
      let done = 0;
      const failed = [];
      for (const place of missing.slice(0, 10)) {
        const [hit] = await geo.search(`${place.name}, ${settings.city}`);
        if (hit) {
          store.locatePlace({ id: place.id, lat: hit.lat, lng: hit.lng, source: "auto" });
          done++;
        } else failed.push(place.name);
      }
      return send(200, { done, failed, left: missing.length - done - failed.length });
    }
    if (path === "/api/admin/balances" && method === "GET") {
      if (user.role !== "admin") throw fail(403, "Solo la administración");
      return send(200, { balances: store.balances() });
    }
    if (path === "/api/admin/trips.csv" && method === "GET") {
      if (!isStaff) throw fail(403, "Solo central");
      const from = Number(url.searchParams.get("from")) || 0,
        to = Number(url.searchParams.get("to")) || Number.MAX_SAFE_INTEGER;
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="viajes-cerca.csv"',
      });
      return res.end(store.exportTrips(from, to));
    }
    throw fail(404, "No encontrado");
  }

  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader(
      "Permissions-Policy",
      "geolocation=(self), camera=(self), microphone=(), payment=()",
    );
    if (secure)
      res.setHeader(
        "Strict-Transport-Security",
        "max-age=31536000; includeSubDomains",
      );
    const send = (status, value) => {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(value));
    };
    let path = "?";
    try {
      const url = new URL(req.url, "http://localhost");
      path = url.pathname;
      const origin = req.headers.origin,
        allowed = [
          env.PUBLIC_ORIGIN,
          "https://appassets.androidplatform.net",
          `http://${req.headers.host}`,
          `https://${req.headers.host}`,
        ].filter(Boolean);
      if (origin && !allowed.includes(origin))
        throw fail(403, "Origen no permitido");
      if (origin) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
      }
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Authorization,Content-Type,Idempotency-Key",
      );
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
      if (req.method === "OPTIONS") {
        res.writeHead(204);
        return res.end();
      }
      if (path === "/health") {
        const ok = store.healthy();
        return send(ok ? 200 : 503, { ok, version: VERSION });
      }
      if (path === "/config" && req.method === "GET")
        return send(200, settings);
      if (path.startsWith("/api/")) return await api(req, res, url, send);

      const name = PAGES[path] || path.slice(1);
      if (!["GET", "HEAD"].includes(req.method) || !files.has(name))
        throw fail(404, "No encontrado");
      const file = development ? load(name) : files.get(name);
      res.setHeader("Content-Security-Policy", csp);
      res.setHeader("ETag", file.etag);
      // Siempre se revalida: una versión nueva llega sin limpiar caché.
      res.setHeader("Cache-Control", "no-cache");
      if (req.headers["if-none-match"] === file.etag) {
        res.writeHead(304);
        return res.end();
      }
      res.writeHead(200, {
        "Content-Type": file.type,
        "Content-Length": file.body.length,
      });
      res.end(req.method === "HEAD" ? undefined : file.body);
    } catch (e) {
      if (!e.status)
        log({ level: "error", path, error: String(e.stack || e) });
      if (res.headersSent) return res.end();
      send(e.status || 500, {
        error: e.status
          ? e.message
          : "Tuvimos un problema. Vuelve a intentar en un momento.",
      });
    } finally {
      if (path.startsWith("/api/") && path !== "/api/state")
        log({
          level: "info",
          method: req.method,
          path,
          status: res.statusCode,
          ms: Date.now() - started,
        });
    }
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 15000;
  const timer = setInterval(() => {
    try {
      store.cleanup();
    } catch (e) {
      log({ level: "error", path: "cleanup", error: String(e) });
    }
  }, 30000);
  timer.unref();

  return {
    store,
    server,
    listen(port = 0, host = "127.0.0.1") {
      return new Promise((r) =>
        server.listen(port, host, () => r(server.address())),
      );
    },
    close() {
      clearInterval(timer);
      server.closeIdleConnections?.();
      return new Promise((r) =>
        server.close(() => {
          store.close();
          r();
        }),
      );
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = createApp({
    database: process.env.DATABASE_PATH || ".data/cerca.sqlite",
    log: (entry) =>
      console.log(JSON.stringify({ time: new Date().toISOString(), ...entry })),
  });
  const a = await app.listen(
    Number(process.env.PORT || 3000),
    process.env.HOST || "127.0.0.1",
  );
  console.log(`Cerca ${VERSION} escuchando en el puerto ${a.port}`);
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, async () => {
      setTimeout(() => process.exit(1), 8000).unref();
      await app.close();
      process.exit(0);
    });
}
