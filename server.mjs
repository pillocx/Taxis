import http from "node:http";
import { readFile } from "node:fs/promises";
import { service, fail } from "./backend/service.mjs";
export function createApp({ database = ":memory:" } = {}) {
  const store = service(database),
    buckets = new Map();
  const server = http.createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    const send = (status, value) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    try {
      const path = new URL(req.url, "http://localhost").pathname,
        origin = req.headers.origin;
      const allowed = [
        process.env.PUBLIC_ORIGIN,
        "https://appassets.androidplatform.net",
        `http://${req.headers.host}`,
      ].filter(Boolean);
      if (origin && !allowed.includes(origin))
        throw fail(403, "Origen no permitido");
      if (origin) res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Authorization,Content-Type,Idempotency-Key",
      );
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
      if (req.method === "OPTIONS") {
        res.writeHead(204);
        return res.end();
      }
      if (path === "/health") return send(200, { ok: true, version: "0.7.0" });
      if (path === "/config" && req.method === "GET")
        return send(200, {
          googleMapsKey: process.env.GOOGLE_MAPS_WEB_KEY || "",
        });
      if (path.startsWith("/api/")) {
        const ip =
            req.socket.remoteAddress +
            (["login", "register"].some((x) => path.endsWith(x))
              ? "auth"
              : "api"),
          now = Date.now();
        let bucket = buckets.get(ip);
        if (!bucket || now > bucket.until) {
          bucket = { n: 0, until: now + 60000 };
          buckets.set(ip, bucket);
        }
        if (++bucket.n > (ip.endsWith("auth") ? 20 : 600))
          throw fail(429, "Demasiadas solicitudes");
        if (buckets.size > 10000)
          for (const [k, v] of buckets) if (v.until < now) buckets.delete(k);
        let d = {};
        if (req.method === "POST") {
          let size = 0,
            body = "";
          for await (const chunk of req) {
            size += chunk.length;
            if (size > 100000) throw fail(413, "Petición demasiado grande");
            body += chunk;
          }
          try {
            d = JSON.parse(body || "{}");
          } catch {
            throw fail(400, "JSON inválido");
          }
        }
        if (path === "/api/register" && req.method === "POST")
          return send(201, store.register(d));
        if (path === "/api/login" && req.method === "POST")
          return send(200, store.login(d));
        const token = req.headers.authorization?.replace(/^Bearer /, ""),
          user = store.authenticate(token);
        if (path === "/api/state" && req.method === "GET")
          return send(200, store.snapshot(user.id));
        if (path === "/api/logout" && req.method === "POST") {
          store.logout(token);
          return send(200, { ok: true });
        }
        if (path === "/api/command" && req.method === "POST") {
          const result = store.command(
            user.id,
            d.action,
            d.data,
            req.headers["idempotency-key"],
          );
          return send(200, { ...result, state: store.snapshot(user.id) });
        }
        throw fail(404, "No encontrado");
      }
      const files = {
        "/": "index.html",
        "/pasajero": "index.html",
        "/conductor": "index.html",
        "/central": "index.html",
        "/app.js": "app.js",
        "/style.css": "style.css",
        "/map.js": "map.js",
      };
      if (req.method !== "GET" || !files[path])
        throw fail(404, "No encontrado");
      const file = files[path],
        data = await readFile(new URL("./public/" + file, import.meta.url));
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self' https://maps.googleapis.com https://maps.gstatic.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: https:; connect-src 'self' https://*.googleapis.com https://maps.gstatic.com; font-src https://fonts.gstatic.com; frame-src https://maps.google.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      );
      res.writeHead(200, {
        "Content-Type": file.endsWith(".js")
          ? "text/javascript"
          : file.endsWith(".css")
            ? "text/css"
            : "text/html; charset=utf-8",
      });
      res.end(data);
    } catch (e) {
      send(e.status || 500, {
        error: e.status ? e.message : "Error interno; vuelve a intentar",
      });
    }
  });
  return {
    store,
    server,
    listen(port = 0, host = "127.0.0.1") {
      return new Promise((r) =>
        server.listen(port, host, () => r(server.address())),
      );
    },
    close() {
      return new Promise((r) =>
        server.close(() => {
          store.close();
          r();
        }),
      );
    },
  };
}
if (process.argv[1] === new URL(import.meta.url).pathname) {
  const app = createApp({
    database: process.env.DATABASE_PATH || ".data/cerca.sqlite",
  });
  const a = await app.listen(
    Number(process.env.PORT || 3000),
    process.env.HOST || "127.0.0.1",
  );
  console.log("Cerca escuchando en puerto " + a.port);
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, async () => {
      await app.close();
      process.exit();
    });
}
