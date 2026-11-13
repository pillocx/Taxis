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
import { fail, point, distance, inside, edgeDistance } from "./geo.mjs";
import { defaultTariff, validateTariff, quote, dayStart } from "./fares.mjs";

export { fail, point, distance, inside };

const hash = (x) => createHash("sha256").update(x).digest("hex");
const parse = (x) => (x ? JSON.parse(x) : null);
const clean = (x, max = 240) =>
  String(x ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, max);
const round2 = (x) => Math.round(x * 100) / 100;

const OPEN = ["requested", "accepted", "arrived", "active"];
const ASSIGNED = ["accepted", "arrived", "active"];
const inList = (list) => list.map((x) => `'${x}'`).join(",");

const SESSION_MS = 30 * 86400000;
const FRESH_GPS_MS = 120000;
const LOGIN_STRIKES = 8;
const LOCK_MS = 15 * 60000;
const CLOSE_OUT_MS = 30 * 60000; // el conductor registra el cobro
const RATING_MS = 24 * 3600000; // el pasajero califica

export function service(
  filename = ":memory:",
  { now = Date.now, timeZone = "America/Mexico_City" } = {},
) {
  if (filename !== ":memory:")
    mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(filename);
  if (filename !== ":memory:") {
    chmodSync(filename, 0o600);
    db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;");
  }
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
  migrate();

  function migrate() {
    const version = db.prepare("PRAGMA user_version").get().user_version;
    if (version >= 2) return;
    const add = (table, column, type) => {
      const has = db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .some((c) => c.name === column);
      if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    };
    add("users", "phone", "TEXT");
    add("users", "created", "INTEGER");
    add("users", "blocked", "INTEGER DEFAULT 0");
    add("users", "deleted", "INTEGER DEFAULT 0");
    add("users", "terms", "INTEGER");
    add("users", "rating_sum", "INTEGER DEFAULT 0");
    add("users", "rating_count", "INTEGER DEFAULT 0");
    add("users", "failed", "INTEGER DEFAULT 0");
    add("users", "locked_until", "INTEGER DEFAULT 0");
    add("users", "reset_hash", "TEXT");
    add("users", "reset_expires", "INTEGER");
    add("trips", "fare", "REAL");
    add("trips", "commission", "REAL DEFAULT 0");
    add("trips", "finished", "INTEGER");
    add("requests", "created", "INTEGER");
    db.exec(`CREATE INDEX IF NOT EXISTS trips_passenger ON trips(passenger,status);
 CREATE INDEX IF NOT EXISTS trips_driver ON trips(driver,status,finished);
 CREATE INDEX IF NOT EXISTS trips_status ON trips(status,created);
 CREATE INDEX IF NOT EXISTS offers_driver ON offers(driver,status);
 CREATE INDEX IF NOT EXISTS events_owner ON events(owner,created);
 CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user);`);
    // Viajes anteriores a la versión 2: completar columnas de reporte.
    for (const row of db
      .prepare("SELECT id,payload FROM trips WHERE fare IS NULL")
      .all()) {
      const t = parse(row.payload);
      db.prepare("UPDATE trips SET fare=?,finished=? WHERE id=?").run(
        t.estimate ?? 0,
        t.finished ?? null,
        row.id,
      );
    }
    db.prepare("INSERT OR IGNORE INTO policy VALUES(2,?)").run(
      JSON.stringify(defaultTariff),
    );
    db.exec("PRAGMA user_version=2");
  }

  const user = (id) => db.prepare("SELECT * FROM users WHERE id=?").get(id);
  const rating = (u) =>
    u.rating_count
      ? Math.round((u.rating_sum / u.rating_count) * 10) / 10
      : null;
  const safe = (u) => ({
    id: u.id,
    name: u.name,
    email: u.email,
    phone: u.phone,
    role: u.role,
    plate: u.plate,
    vehicle: u.vehicle,
    approved: !!u.approved,
    online: !!u.online,
    blocked: !!u.blocked,
    rating: rating(u),
    ratings: u.rating_count || 0,
  });
  const rules = () =>
    parse(db.prepare("SELECT payload FROM policy WHERE id=1").get().payload);
  const tariff = () => ({
    ...defaultTariff,
    ...parse(db.prepare("SELECT payload FROM policy WHERE id=2").get().payload),
  });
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
      now(),
    );
  }
  const phoneOf = (x) => String(x ?? "").replace(/[^\d]/g, "");
  const password = (value, salt) =>
    scryptSync(value, salt, 64).toString("hex");
  function checkPassword(value) {
    const p = String(value ?? "");
    if (p.length < 10 || p.length > 128)
      throw fail(400, "La contraseña debe tener entre 10 y 128 caracteres");
    return p;
  }
  function verify(u, value) {
    const given = scryptSync(
      String(value ?? "").slice(0, 129),
      u?.salt || "no-user",
      64,
    );
    return !!u && timingSafeEqual(given, Buffer.from(u.password, "hex"));
  }
  /** Cuenta un intento fallido y bloquea temporalmente al acumularse. */
  function strike(u) {
    const failed = (u.failed || 0) + 1;
    if (failed >= LOGIN_STRIKES)
      db.prepare("UPDATE users SET failed=0,locked_until=? WHERE id=?").run(
        now() + LOCK_MS,
        u.id,
      );
    else db.prepare("UPDATE users SET failed=? WHERE id=?").run(failed, u.id);
  }
  function unlocked(u) {
    if (u && u.locked_until > now())
      throw fail(
        429,
        "Demasiados intentos. Vuelve a intentar en unos minutos.",
      );
  }

  function register(d, admin = false) {
    d = d && typeof d === "object" ? d : {};
    const email = clean(d.email, 254).toLowerCase(),
      name = clean(d.name, 60),
      phone = phoneOf(d.phone),
      role = d.role;
    if (!(admin ? ["admin"] : ["pasajero", "conductor"]).includes(role))
      throw fail(400, "Tipo de cuenta inválido");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      throw fail(400, "Escribe un correo válido");
    if (name.length < 2) throw fail(400, "Escribe tu nombre");
    const secret = checkPassword(d.password);
    if (!admin) {
      if (phone.length < 10 || phone.length > 15)
        throw fail(400, "Escribe tu teléfono a 10 dígitos");
      if (d.accept !== true)
        throw fail(
          400,
          "Debes aceptar los términos y el aviso de privacidad",
        );
    }
    const plate = role === "conductor" ? clean(d.plate, 15).toUpperCase() : null,
      vehicle = role === "conductor" ? clean(d.vehicle, 100) : null;
    if (
      role === "conductor" &&
      (!/^[A-Z0-9 -]{4,15}$/.test(plate) || vehicle.length < 3)
    )
      throw fail(400, "Completa placas y vehículo");
    const salt = randomBytes(16).toString("hex"),
      id = randomUUID();
    try {
      db.prepare(
        "INSERT INTO users(id,email,name,role,salt,password,plate,vehicle,approved,phone,created,terms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      ).run(
        id,
        email,
        name,
        role,
        salt,
        password(secret, salt),
        plate,
        vehicle,
        role === "conductor" ? 0 : 1,
        phone || null,
        now(),
        admin ? null : now(),
      );
    } catch (e) {
      if (e.message.includes("UNIQUE"))
        throw fail(409, "El correo ya está registrado");
      throw e;
    }
    return safe(user(id));
  }

  function login(d) {
    d = d && typeof d === "object" ? d : {};
    const u = db
      .prepare("SELECT * FROM users WHERE email=? AND deleted=0")
      .get(clean(d.email, 254).toLowerCase());
    unlocked(u);
    if (!verify(u, d.password)) {
      if (u) strike(u);
      throw fail(401, "Correo o contraseña incorrectos");
    }
    if (u.blocked)
      throw fail(403, "Cuenta suspendida. Comunícate con la central.");
    db.prepare("UPDATE users SET failed=0 WHERE id=?").run(u.id);
    const token = randomBytes(32).toString("base64url"),
      expires = now() + SESSION_MS;
    db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(
      hash(token),
      u.id,
      expires,
    );
    return { token, expires, user: safe(u) };
  }

  function authenticate(token) {
    if (!token || token.length > 200) throw fail(401, "Inicia sesión");
    const key = hash(token),
      s = db
        .prepare("SELECT * FROM sessions WHERE token=? AND expires>?")
        .get(key, now());
    if (!s) throw fail(401, "La sesión venció");
    const u = user(s.user);
    if (!u || u.deleted || u.blocked) {
      db.prepare("DELETE FROM sessions WHERE token=?").run(key);
      throw fail(401, "La sesión venció");
    }
    // Sesión deslizante: se renueva con el uso.
    if (s.expires - now() < SESSION_MS / 2)
      db.prepare("UPDATE sessions SET expires=? WHERE token=?").run(
        now() + SESSION_MS,
        key,
      );
    return u;
  }

  /** Restablece la contraseña con el código que entrega la central. */
  function reset(d) {
    d = d && typeof d === "object" ? d : {};
    const u = db
      .prepare("SELECT * FROM users WHERE email=? AND deleted=0")
      .get(clean(d.email, 254).toLowerCase());
    unlocked(u);
    const secret = checkPassword(d.password),
      given = Buffer.from(hash(clean(d.code, 20))),
      ok =
        !!u?.reset_hash &&
        u.reset_expires > now() &&
        timingSafeEqual(given, Buffer.from(u.reset_hash));
    if (!ok) {
      if (u) strike(u);
      throw fail(400, "Código inválido o vencido");
    }
    const salt = randomBytes(16).toString("hex");
    db.prepare(
      "UPDATE users SET salt=?,password=?,reset_hash=NULL,reset_expires=NULL,failed=0,locked_until=0 WHERE id=?",
    ).run(salt, password(secret, salt), u.id);
    db.prepare("DELETE FROM sessions WHERE user=?").run(u.id);
    return { ok: true };
  }

  function cancelFee(row, t, rate) {
    if (row.status === "arrived") return rate.cancelFee;
    if (
      row.status === "accepted" &&
      now() - (t.accepted || 0) > rate.cancelGraceSeconds * 1000
    )
      return rate.cancelFee;
    return 0;
  }

  function party(u, withPhone) {
    return u
      ? {
          id: u.id,
          name: u.name,
          rating: rating(u),
          ratings: u.rating_count || 0,
          ...(u.role === "conductor"
            ? { plate: u.plate, vehicle: u.vehicle }
            : {}),
          ...(withPhone ? { phone: u.phone } : {}),
        }
      : null;
  }

  /** Vista de un viaje según quién la consulta. */
  function tripView(row, u, full = false) {
    const t = parse(row.payload),
      isOpen = OPEN.includes(row.status),
      isAssigned = ASSIGNED.includes(row.status),
      isAdmin = u.role === "admin",
      driver = row.driver ? user(row.driver) : null,
      passenger = user(row.passenger),
      cancellation =
        typeof t.cancellation === "number"
          ? { by: "pasajero", reason: "", fee: t.cancellation }
          : t.cancellation || null;
    const view = {
      id: row.id,
      status: row.status,
      origin: t.origin,
      destinationName: t.destinationName,
      pickup: t.pickup,
      destination: t.destination,
      estimate: t.estimate,
      quote: t.quote || null,
      payment: t.payment || "cash",
      created: t.created,
      accepted: t.accepted || null,
      arrived: t.arrived || null,
      started: t.started || null,
      finished: t.finished || null,
      meters: t.meters || 0,
      seconds:
        row.status === "active"
          ? Math.max(0, Math.floor((now() - t.started) / 1000))
          : t.seconds || 0,
      cancellation,
      rating: t.rating || null,
      passengerRating: t.passengerRating || null,
      cash: t.cash || null,
      driver: party(driver, isAdmin || (isAssigned && u.id === row.passenger)),
      driverLocation: driver && isAssigned ? parse(driver.location) : null,
      passenger: {
        ...party(passenger, isAdmin || (isAssigned && u.id === row.driver)),
        count: t.passenger.count,
        reference: t.passenger.reference,
      },
    };
    if (u.role === "conductor" || isAdmin)
      view.commission = row.commission || 0;
    if (!full) return view;
    view.messages = t.messages || [];
    view.track = (t.track || []).slice(-300);
    if (u.id === row.passenger) {
      if (isOpen) {
        view.pin = t.pin;
        view.cancelFee = cancelFee(row, t, tariff());
        view.searchUntil =
          row.status === "requested"
            ? (t.searchSince || t.created) +
              tariff().requestTimeoutSeconds * 1000
            : null;
      }
    }
    if (u.id === row.driver && row.status === "arrived")
      view.noShowAt = t.arrived + tariff().noShowSeconds * 1000;
    return view;
  }

  /** Cancela búsquedas sin conductor y depura registros temporales. */
  function sweep() {
    const at = now(),
      limit = tariff().requestTimeoutSeconds * 1000;
    for (const row of db
      .prepare("SELECT * FROM trips WHERE status='requested' AND created<?")
      .all(at - limit)) {
      const t = parse(row.payload);
      if (at - (t.searchSince || t.created) < limit) continue;
      t.status = "cancelled";
      t.cancellation = {
        by: "sistema",
        reason: "No encontramos un conductor disponible",
        fee: 0,
      };
      db.prepare("UPDATE trips SET status='cancelled',payload=? WHERE id=?").run(
        JSON.stringify(t),
        row.id,
      );
    }
  }
  function cleanup() {
    transaction(() => {
      sweep();
      db.prepare("DELETE FROM sessions WHERE expires<?").run(now());
      db.prepare(
        "DELETE FROM requests WHERE created IS NULL OR created<?",
      ).run(now() - 86400000);
      db.prepare(
        "DELETE FROM offers WHERE trip IN (SELECT id FROM trips WHERE status IN ('completed','cancelled'))",
      ).run();
    });
  }

  const freshLocation = (u) => {
    const loc = parse(u.location);
    return loc && !loc.mock && now() - loc.timestamp < FRESH_GPS_MS
      ? loc
      : null;
  };

  /** Ofrece al conductor los viajes pendientes dentro de su radio. */
  function dispatch(u, loc, rate) {
    const at = now();
    db.prepare(
      "UPDATE offers SET status='expired' WHERE driver=? AND expires<? AND status='pending'",
    ).run(u.id, at);
    const radius = rate.searchRadiusKm * 1000,
      offer = db.prepare(
        "INSERT INTO offers VALUES(?,?,'pending',?) ON CONFLICT(trip,driver) DO UPDATE SET status='pending',expires=excluded.expires WHERE offers.status='expired' AND offers.expires<?",
      );
    for (const row of db
      .prepare(
        "SELECT id,payload FROM trips WHERE status='requested' ORDER BY created LIMIT 50",
      )
      .all())
      if (distance(loc, parse(row.payload).pickup) <= radius)
        // Una oferta vencida se vuelve a ofrecer tras 30 s de pausa.
        offer.run(row.id, u.id, at + rate.offerSeconds * 1000, at - 30000);
    return db
      .prepare(
        "SELECT t.* FROM trips t JOIN offers o ON o.trip=t.id WHERE o.driver=? AND o.status='pending' AND o.expires>? AND t.status='requested' ORDER BY t.created LIMIT 1",
      )
      .get(u.id, at);
  }

  function totals(where, ...args) {
    const r = db
      .prepare(
        `SELECT COUNT(*) trips,COALESCE(SUM(fare),0) fares,COALESCE(SUM(commission),0) commission FROM trips WHERE status='completed' AND ${where}`,
      )
      .get(...args);
    return {
      trips: r.trips,
      fares: round2(r.fares),
      commission: round2(r.commission),
      net: round2(r.fares - r.commission),
    };
  }

  function snapshot(id) {
    return transaction(() => {
      const u = user(id),
        at = now(),
        rate = tariff(),
        today = dayStart(at, timeZone);
      sweep();
      let current = null,
        extra = {};
      if (u.role === "pasajero") {
        current = db
          .prepare(
            `SELECT * FROM trips WHERE passenger=? AND status IN (${inList(OPEN)}) ORDER BY created DESC LIMIT 1`,
          )
          .get(id);
        if (!current) {
          const last = db
            .prepare(
              "SELECT * FROM trips WHERE passenger=? AND status='completed' AND finished>? ORDER BY finished DESC LIMIT 1",
            )
            .get(id, at - RATING_MS);
          if (last && !parse(last.payload).rating) current = last;
        }
      }
      if (u.role === "conductor") {
        current = db
          .prepare(
            `SELECT * FROM trips WHERE driver=? AND status IN (${inList(ASSIGNED)}) ORDER BY created DESC LIMIT 1`,
          )
          .get(id);
        if (!current) {
          const last = db
            .prepare(
              "SELECT * FROM trips WHERE driver=? AND status='completed' AND finished>? ORDER BY finished DESC LIMIT 1",
            )
            .get(id, at - CLOSE_OUT_MS);
          if (last && !parse(last.payload).cash) current = last;
        }
        const loc = freshLocation(u);
        if (!current && u.approved && u.online && loc)
          current = dispatch(u, loc, rate);
        extra.earnings = {
          today: totals("driver=? AND finished>=?", id, today),
          week: totals("driver=? AND finished>=?", id, today - 6 * 86400000),
        };
      }
      let trip = current ? tripView(current, u, true) : null;
      if (trip?.status === "requested" && u.role === "conductor") {
        // Oferta: sin datos personales hasta aceptar.
        trip.offerExpires = db
          .prepare("SELECT expires FROM offers WHERE trip=? AND driver=?")
          .get(trip.id, id)?.expires;
        trip.passenger = {
          count: trip.passenger.count,
          rating: trip.passenger.rating,
        };
        trip.messages = [];
        const loc = parse(u.location);
        trip.pickupDistance = loc ? Math.round(distance(loc, trip.pickup)) : null;
      }
      const history = db
        .prepare(
          "SELECT * FROM trips WHERE (passenger=? OR driver=?) AND status IN ('completed','cancelled') ORDER BY created DESC LIMIT 30",
        )
        .all(id, id)
        .map((t) => tripView(t, u));
      if (u.role === "admin") {
        extra = {
          policy: rules(),
          drivers: db
            .prepare(
              "SELECT * FROM users WHERE role='conductor' AND deleted=0 ORDER BY approved,created DESC LIMIT 500",
            )
            .all()
            .map((d) => ({
              ...safe(d),
              created: d.created,
              location: freshLocation(d),
            })),
          passengers: db
            .prepare(
              "SELECT * FROM users WHERE role='pasajero' AND deleted=0 ORDER BY created DESC LIMIT 200",
            )
            .all()
            .map((p) => ({ ...safe(p), created: p.created })),
          trips: db
            .prepare(
              `SELECT * FROM trips WHERE status IN (${inList(OPEN)}) ORDER BY created DESC LIMIT 200`,
            )
            .all()
            .map((t) => tripView(t, u)),
          recent: db
            .prepare(
              "SELECT * FROM trips WHERE status IN ('completed','cancelled') ORDER BY created DESC LIMIT 50",
            )
            .all()
            .map((t) => tripView(t, u)),
          stats: {
            today: totals("finished>=?", today),
            week: totals("finished>=?", today - 6 * 86400000),
            cancelledToday: db
              .prepare(
                "SELECT COUNT(*) n FROM trips WHERE status='cancelled' AND created>=?",
              )
              .get(today).n,
            passengers: db
              .prepare(
                "SELECT COUNT(*) n FROM users WHERE role='pasajero' AND deleted=0",
              )
              .get().n,
          },
        };
      }
      const events = db
        .prepare(
          u.role === "admin"
            ? "SELECT e.*,u.name ownerName,u.phone ownerPhone,u.role ownerRole FROM events e LEFT JOIN users u ON u.id=e.owner ORDER BY e.created DESC LIMIT 100"
            : "SELECT * FROM events WHERE owner=? ORDER BY created DESC LIMIT 30",
        )
        .all(...(u.role === "admin" ? [] : [id]))
        .map((e) => ({ ...e, payload: parse(e.payload) }));
      return {
        now: at,
        user: safe(u),
        trip,
        history,
        zones: zones().filter((z) => u.role === "admin" || z.enabled),
        tariff: rate,
        location: parse(u.location),
        events,
        ...extra,
      };
    });
  }

  const monitors = new Map(); // estado temporal de cercos por conductor
  const pinGuard = new Map(); // intentos de PIN por viaje

  function watchZones(u, p) {
    const policy = rules();
    if (p.mock || p.accuracy > policy.maxAccuracy) return;
    for (const z of zones().filter((z) => z.enabled)) {
      // Muy cerca del borde la lectura no es concluyente.
      if (edgeDistance(p, z) < p.accuracy + policy.margin) continue;
      const mk = u.id + z.id,
        prev = monitors.get(mk),
        value = inside(p, z);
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
            event(u.id, "geofence", {
              zone: z.name,
              inside: value,
              location: p,
            });
        }
      }
    }
  }

  function fareFor(pickup, destination, rate, route) {
    const trusted =
        route &&
        Number.isFinite(route.meters) &&
        Number.isFinite(route.seconds) &&
        route.meters >= 0,
      meters = trusted
        ? route.meters
        : distance(pickup, destination) * rate.roadFactor,
      seconds = trusted ? route.seconds : meters / (25000 / 3600);
    return {
      ...quote(rate, meters, seconds, now(), timeZone),
      source: trusted ? "route" : "estimate",
    };
  }

  function checkCoverage(pickup) {
    const z = zones().filter((z) => z.enabled);
    if (
      rules().enforcePickup &&
      ((z.some((z) => z.purpose === "coverage") &&
        !z.some((z) => z.purpose === "coverage" && inside(pickup, z))) ||
        z.some((z) => z.purpose === "restricted" && inside(pickup, z)))
    )
      throw fail(400, "Por ahora no tenemos servicio en ese punto de recogida");
  }

  /**
   * Ejecuta una acción de usuario dentro de una transacción.
   * ctx.route: distancia por calles resuelta por el servidor (opcional).
   * ctx.token: sesión actual, para conservarla al cambiar la contraseña.
   */
  function command(id, action, d = {}, key, ctx = {}) {
    if (d === null || typeof d !== "object" || Array.isArray(d)) d = {};
    return transaction(() => {
      const u = user(id);
      if (!u || u.deleted) throw fail(401, "Inicia sesión");
      const fingerprint = hash(JSON.stringify({ action, d }));
      const volatile = ["reset-code", "quote", "location"].includes(action);
      if (key && !volatile) {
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
      const at = now();

      if (action === "approve") {
        admin();
        const target = user(d.id);
        if (target?.role !== "conductor")
          throw fail(404, "Conductor no encontrado");
        db.prepare("UPDATE users SET approved=?,online=0 WHERE id=?").run(
          d.approved ? 1 : 0,
          d.id,
        );
      } else if (action === "block") {
        admin();
        const target = user(d.id);
        if (!target || target.role === "admin")
          throw fail(404, "Cuenta no encontrada");
        db.prepare("UPDATE users SET blocked=?,online=0 WHERE id=?").run(
          d.blocked ? 1 : 0,
          d.id,
        );
        if (d.blocked)
          db.prepare("DELETE FROM sessions WHERE user=?").run(d.id);
      } else if (action === "reset-code") {
        admin();
        const target = user(d.id);
        if (!target || target.deleted || target.role === "admin")
          throw fail(404, "Cuenta no encontrada");
        const code = String(randomInt(0, 100000000)).padStart(8, "0");
        db.prepare(
          "UPDATE users SET reset_hash=?,reset_expires=?,failed=0,locked_until=0 WHERE id=?",
        ).run(hash(code), at + 30 * 60000, d.id);
        result = { ok: true, code, email: target.email, minutes: 30 };
      } else if (action === "online") {
        if (u.role !== "conductor" || !u.approved)
          throw fail(403, "Tu cuenta aún no está aprobada por la central");
        const value = typeof d.online === "boolean" ? d.online : !u.online;
        db.prepare("UPDATE users SET online=? WHERE id=?").run(
          value ? 1 : 0,
          id,
        );
      } else if (action === "zone-save") {
        admin();
        const z = {
          id: clean(d.id, 40) || randomUUID(),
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
      } else if (action === "tariff") {
        admin();
        db.prepare("UPDATE policy SET payload=? WHERE id=2").run(
          JSON.stringify(validateTariff(d)),
        );
      } else if (action === "resolve") {
        admin();
        db.prepare("UPDATE events SET resolved=1 WHERE id=?").run(d.id);
      } else if (action === "profile") {
        const name = clean(d.name, 60),
          phone = phoneOf(d.phone);
        if (name.length < 2) throw fail(400, "Escribe tu nombre");
        if (u.role !== "admin" && (phone.length < 10 || phone.length > 15))
          throw fail(400, "Escribe tu teléfono a 10 dígitos");
        db.prepare("UPDATE users SET name=?,phone=? WHERE id=?").run(
          name,
          phone || null,
          id,
        );
      } else if (action === "password") {
        unlocked(u);
        if (!verify(u, d.current)) {
          strike(u);
          result = { ok: false, error: "La contraseña actual no coincide" };
        } else {
          const salt = randomBytes(16).toString("hex");
          db.prepare("UPDATE users SET salt=?,password=? WHERE id=?").run(
            salt,
            password(checkPassword(d.next), salt),
            id,
          );
          db.prepare("DELETE FROM sessions WHERE user=? AND token<>?").run(
            id,
            ctx.token ? hash(ctx.token) : "",
          );
        }
      } else if (action === "delete-account") {
        if (u.role === "admin")
          throw fail(403, "La cuenta de central no se elimina desde la app");
        unlocked(u);
        if (!verify(u, d.password)) {
          strike(u);
          result = { ok: false, error: "La contraseña no coincide" };
        } else {
          if (
            db
              .prepare(
                `SELECT id FROM trips WHERE (passenger=? OR driver=?) AND status IN (${inList(OPEN)})`,
              )
              .get(id, id)
          )
            throw fail(409, "Termina o cancela tu viaje antes de eliminar la cuenta");
          // Se conservan los viajes para contabilidad, sin datos personales.
          db.prepare(
            "UPDATE users SET email=?,name='Cuenta eliminada',phone=NULL,plate=NULL,vehicle=NULL,location=NULL,password=?,online=0,approved=0,deleted=1 WHERE id=?",
          ).run(
            `eliminada-${id}@invalid`,
            randomBytes(64).toString("hex"),
            id,
          );
          db.prepare("DELETE FROM sessions WHERE user=?").run(id);
          db.prepare("DELETE FROM requests WHERE owner=?").run(id);
          result = { ok: true, deleted: true };
        }
      } else if (action === "location") {
        const p = {
          ...point(d),
          accuracy: Number(d.accuracy),
          timestamp: at,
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
        if (u.role === "conductor") {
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
              p.timestamp - old.timestamp < FRESH_GPS_MS
            ) {
              const delta = distance(old, p),
                seconds = (p.timestamp - old.timestamp) / 1000;
              if (seconds > 0 && delta >= 3 && delta / seconds < 55)
                t.meters += delta;
            }
            t.track = [
              ...(t.track || []),
              { lat: p.lat, lng: p.lng, timestamp: p.timestamp },
            ].slice(-500);
            db.prepare("UPDATE trips SET payload=? WHERE id=?").run(
              JSON.stringify(t),
              active.id,
            );
          }
          watchZones(u, p);
        }
      } else if (action === "quote") {
        const pickup = point(d.pickup),
          destination = point(d.destination);
        checkCoverage(pickup);
        result = {
          ok: true,
          quote: fareFor(pickup, destination, tariff(), ctx.route),
        };
      } else if (action === "request") {
        if (u.role !== "pasajero") throw fail(403, "Solo pasajero");
        if (
          db
            .prepare(
              `SELECT id FROM trips WHERE passenger=? AND status IN (${inList(OPEN)})`,
            )
            .get(id)
        )
          throw fail(409, "Ya tienes un viaje en curso");
        const pickup = point(d.pickup),
          destination = point(d.destination);
        if (distance(pickup, destination) < 50)
          throw fail(400, "La recogida y el destino están en el mismo lugar");
        checkCoverage(pickup);
        const tid = randomUUID(),
          fare = fareFor(pickup, destination, tariff(), ctx.route);
        const t = {
          id: tid,
          status: "requested",
          pickup,
          destination,
          origin: clean(d.origin, 120) || "Punto de recogida",
          destinationName: clean(d.destinationName, 120) || "Destino",
          pin: String(randomInt(1000, 10000)),
          passenger: {
            name: u.name,
            count: Math.max(1, Math.min(4, Math.floor(Number(d.count)) || 1)),
            reference: clean(d.reference),
          },
          estimate: fare.amount,
          quote: fare,
          payment: "cash",
          meters: 0,
          messages: [],
          track: [],
          created: at,
          searchSince: at,
        };
        db.prepare(
          "INSERT INTO trips(id,passenger,driver,status,payload,created,fare) VALUES(?,?,NULL,'requested',?,?,?)",
        ).run(tid, id, JSON.stringify(t), at, fare.amount);
        result.tripId = tid;
        result.quote = fare;
      } else if (action === "sos" && !d.tripId) {
        event(id, "SOS", {
          tripId: null,
          source: u.role,
          location: parse(u.location),
        });
      } else {
        const row = db.prepare("SELECT * FROM trips WHERE id=?").get(d.tripId);
        if (!row) throw fail(404, "Viaje no encontrado");
        const t = parse(row.payload),
          isPassenger = row.passenger === id,
          isDriver = row.driver === id,
          rate = tariff();
        let commission = row.commission || 0,
          finished = row.finished;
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
            offer.expires < at
          )
            throw fail(409, "La oferta venció o ya fue asignada");
          if (action === "reject")
            db.prepare(
              "UPDATE offers SET status='rejected' WHERE trip=? AND driver=?",
            ).run(row.id, id);
          else {
            if (
              db
                .prepare(
                  `SELECT id FROM trips WHERE driver=? AND status IN (${inList(ASSIGNED)})`,
                )
                .get(id)
            )
              throw fail(409, "Ya tienes un viaje");
            db.prepare("UPDATE trips SET driver=? WHERE id=?").run(id, row.id);
            t.status = "accepted";
            t.accepted = at;
            db.prepare(
              "UPDATE offers SET status='unavailable' WHERE trip=?",
            ).run(row.id);
          }
        } else if (action === "admin-cancel") {
          admin();
          if (!OPEN.includes(row.status))
            throw fail(409, "El viaje ya terminó");
          t.status = "cancelled";
          t.cancellation = {
            by: "central",
            reason: clean(d.reason, 160) || "Cancelado por la central",
            fee: 0,
          };
        } else {
          if (!isPassenger && !isDriver) throw fail(403, "Viaje ajeno");
          if (action === "arrive") {
            if (!isDriver || row.status !== "accepted")
              throw fail(409, "No puedes confirmar llegada");
            t.status = "arrived";
            t.arrived = at;
          } else if (action === "start") {
            if (!isDriver || row.status !== "arrived")
              throw fail(403, "No puedes iniciar");
            const guard = pinGuard.get(row.id) || { fails: 0, until: 0 };
            if (guard.until > at)
              throw fail(429, "Demasiados intentos. Espera dos minutos.");
            if (String(d.pin) !== t.pin) {
              guard.fails++;
              if (guard.fails >= 5) {
                guard.fails = 0;
                guard.until = at + 120000;
              }
              pinGuard.set(row.id, guard);
              throw fail(400, "PIN incorrecto");
            }
            pinGuard.delete(row.id);
            t.status = "active";
            t.started = at;
          } else if (action === "finish") {
            if (!isDriver || row.status !== "active")
              throw fail(403, "No puedes finalizar");
            t.status = "completed";
            t.finished = finished = at;
            t.seconds = Math.floor((t.finished - t.started) / 1000);
            commission = round2((t.estimate * rate.commissionPct) / 100);
          } else if (action === "cancel") {
            if (
              !isPassenger ||
              !["requested", "accepted", "arrived"].includes(row.status)
            )
              throw fail(403, "No puedes cancelar");
            t.cancellation = {
              by: "pasajero",
              reason: clean(d.reason, 160),
              fee: cancelFee(row, t, rate),
            };
            t.status = "cancelled";
          } else if (action === "no-show") {
            if (!isDriver || row.status !== "arrived")
              throw fail(403, "Confirma primero tu llegada");
            if (at - t.arrived < rate.noShowSeconds * 1000)
              throw fail(409, "Espera el tiempo de cortesía antes de reportar");
            t.status = "cancelled";
            t.cancellation = {
              by: "conductor",
              reason: "El pasajero no se presentó",
              fee: rate.cancelFee,
            };
          } else if (action === "withdraw") {
            if (!isDriver || !["accepted", "arrived"].includes(row.status))
              throw fail(403, "No puedes liberar");
            t.status = "requested";
            t.searchSince = at;
            delete t.accepted;
            delete t.arrived;
            db.prepare("UPDATE trips SET driver=NULL WHERE id=?").run(row.id);
            db.prepare("DELETE FROM offers WHERE trip=? AND driver<>?").run(
              row.id,
              id,
            );
            pinGuard.delete(row.id);
          } else if (action === "message") {
            if (!ASSIGNED.includes(row.status))
              throw fail(403, "Chat no disponible");
            const text = clean(d.text, 500);
            if (!text) throw fail(400, "Mensaje vacío");
            t.messages = [
              ...t.messages,
              { id: randomUUID(), sender: u.role, text, at },
            ].slice(-100);
          } else if (action === "sos") {
            event(id, "SOS", {
              tripId: row.id,
              source: u.role,
              location: parse(u.location),
            });
          } else if (action === "rate" || action === "skip-rating") {
            if (!isPassenger || row.status !== "completed" || t.rating)
              throw fail(400, "Calificación no disponible");
            if (action === "skip-rating") t.rating = { skipped: true };
            else {
              if (!Number.isInteger(d.stars) || d.stars < 1 || d.stars > 5)
                throw fail(400, "Elige de 1 a 5 estrellas");
              t.rating = { stars: d.stars, comment: clean(d.comment) };
              db.prepare(
                "UPDATE users SET rating_sum=rating_sum+?,rating_count=rating_count+1 WHERE id=?",
              ).run(d.stars, row.driver);
            }
          } else if (action === "rate-passenger") {
            if (
              !isDriver ||
              row.status !== "completed" ||
              t.passengerRating ||
              !Number.isInteger(d.stars) ||
              d.stars < 1 ||
              d.stars > 5
            )
              throw fail(400, "Calificación no disponible");
            t.passengerRating = { stars: d.stars };
            db.prepare(
              "UPDATE users SET rating_sum=rating_sum+?,rating_count=rating_count+1 WHERE id=?",
            ).run(d.stars, row.passenger);
          } else if (action === "cash") {
            if (!isDriver || row.status !== "completed" || t.cash)
              throw fail(400, "Cobro no disponible");
            if (!Number.isFinite(d.amount) || d.amount < t.estimate)
              throw fail(400, "El efectivo recibido no cubre la tarifa");
            if (d.amount > 100000) throw fail(400, "Importe inválido");
            t.cash = {
              received: d.amount,
              change: round2(d.amount - t.estimate),
            };
          } else throw fail(400, "Acción desconocida");
        }
        // Rechazar una oferta no modifica el viaje.
        if (action !== "reject")
          db.prepare(
            "UPDATE trips SET status=?,payload=?,commission=?,finished=? WHERE id=?",
          ).run(t.status, JSON.stringify(t), commission, finished, row.id);
      }
      if (key && !volatile && result.ok)
        db.prepare(
          "INSERT INTO requests(owner,key,fingerprint,result,created) VALUES(?,?,?,?,?)",
        ).run(id, key, fingerprint, JSON.stringify(result), at);
      return result;
    });
  }

  /** Reporte de viajes para contabilidad (solo central). */
  function exportTrips(from = 0, to = Number.MAX_SAFE_INTEGER) {
    const cell = (x) => {
      let s = String(x ?? "");
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // evita fórmulas en hojas de cálculo
      return /[",\n]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
    };
    const header = [
      "viaje",
      "solicitado",
      "finalizado",
      "estado",
      "pasajero",
      "conductor",
      "placas",
      "origen",
      "destino",
      "km_estimados",
      "tarifa",
      "comision",
      "cargo_cancelacion",
      "cancelado_por",
      "calificacion",
    ];
    const lines = db
      .prepare(
        "SELECT t.*,p.name pname,d.name dname,d.plate dplate FROM trips t LEFT JOIN users p ON p.id=t.passenger LEFT JOIN users d ON d.id=t.driver WHERE t.created>=? AND t.created<=? ORDER BY t.created LIMIT 50000",
      )
      .all(from, to)
      .map((row) => {
        const t = parse(row.payload),
          c =
            typeof t.cancellation === "number"
              ? { fee: t.cancellation, by: "pasajero" }
              : t.cancellation;
        return [
          row.id,
          new Date(row.created).toISOString(),
          row.finished ? new Date(row.finished).toISOString() : "",
          row.status,
          row.pname,
          row.dname,
          row.dplate,
          t.origin,
          t.destinationName,
          t.quote?.km ?? "",
          row.status === "completed" ? row.fare : "",
          row.status === "completed" ? row.commission : "",
          c?.fee ?? "",
          c?.by ?? "",
          t.rating?.stars ?? "",
        ]
          .map(cell)
          .join(",");
      });
    return "﻿" + [header.join(","), ...lines].join("\r\n") + "\r\n";
  }

  return {
    db,
    register,
    login,
    reset,
    authenticate,
    snapshot,
    command,
    cleanup,
    exportTrips,
    healthy() {
      return db.prepare("SELECT 1 ok").get().ok === 1;
    },
    logout(token) {
      db.prepare("DELETE FROM sessions WHERE token=?").run(hash(token));
    },
    close() {
      db.close();
    },
  };
}
