import { DatabaseSync } from "node:sqlite";
import {
  randomUUID,
  randomBytes,
  scryptSync,
  timingSafeEqual,
  createHash,
  randomInt,
} from "node:crypto";
import { mkdirSync, chmodSync } from "node:fs";
import { dirname } from "node:path";
export const fail = (status, message) =>
  Object.assign(new Error(message), { status });
const hash = (x) => createHash("sha256").update(x).digest("hex");
const parse = (x) => (x ? JSON.parse(x) : null);
const clean = (x, max = 240) =>
  String(x || "")
    .trim()
    .slice(0, max);
export function point(p) {
  if (
    !p ||
    !Number.isFinite(p.lat) ||
    !Number.isFinite(p.lng) ||
    Math.abs(p.lat) > 90 ||
    Math.abs(p.lng) > 180
  )
    throw fail(400, "Coordenadas inválidas");
  return { lat: p.lat, lng: p.lng };
}
export function distance(a, b) {
  const r = (x) => (x * Math.PI) / 180,
    dlat = r(b.lat - a.lat),
    dlng = r(b.lng - a.lng);
  return (
    6371000 *
    2 *
    Math.atan2(
      Math.sqrt(
        Math.sin(dlat / 2) ** 2 +
          Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dlng / 2) ** 2,
      ),
      Math.sqrt(
        1 -
          (Math.sin(dlat / 2) ** 2 +
            Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dlng / 2) ** 2),
      ),
    )
  );
}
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
export function service(filename = ":memory:") {
  if (filename !== ":memory:")
    mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(filename);
  if (filename !== ":memory:") chmodSync(filename, 0o600);
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,name TEXT NOT NULL,role TEXT NOT NULL,salt TEXT NOT NULL,password TEXT NOT NULL,plate TEXT,vehicle TEXT,approved INTEGER DEFAULT 0,online INTEGER DEFAULT 0,location TEXT);
 CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user TEXT REFERENCES users(id),expires INTEGER);
 CREATE TABLE IF NOT EXISTS trips(id TEXT PRIMARY KEY,passenger TEXT REFERENCES users(id),driver TEXT REFERENCES users(id),status TEXT,payload TEXT,created INTEGER);
 CREATE TABLE IF NOT EXISTS offers(trip TEXT REFERENCES trips(id),driver TEXT REFERENCES users(id),status TEXT,expires INTEGER,PRIMARY KEY(trip,driver));
 CREATE TABLE IF NOT EXISTS zones(id TEXT PRIMARY KEY,payload TEXT);
 CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,owner TEXT,kind TEXT,payload TEXT,created INTEGER,resolved INTEGER DEFAULT 0);
 CREATE TABLE IF NOT EXISTS requests(owner TEXT,key TEXT,fingerprint TEXT,result TEXT,PRIMARY KEY(owner,key));
 CREATE TABLE IF NOT EXISTS policy(id INTEGER PRIMARY KEY,payload TEXT);
 INSERT OR IGNORE INTO policy VALUES(1,'{"enforcePickup":false,"graceSeconds":20,"maxAccuracy":50,"margin":15}');`);
  const user = (id) => db.prepare("SELECT * FROM users WHERE id=?").get(id);
  const safe = (u) => ({
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    plate: u.plate,
    vehicle: u.vehicle,
    approved: !!u.approved,
    online: !!u.online,
  });
  const rules = () =>
    parse(db.prepare("SELECT payload FROM policy WHERE id=1").get().payload);
  const zones = () =>
    db
      .prepare("SELECT payload FROM zones")
      .all()
      .map((x) => parse(x.payload));
  const transaction = (fn) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const x = fn();
      db.exec("COMMIT");
      return x;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };
  function event(owner, kind, payload) {
    db.prepare("INSERT INTO events VALUES(?,?,?,?,?,0)").run(
      randomUUID(),
      owner,
      kind,
      JSON.stringify(payload),
      Date.now(),
    );
  }
  function register(d, admin = false) {
    const email = clean(d.email, 254).toLowerCase(),
      name = clean(d.name, 60),
      password = String(d.password || "");
    if (
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      name.length < 2 ||
      password.length < 10 ||
      password.length > 128 ||
      !(admin ? ["admin"] : ["pasajero", "conductor"]).includes(d.role)
    )
      throw fail(
        400,
        "Completa nombre, correo y contraseña de 10–128 caracteres",
      );
    const plate =
        d.role === "conductor" ? clean(d.plate, 15).toUpperCase() : null,
      vehicle = d.role === "conductor" ? clean(d.vehicle, 100) : null;
    if (
      d.role === "conductor" &&
      (!/^[A-Z0-9 -]{4,15}$/.test(plate) || vehicle.length < 3)
    )
      throw fail(400, "Completa placas y vehículo");
    const salt = randomBytes(16).toString("hex"),
      id = randomUUID();
    try {
      db.prepare(
        "INSERT INTO users(id,email,name,role,salt,password,plate,vehicle,approved) VALUES(?,?,?,?,?,?,?,?,?)",
      ).run(
        id,
        email,
        name,
        d.role,
        salt,
        scryptSync(password, salt, 64).toString("hex"),
        plate,
        vehicle,
        d.role === "conductor" ? 0 : 1,
      );
    } catch (e) {
      if (e.message.includes("UNIQUE"))
        throw fail(409, "El correo ya está registrado");
      throw e;
    }
    return safe(user(id));
  }
  function login(d) {
    const u = db
        .prepare("SELECT * FROM users WHERE email=?")
        .get(clean(d.email, 254).toLowerCase()),
      p = scryptSync(
        String(d.password || "").slice(0, 129),
        u?.salt || "no-user",
        64,
      );
    if (!u || !timingSafeEqual(p, Buffer.from(u.password, "hex")))
      throw fail(401, "Correo o contraseña incorrectos");
    db.prepare("DELETE FROM sessions WHERE expires<?").run(Date.now());
    const token = randomBytes(32).toString("base64url"),
      expires = Date.now() + 86400000;
    db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(
      hash(token),
      u.id,
      expires,
    );
    return { token, expires, user: safe(u) };
  }
  function authenticate(token) {
    if (!token || token.length > 200) throw fail(401, "Inicia sesión");
    const s = db
      .prepare("SELECT * FROM sessions WHERE token=? AND expires>?")
      .get(hash(token), Date.now());
    if (!s) throw fail(401, "La sesión venció");
    return user(s.user);
  }
  function tripView(t, u) {
    const p = parse(t.payload),
      driver = t.driver ? user(t.driver) : null;
    if (p.status === "active")
      p.seconds = Math.max(0, Math.floor((Date.now() - p.started) / 1000));
    if (u.role === "conductor") delete p.pin;
    return {
      ...p,
      id: t.id,
      status: t.status,
      driver: driver
        ? {
            id: driver.id,
            name: driver.name,
            plate: driver.plate,
            vehicle: driver.vehicle,
          }
        : null,
      driverLocation: driver ? parse(driver.location) : null,
    };
  }
  function snapshot(id) {
    return transaction(() => {
      const u = user(id),
        now = Date.now();
      let current;
      if (u.role === "pasajero")
        current = db
          .prepare(
            "SELECT * FROM trips WHERE passenger=? ORDER BY CASE WHEN status IN ('requested','accepted','arrived','active') THEN 0 ELSE 1 END,created DESC LIMIT 1",
          )
          .get(id);
      if (u.role === "conductor") {
        current = db
          .prepare(
            "SELECT * FROM trips WHERE driver=? AND status IN ('accepted','arrived','active') ORDER BY created DESC LIMIT 1",
          )
          .get(id);
        const loc = parse(u.location);
        if (
          !current &&
          u.approved &&
          u.online &&
          loc &&
          !loc.mock &&
          now - loc.timestamp < 120000
        ) {
          db.prepare(
            "UPDATE offers SET status='expired' WHERE driver=? AND expires<? AND status='pending'",
          ).run(id, now);
          for (const t of db
            .prepare(
              "SELECT id FROM trips WHERE status='requested' ORDER BY created LIMIT 20",
            )
            .all())
            db.prepare(
              "INSERT OR IGNORE INTO offers VALUES(?,?,'pending',?)",
            ).run(t.id, id, now + 45000);
          current = db
            .prepare(
              "SELECT t.* FROM trips t JOIN offers o ON o.trip=t.id WHERE o.driver=? AND o.status='pending' AND o.expires>? AND t.status='requested' ORDER BY t.created LIMIT 1",
            )
            .get(id, now);
        }
      }
      let trip = current ? tripView(current, u) : null;
      if (trip?.status === "requested" && u.role === "conductor") {
        trip.offerExpires = db
          .prepare("SELECT expires FROM offers WHERE trip=? AND driver=?")
          .get(trip.id, id)?.expires;
        trip.passenger = { count: trip.passenger.count };
        delete trip.messages;
      }
      const history = db
        .prepare(
          "SELECT * FROM trips WHERE (passenger=? OR driver=?) AND status IN ('completed','cancelled') ORDER BY created DESC LIMIT 30",
        )
        .all(id, id)
        .map((t) => tripView(t, u));
      return {
        user: safe(u),
        trip,
        history,
        zones: zones(),
        policy: rules(),
        location: parse(u.location),
        events: db
          .prepare(
            u.role === "admin"
              ? "SELECT * FROM events ORDER BY created DESC LIMIT 100"
              : "SELECT * FROM events WHERE owner=? ORDER BY created DESC LIMIT 50",
          )
          .all(...(u.role === "admin" ? [] : [id]))
          .map((e) => ({ ...e, payload: parse(e.payload) })),
        ...(u.role === "admin"
          ? {
              drivers: db
                .prepare("SELECT * FROM users WHERE role='conductor'")
                .all()
                .map(safe),
              trips: db
                .prepare(
                  "SELECT * FROM trips WHERE status IN ('requested','accepted','arrived','active') ORDER BY created DESC",
                )
                .all()
                .map((t) => tripView(t, u)),
            }
          : {}),
      };
    });
  }
  const monitors = new Map();
  function command(id, action, d = {}, key) {
    return transaction(() => {
      const u = user(id);
      if (!u) throw fail(401, "Inicia sesión");
      const fingerprint = hash(JSON.stringify({ action, d }));
      if (key) {
        if (!/^[\w-]{8,100}$/.test(key))
          throw fail(400, "Clave de petición inválida");
        const old = db
          .prepare("SELECT * FROM requests WHERE owner=? AND key=?")
          .get(id, key);
        if (old) {
          if (old.fingerprint !== fingerprint)
            throw fail(409, "Petición ya utilizada");
          return parse(old.result);
        }
      }
      let result = { ok: true };
      const admin = () => {
        if (u.role !== "admin") throw fail(403, "Solo central");
      };
      if (action === "approve") {
        admin();
        const target = user(d.id);
        if (target?.role !== "conductor")
          throw fail(404, "Conductor no encontrado");
        db.prepare("UPDATE users SET approved=?,online=0 WHERE id=?").run(
          d.approved ? 1 : 0,
          d.id,
        );
      } else if (action === "online") {
        if (u.role !== "conductor" || !u.approved)
          throw fail(403, "Requiere conductor aprobado");
        db.prepare("UPDATE users SET online=? WHERE id=?").run(
          u.online ? 0 : 1,
          id,
        );
      } else if (action === "zone-save") {
        admin();
        const z = {
          id: d.id || randomUUID(),
          name: clean(d.name, 80),
          shape: d.shape,
          purpose: d.purpose,
          enabled: d.enabled !== false,
        };
        if (!z.name || !["coverage", "restricted"].includes(z.purpose))
          throw fail(400, "Nombre y uso requeridos");
        if (z.shape === "circle") {
          z.center = point(d.center);
          z.radius = Number(d.radius);
          if (!Number.isFinite(z.radius) || z.radius < 100 || z.radius > 50000)
            throw fail(400, "Radio 100–50000 metros");
        } else if (
          z.shape === "polygon" &&
          Array.isArray(d.vertices) &&
          d.vertices.length >= 3 &&
          d.vertices.length <= 80
        )
          z.vertices = d.vertices.map(point);
        else throw fail(400, "Polígono requiere 3–80 vértices");
        db.prepare("INSERT OR REPLACE INTO zones VALUES(?,?)").run(
          z.id,
          JSON.stringify(z),
        );
        monitors.clear();
      } else if (action === "zone-delete") {
        admin();
        db.prepare("DELETE FROM zones WHERE id=?").run(d.id);
        monitors.clear();
      } else if (action === "policy") {
        admin();
        const p = {
          enforcePickup: !!d.enforcePickup,
          graceSeconds: Number(d.graceSeconds),
          maxAccuracy: Number(d.maxAccuracy),
          margin: Number(d.margin),
        };
        if (
          !Number.isFinite(p.graceSeconds) ||
          p.graceSeconds < 10 ||
          p.graceSeconds > 120 ||
          !Number.isFinite(p.maxAccuracy) ||
          p.maxAccuracy < 5 ||
          p.maxAccuracy > 100 ||
          !Number.isFinite(p.margin) ||
          p.margin < 5 ||
          p.margin > 100
        )
          throw fail(400, "Reglas fuera de rango");
        db.prepare("UPDATE policy SET payload=? WHERE id=1").run(
          JSON.stringify(p),
        );
        monitors.clear();
      } else if (action === "resolve") {
        admin();
        db.prepare("UPDATE events SET resolved=1 WHERE id=?").run(d.id);
      } else if (action === "location") {
        const p = {
          ...point(d),
          accuracy: Number(d.accuracy),
          timestamp: Date.now(),
          mock: !!d.mock,
        };
        if (
          !Number.isFinite(p.accuracy) ||
          p.accuracy < 0 ||
          p.accuracy > 10000
        )
          throw fail(400, "Precisión inválida");
        const old = parse(u.location);
        db.prepare("UPDATE users SET location=? WHERE id=?").run(
          JSON.stringify(p),
          id,
        );
        const active = db
          .prepare("SELECT * FROM trips WHERE driver=? AND status='active'")
          .get(id);
        if (active) {
          const t = parse(active.payload);
          if (
            old &&
            p.accuracy <= 50 &&
            old.accuracy <= 50 &&
            !p.mock &&
            !old.mock &&
            p.timestamp - old.timestamp < 120000
          ) {
            const delta = distance(old, p),
              seconds = (p.timestamp - old.timestamp) / 1000;
            if (seconds > 0 && delta >= 3 && delta / seconds < 55)
              t.meters += delta;
          }
          t.track = [...(t.track || []), p].slice(-500);
          db.prepare("UPDATE trips SET payload=? WHERE id=?").run(
            JSON.stringify(t),
            active.id,
          );
        }
        const policy = rules();
        if (!p.mock && p.accuracy <= policy.maxAccuracy)
          for (const z of zones().filter((z) => z.enabled)) {
            const mk = id + z.id,
              prev = monitors.get(mk),
              value = inside(p, z);
            if (
              z.shape === "circle" &&
              Math.abs(distance(p, z.center) - z.radius) <
                p.accuracy + policy.margin
            )
              continue;
            if (!prev || prev.value !== value)
              monitors.set(mk, {
                value,
                since: p.timestamp,
                count: 1,
                reported: false,
              });
            else {
              prev.count++;
              if (
                !prev.reported &&
                prev.count >= 2 &&
                p.timestamp - prev.since >= policy.graceSeconds * 1000
              ) {
                prev.reported = true;
                if (
                  (z.purpose === "restricted" && value) ||
                  (z.purpose === "coverage" && !value)
                )
                  event(id, "geofence", {
                    zone: z.name,
                    inside: value,
                    location: p,
                  });
              }
            }
          }
      } else if (action === "request") {
        if (u.role !== "pasajero") throw fail(403, "Solo pasajero");
        if (
          db
            .prepare(
              "SELECT id FROM trips WHERE passenger=? AND status IN ('requested','accepted','arrived','active')",
            )
            .get(id)
        )
          throw fail(409, "Ya tienes viaje abierto");
        const pickup = point(d.pickup),
          destination = point(d.destination);
        const z = zones().filter((z) => z.enabled);
        if (
          rules().enforcePickup &&
          ((z.some((z) => z.purpose === "coverage") &&
            !z.some((z) => z.purpose === "coverage" && inside(pickup, z))) ||
            z.some((z) => z.purpose === "restricted" && inside(pickup, z)))
        )
          throw fail(400, "Recogida fuera de cobertura o en zona restringida");
        const tid = randomUUID(),
          km = distance(pickup, destination) / 1000;
        const t = {
          id: tid,
          status: "requested",
          pickup,
          destination,
          origin: clean(d.origin, 120) || "Recogida marcada",
          destinationName: clean(d.destinationName, 120) || "Destino marcado",
          pin: String(randomInt(1000, 10000)),
          passenger: {
            name: u.name,
            count: Math.max(1, Math.min(4, Number(d.count) || 1)),
            reference: clean(d.reference),
          },
          estimate: Math.round((45 + Math.max(0, km - 4) * 4) * 100) / 100,
          fareSource:
            "Estimación por distancia recta; confirmar tarifa vigente",
          meters: 0,
          messages: [],
          track: [],
          created: Date.now(),
        };
        db.prepare("INSERT INTO trips VALUES(?,?,NULL,?,?,?)").run(
          tid,
          id,
          "requested",
          JSON.stringify(t),
          t.created,
        );
        result.tripId = tid;
      } else {
        const row = db.prepare("SELECT * FROM trips WHERE id=?").get(d.tripId);
        if (!row) throw fail(404, "Viaje no encontrado");
        const t = parse(row.payload),
          isPassenger = row.passenger === id,
          isDriver = row.driver === id;
        if (action === "accept" || action === "reject") {
          if (u.role !== "conductor" || !u.approved || !u.online)
            throw fail(403, "Conductor no disponible");
          const offer = db
            .prepare("SELECT * FROM offers WHERE trip=? AND driver=?")
            .get(row.id, id);
          if (
            row.status !== "requested" ||
            !offer ||
            offer.status !== "pending" ||
            offer.expires < Date.now()
          )
            throw fail(409, "Oferta vencida o asignada");
          if (action === "reject")
            db.prepare(
              "UPDATE offers SET status='rejected' WHERE trip=? AND driver=?",
            ).run(row.id, id);
          else {
            if (
              db
                .prepare(
                  "SELECT id FROM trips WHERE driver=? AND status IN ('accepted','arrived','active')",
                )
                .get(id)
            )
              throw fail(409, "Ya tienes un viaje");
            db.prepare(
              "UPDATE trips SET driver=?,status='accepted' WHERE id=?",
            ).run(id, row.id);
            t.status = "accepted";
            db.prepare(
              "UPDATE offers SET status='unavailable' WHERE trip=?",
            ).run(row.id);
          }
        } else {
          if (!isPassenger && !isDriver && u.role !== "admin")
            throw fail(403, "Viaje ajeno");
          if (action === "arrive") {
            if (!isDriver || row.status !== "accepted")
              throw fail(409, "No puedes confirmar llegada");
            t.status = "arrived";
            t.arrived = Date.now();
          } else if (action === "start") {
            if (!isDriver || row.status !== "arrived")
              throw fail(403, "No puedes iniciar");
            if (String(d.pin) !== t.pin) throw fail(400, "PIN incorrecto");
            t.status = "active";
            t.started = Date.now();
          } else if (action === "finish") {
            if (!isDriver || row.status !== "active")
              throw fail(403, "No puedes finalizar");
            t.status = "completed";
            t.finished = Date.now();
            t.seconds = Math.floor((t.finished - t.started) / 1000);
          } else if (action === "cancel") {
            if (
              !isPassenger ||
              !["requested", "accepted", "arrived"].includes(row.status)
            )
              throw fail(403, "No puedes cancelar");
            t.status = "cancelled";
            t.cancellation = 45;
          } else if (action === "withdraw") {
            if (!isDriver || !["accepted", "arrived"].includes(row.status))
              throw fail(403, "No puedes liberar");
            t.status = "requested";
            db.prepare("UPDATE trips SET driver=NULL WHERE id=?").run(row.id);
            db.prepare("DELETE FROM offers WHERE trip=? AND driver<>?").run(
              row.id,
              id,
            );
          } else if (action === "message") {
            if (
              (!isDriver && !isPassenger) ||
              !["accepted", "arrived", "active"].includes(row.status)
            )
              throw fail(403, "Chat no disponible");
            const text = clean(d.text, 500);
            if (!text) throw fail(400, "Mensaje vacío");
            t.messages = [
              ...t.messages,
              { id: randomUUID(), sender: u.role, text, at: Date.now() },
            ].slice(-100);
          } else if (action === "sos") {
            event(id, "SOS", {
              tripId: row.id,
              source: u.role,
              location: parse(u.location),
            });
          } else if (action === "rate") {
            if (
              !isPassenger ||
              row.status !== "completed" ||
              t.rating ||
              !Number.isInteger(d.stars) ||
              d.stars < 1 ||
              d.stars > 5
            )
              throw fail(400, "Calificación no disponible");
            t.rating = { stars: d.stars, comment: clean(d.comment) };
          } else if (action === "cash") {
            if (
              !isDriver ||
              row.status !== "completed" ||
              !Number.isFinite(d.amount) ||
              d.amount < t.estimate
            )
              throw fail(400, "Efectivo insuficiente");
            t.cash = {
              received: d.amount,
              change: Math.round((d.amount - t.estimate) * 100) / 100,
            };
          } else throw fail(400, "Acción desconocida");
        }
        // Accept writes status atomically; rejection must leave trip unchanged.
        if (action !== "reject")
          db.prepare("UPDATE trips SET status=?,payload=? WHERE id=?").run(
            t.status,
            JSON.stringify(t),
            row.id,
          );
      }
      if (key)
        db.prepare("INSERT INTO requests VALUES(?,?,?,?)").run(
          id,
          key,
          fingerprint,
          JSON.stringify(result),
        );
      return result;
    });
  }
  return {
    db,
    register,
    login,
    authenticate,
    snapshot,
    command,
    logout(token) {
      db.prepare("DELETE FROM sessions WHERE token=?").run(hash(token));
    },
    close() {
      db.close();
    },
  };
}
