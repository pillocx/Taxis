import { DatabaseSync } from "node:sqlite";
import {
  randomUUID,
  randomBytes,
  scryptSync,
  timingSafeEqual,
  createHash,
  randomInt,
} from "node:crypto";
import {
  mkdirSync,
  chmodSync,
  mkdtempSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fail, point, distance, inside, edgeDistance } from "./geo.mjs";
import {
  defaultTariff,
  validateTariff,
  quote,
  dayStart,
  isNight,
  localHour,
} from "./fares.mjs";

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
const CATEGORIES = ["basico", "plus", "premium", "preferente"];
const STAFF = ["admin", "operador"];
const staff = (u) => !!u && STAFF.includes(u.role);
// Documentos del conductor. «selfie» se toma con la cámara en vivo.
// Documentos personales del chofer. «selfie» se toma con la cámara en vivo.
export const DRIVER_DOCUMENTS = [
  "selfie",
  "ine_front",
  "ine_back",
  "license",
  "tarjeton",
];
// Documentos de la unidad; los sube su propietario.
export const VEHICLE_DOCUMENTS = [
  "circulation",
  "concession",
  "insurance",
  "vehicle",
];
const DOCUMENT_KINDS = [...DRIVER_DOCUMENTS, ...VEHICLE_DOCUMENTS, "shift"];
const PLATE = /^[A-Z0-9 -]{4,15}$/;
const MIME = {
  "image/jpeg": [0xff, 0xd8, 0xff],
  "image/png": [0x89, 0x50, 0x4e, 0x47],
  "image/webp": [0x52, 0x49, 0x46, 0x46],
  "application/pdf": [0x25, 0x50, 0x44, 0x46],
};
const OTP_MS = 10 * 60000;
const inList = (list) => list.map((x) => `'${x}'`).join(",");

const SESSION_MS = 30 * 86400000;
const FRESH_GPS_MS = 120000;
const LOGIN_STRIKES = 8;
const LOCK_MS = 15 * 60000;
const CLOSE_OUT_MS = 30 * 60000; // el conductor registra el cobro
const RATING_MS = 24 * 3600000; // el pasajero califica

export function service(
  filename = ":memory:",
  {
    now = Date.now,
    timeZone = "America/Mexico_City",
    // Exigir teléfono verificado (solo si hay forma de enviar el código).
    requirePhone = false,
    // Exigir los documentos del conductor antes de aprobarlo.
    requireDocuments = false,
    files = null, // carpeta de documentos
  } = {},
) {
  if (filename !== ":memory:")
    mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(filename);
  const folder =
    files ||
    (filename === ":memory:"
      ? mkdtempSync(join(tmpdir(), "cerca-docs-"))
      : join(dirname(filename), "documentos"));
  const temporary = !files && filename === ":memory:";
  mkdirSync(folder, { recursive: true, mode: 0o700 });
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
  function migrate() {
    const version = db.prepare("PRAGMA user_version").get().user_version;
    if (version >= 6) return;
    const add = (table, column, type) => {
      const has = db.prepare(`PRAGMA table_info(${table})`)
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
    for (const row of q("SELECT id,payload FROM trips WHERE fare IS NULL")
      .all()) {
      const t = parse(row.payload);
      q("UPDATE trips SET fare=?,finished=? WHERE id=?").run(
        t.estimate ?? 0,
        t.finished ?? null,
        row.id,
      );
    }
    q("INSERT OR IGNORE INTO policy VALUES(2,?)").run(
      JSON.stringify(defaultTariff),
    );
    // Versión 3: forma de pago, cobros con tarjeta y liquidaciones.
    add("trips", "method", "TEXT DEFAULT 'cash'");
    add("trips", "paid", "INTEGER");
    add("users", "category", "TEXT");
    add("users", "phone_verified", "INTEGER DEFAULT 0");
    add("users", "otp_hash", "TEXT");
    add("users", "otp_expires", "INTEGER");
    add("users", "otp_tries", "INTEGER DEFAULT 0");
    add("users", "otp_sent", "INTEGER");
    add("users", "otp_day", "TEXT");
    add("users", "otp_count", "INTEGER DEFAULT 0");
    db.exec(`UPDATE trips SET method='cash' WHERE method IS NULL;
 CREATE TABLE IF NOT EXISTS documents(id TEXT PRIMARY KEY,user TEXT REFERENCES users(id),kind TEXT,mime TEXT,size INTEGER,sha TEXT,status TEXT,note TEXT,created INTEGER,reviewed INTEGER);
 CREATE INDEX IF NOT EXISTS documents_user ON documents(user,kind,created);
 CREATE TABLE IF NOT EXISTS payouts(id TEXT PRIMARY KEY,driver TEXT REFERENCES users(id),amount REAL NOT NULL,note TEXT,created INTEGER);
 CREATE INDEX IF NOT EXISTS payouts_driver ON payouts(driver);
 CREATE INDEX IF NOT EXISTS trips_finished ON trips(status,finished);
 CREATE INDEX IF NOT EXISTS users_role ON users(role,deleted,created);
 PRAGMA user_version=3`);
    // Versión 4: unidades con propietario y choferes ligados a ellas.
    add("users", "vehicle_id", "TEXT");
    add("documents", "vehicle", "TEXT");
    add("trips", "vehicle", "TEXT");
    db.exec(`CREATE TABLE IF NOT EXISTS vehicles(id TEXT PRIMARY KEY,owner TEXT REFERENCES users(id),plate TEXT UNIQUE NOT NULL,model TEXT,category TEXT,concession TEXT,approved INTEGER DEFAULT 0,created INTEGER);
 CREATE TABLE IF NOT EXISTS links(id TEXT PRIMARY KEY,driver TEXT REFERENCES users(id),vehicle TEXT REFERENCES vehicles(id),status TEXT,created INTEGER,responded INTEGER);
 CREATE INDEX IF NOT EXISTS vehicles_owner ON vehicles(owner);
 CREATE INDEX IF NOT EXISTS links_vehicle ON links(vehicle,status);
 CREATE INDEX IF NOT EXISTS links_driver ON links(driver,status);
 CREATE INDEX IF NOT EXISTS documents_vehicle ON documents(vehicle,kind);
 CREATE INDEX IF NOT EXISTS trips_vehicle ON trips(vehicle,status,finished);`);
    // Conductores anteriores: su unidad queda registrada a su nombre.
    for (const u of db
      .prepare(
        "SELECT * FROM users WHERE role='conductor' AND vehicle_id IS NULL AND plate IS NOT NULL",
      )
      .all()) {
      const taken = db.prepare("SELECT id FROM vehicles WHERE plate=?").get(u.plate);
      const vid = taken ? taken.id : randomUUID();
      if (!taken)
        db.prepare("INSERT INTO vehicles VALUES(?,?,?,?,?,NULL,?,?)").run(
          vid,
          u.id,
          u.plate,
          u.vehicle,
          u.category || "basico",
          u.approved ? 1 : 0,
          u.created || Date.now(),
        );
      db.prepare("UPDATE users SET vehicle_id=? WHERE id=?").run(vid, u.id);
      db.prepare(
        "UPDATE documents SET vehicle=? WHERE user=? AND kind IN ('circulation','vehicle')",
      ).run(vid, u.id);
    }
    // Versión 5: tabulador oficial (matriz origen-destino por puntos).
    db.exec(`CREATE TABLE IF NOT EXISTS fare_places(id TEXT PRIMARY KEY,name TEXT UNIQUE NOT NULL,lat REAL,lng REAL,radius INTEGER DEFAULT 700,source TEXT);
 CREATE TABLE IF NOT EXISTS fare_matrix(origin TEXT REFERENCES fare_places(id),destination TEXT REFERENCES fare_places(id),amount REAL NOT NULL,PRIMARY KEY(origin,destination));
 PRAGMA user_version=5`);
    // Versión 6: el costo de la pasarela se separa de la comisión.
    add("trips", "card_fee", "REAL DEFAULT 0");
    db.exec("PRAGMA user_version=6");
  }

  // Sentencias preparadas una sola vez: cada consulta se repite miles de veces.
  const statements = new Map();
  const q = (sql) => {
    let statement = statements.get(sql);
    if (!statement) statements.set(sql, (statement = db.prepare(sql)));
    return statement;
  };
  // Configuración en memoria; se descarta al guardar cambios.
  let memo = {};
  // Datos por usuario que cambian poco (ganancias, documentos): se guardan
  // unos segundos para no recalcularlos en cada consulta periódica.
  const cache = new Map();
  const cached = (key, ttl, fn) => {
    const hit = cache.get(key),
      at = now();
    if (hit && at - hit.at < ttl) return hit.value;
    const value = fn();
    cache.set(key, { at, value });
    if (cache.size > 50000) cache.clear();
    return value;
  };
  migrate();

  const user = (id) => q("SELECT * FROM users WHERE id=?").get(id);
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
    category: u.category || (u.role === "conductor" ? "basico" : null),
    phoneVerified: !!u.phone_verified || !requirePhone || staff(u),
    approved: !!u.approved,
    online: !!u.online,
    blocked: !!u.blocked,
    rating: rating(u),
    ratings: u.rating_count || 0,
  });
  const rules = () =>
    (memo.rules ??= parse(
      q("SELECT payload FROM policy WHERE id=1").get().payload,
    ));
  const tariff = () =>
    (memo.tariff ??= {
      ...defaultTariff,
      ...parse(q("SELECT payload FROM policy WHERE id=2").get().payload),
    });
  const zones = () =>
    (memo.zones ??= q("SELECT payload FROM zones")
      .all()
      .map((x) => parse(x.payload)));
  // Transacción reentrante: una operación anidada se une a la exterior.
  let depth = 0;
  const transaction = (fn) => {
    if (depth) return fn();
    depth++;
    db.exec("BEGIN IMMEDIATE");
    try {
      const x = fn();
      db.exec("COMMIT");
      return x;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    } finally {
      depth--;
    }
  };
  function event(owner, kind, payload) {
    q("INSERT INTO events VALUES(?,?,?,?,?,0)").run(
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
      q("UPDATE users SET failed=0,locked_until=? WHERE id=?").run(
        now() + LOCK_MS,
        u.id,
      );
    else q("UPDATE users SET failed=? WHERE id=?").run(failed, u.id);
  }
  function unlocked(u) {
    if (u && u.locked_until > now())
      throw fail(
        429,
        "Demasiados intentos. Vuelve a intentar en unos minutos.",
      );
  }

  function register(d, admin = false) {
    return transaction(() => createAccount(d, admin));
  }
  function createAccount(d, admin) {
    d = d && typeof d === "object" ? d : {};
    const email = clean(d.email, 254).toLowerCase(),
      name = clean(d.name, 60),
      phone = phoneOf(d.phone),
      role = d.role;
    if (!(admin ? STAFF : ["pasajero", "conductor", "propietario"]).includes(role))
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
    // Un conductor es dueño de su unidad, salvo que diga lo contrario.
    const ownsVehicle = role === "conductor" && d.owner !== false,
      plate = role === "conductor" ? clean(d.plate, 15).toUpperCase() : null;
    let target = null;
    if (ownsVehicle) vehicleData(d);
    else if (role === "conductor") {
      if (!PLATE.test(plate)) throw fail(400, "Escribe las placas de la unidad");
      target = q("SELECT * FROM vehicles WHERE plate=?").get(plate);
      if (!target)
        throw fail(
          404,
          "Esa unidad aún no está registrada. Pide al propietario que la registre primero.",
        );
    }
    const salt = randomBytes(16).toString("hex"),
      id = randomUUID();
    try {
      q(
        "INSERT INTO users(id,email,name,role,salt,password,approved,phone,created,terms) VALUES(?,?,?,?,?,?,?,?,?,?)",
      ).run(
        id,
        email,
        name,
        role,
        salt,
        password(secret, salt),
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
    if (ownsVehicle) assign(id, addVehicle(id, d).id);
    if (target) requestLink(id, target);
    return safe(user(id));
  }

  /* ───── Unidades y choferes ───── */

  function vehicleData(d) {
    const v = {
      plate: clean(d.plate, 15).toUpperCase(),
      model: clean(d.vehicle ?? d.model, 100),
      category: CATEGORIES.includes(d.category) ? d.category : "basico",
      concession: clean(d.concession, 40) || null,
    };
    if (!PLATE.test(v.plate) || v.model.length < 3)
      throw fail(400, "Completa placas y vehículo");
    if (q("SELECT id FROM vehicles WHERE plate=?").get(v.plate))
      throw fail(409, "Esas placas ya están registradas");
    return v;
  }
  function addVehicle(ownerId, d) {
    const v = vehicleData(d),
      id = randomUUID();
    try {
      q("INSERT INTO vehicles VALUES(?,?,?,?,?,?,0,?)").run(
        id,
        ownerId,
        v.plate,
        v.model,
        v.category,
        v.concession,
        now(),
      );
    } catch (e) {
      if (e.message.includes("UNIQUE"))
        throw fail(409, "Esas placas ya están registradas");
      throw e;
    }
    return { id, ...v };
  }
  const vehicleRow = (id) =>
    id ? q("SELECT * FROM vehicles WHERE id=?").get(id) : null;

  /** Asigna (o retira) la unidad que maneja un chofer. */
  function assign(driverId, vehicleId) {
    if (
      q(
        `SELECT id FROM trips WHERE driver=? AND status IN (${inList(ASSIGNED)})`,
      ).get(driverId)
    )
      throw fail(409, "El chofer tiene un viaje en curso; inténtalo al terminar");
    const v = vehicleRow(vehicleId);
    q(
      "UPDATE users SET vehicle_id=?,plate=?,vehicle=?,category=?,online=CASE WHEN ? IS NULL THEN 0 ELSE online END WHERE id=?",
    ).run(
      v?.id ?? null,
      v?.plate ?? null,
      v?.model ?? null,
      v?.category ?? null,
      v?.id ?? null,
      driverId,
    );
  }
  function requestLink(driverId, v) {
    if (v.owner === driverId) return assign(driverId, v.id);
    q(
      "UPDATE links SET status='cancelled' WHERE driver=? AND status='pending'",
    ).run(driverId);
    q("INSERT INTO links VALUES(?,?,?,'pending',?,NULL)").run(
      randomUUID(),
      driverId,
      v.id,
      now(),
    );
  }
  const vehicleDocs = (vid) => {
    const latest = new Map();
    for (const doc of q(
      "SELECT id,kind,mime,size,status,note,created,reviewed FROM documents WHERE vehicle=? AND status<>'replaced' ORDER BY created",
    ).all(vid))
      latest.set(doc.kind, doc);
    return latest;
  };
  /** Estado de una unidad: documentos, lo que falta y quién la maneja. */
  function vehicleView(v, withDrivers = false) {
    const docs = vehicleDocs(v.id),
      owner = user(v.owner);
    const view = {
      id: v.id,
      plate: v.plate,
      model: v.model,
      category: v.category,
      concession: v.concession,
      approved: !!v.approved,
      owner: owner ? { id: owner.id, name: owner.name, phone: owner.phone } : null,
      documents: VEHICLE_DOCUMENTS.map(
        (kind) => docs.get(kind) || { kind, status: "missing" },
      ),
      missing: VEHICLE_DOCUMENTS.filter((k) => !docs.has(k)),
      rejected: VEHICLE_DOCUMENTS.filter((k) => docs.get(k)?.status === "rejected"),
    };
    if (withDrivers) {
      const today = dayStart(now(), timeZone);
      view.drivers = q(
        "SELECT * FROM users WHERE vehicle_id=? AND deleted=0",
      )
        .all(v.id)
        .map((x) => ({
          id: x.id,
          name: x.name,
          phone: x.phone,
          rating: rating(x),
          approved: !!x.approved,
          online: !!x.online,
          self: x.id === v.owner,
        }));
      view.earnings = {
        today: totals("vehicle=? AND finished>=?", v.id, today),
        week: totals("vehicle=? AND finished>=?", v.id, today - 6 * 86400000),
      };
    }
    return view;
  }
  /** Panel del propietario: sus unidades y las solicitudes de choferes. */
  function ownerPanel(ownerId) {
    const vehicles = q(
      "SELECT * FROM vehicles WHERE owner=? ORDER BY created",
    ).all(ownerId);
    if (!vehicles.length) return { vehicles: [], requests: [] };
    return {
      vehicles: vehicles.map((v) => vehicleView(v, true)),
      requests: q(
        "SELECT l.id,l.created,v.plate,u.name,u.phone,u.rating_sum,u.rating_count FROM links l JOIN vehicles v ON v.id=l.vehicle JOIN users u ON u.id=l.driver WHERE v.owner=? AND l.status='pending' AND u.deleted=0 ORDER BY l.created",
      )
        .all(ownerId)
        .map((r) => ({
          id: r.id,
          created: r.created,
          plate: r.plate,
          name: r.name,
          phone: r.phone,
          rating: rating(r),
        })),
    };
  }

  function login(d) {
    d = d && typeof d === "object" ? d : {};
    const u = q("SELECT * FROM users WHERE email=? AND deleted=0")
      .get(clean(d.email, 254).toLowerCase());
    unlocked(u);
    if (!verify(u, d.password)) {
      if (u) strike(u);
      throw fail(401, "Correo o contraseña incorrectos");
    }
    if (u.blocked)
      throw fail(403, "Cuenta suspendida. Comunícate con la central.");
    q("UPDATE users SET failed=0 WHERE id=?").run(u.id);
    const token = randomBytes(32).toString("base64url"),
      expires = now() + SESSION_MS;
    q("INSERT INTO sessions VALUES(?,?,?)").run(
      hash(token),
      u.id,
      expires,
    );
    return { token, expires, user: safe(u) };
  }

  function authenticate(token) {
    if (!token || token.length > 200) throw fail(401, "Inicia sesión");
    const key = hash(token),
      s = q("SELECT * FROM sessions WHERE token=? AND expires>?")
        .get(key, now());
    if (!s) throw fail(401, "La sesión venció");
    const u = user(s.user);
    if (!u || u.deleted || u.blocked) {
      q("DELETE FROM sessions WHERE token=?").run(key);
      throw fail(401, "La sesión venció");
    }
    // Sesión deslizante: se renueva con el uso.
    if (s.expires - now() < SESSION_MS / 2)
      q("UPDATE sessions SET expires=? WHERE token=?").run(
        now() + SESSION_MS,
        key,
      );
    return u;
  }

  /** Restablece la contraseña con el código que entrega la central. */
  function reset(d) {
    d = d && typeof d === "object" ? d : {};
    const u = q("SELECT * FROM users WHERE email=? AND deleted=0")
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
    q(
      "UPDATE users SET salt=?,password=?,reset_hash=NULL,reset_expires=NULL,failed=0,locked_until=0 WHERE id=?",
    ).run(salt, password(secret, salt), u.id);
    q("DELETE FROM sessions WHERE user=?").run(u.id);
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
            ? {
                plate: u.plate,
                vehicle: u.vehicle,
                category: u.category || "basico",
              }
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
      isAdmin = staff(u),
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
      paid: !!row.paid,
      accessible: !!t.accessible,
      settled: !!(t.cash || t.settled),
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
      eta: null,
      passenger: {
        ...party(passenger, isAdmin || (isAssigned && u.id === row.driver)),
        count: t.passenger.count,
        reference: t.passenger.reference,
      },
    };
    // Tiempo estimado: del chofer a la recogida, o al destino durante el viaje.
    if (view.driverLocation && ["accepted", "active"].includes(row.status)) {
      const target = row.status === "active" ? t.destination : t.pickup,
        meters = distance(view.driverLocation, target) * tariff().roadFactor;
      view.eta = Math.max(1, Math.ceil(meters / (25000 / 60)));
    }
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
    for (const row of q("SELECT * FROM trips WHERE status='requested' AND created<?")
      .all(at - limit)) {
      const t = parse(row.payload);
      if (at - (t.searchSince || t.created) < limit) continue;
      t.status = "cancelled";
      t.cancellation = {
        by: "sistema",
        reason: "No encontramos un conductor disponible",
        fee: 0,
      };
      q("UPDATE trips SET status='cancelled',payload=? WHERE id=?").run(
        JSON.stringify(t),
        row.id,
      );
    }
  }
  function cleanup() {
    transaction(() => {
      sweep();
      q("DELETE FROM sessions WHERE expires<?").run(now());
      q(
        "DELETE FROM requests WHERE created IS NULL OR created<?",
      ).run(now() - 86400000);
      q(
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
    const at = now(),
      radius = rate.searchRadiusKm * 1000;
    // Viajes en búsqueda con el orden de cercanía de los choferes libres.
    // Se calcula una vez por segundo para todos.
    const open = cached("requested", 1000, () => ranking(rate));
    if (!open.length) return null;
    const mine = new Map(
      q("SELECT trip,status,expires FROM offers WHERE driver=? AND trip IN (SELECT id FROM trips WHERE status='requested')")
        .all(u.id)
        .map((o) => [o.trip, o]),
    );
    let best = null;
    for (const t of open) {
      // Un viaje que pide unidad accesible solo va a unidades «Preferente».
      if (t.accessible && u.category !== "preferente") continue;
      if (distance(loc, t.pickup) > radius) continue;
      // Como Uber: primero los más cercanos; la ola crece cada 15 s.
      const rank = t.rank.get(u.id);
      if (rank === undefined || rank >= t.wave) continue;
      const o = mine.get(t.id);
      if (o?.status === "pending" && o.expires > at) {
        best ??= t.id;
        continue;
      }
      // Sin oferta, o vencida hace más de 30 s: se ofrece (de nuevo).
      const stale = o && (o.status === "expired" || o.status === "pending") && o.expires < at - 30000;
      if (!o || stale) {
        q("INSERT OR REPLACE INTO offers VALUES(?,?,'pending',?)").run(
          t.id,
          u.id,
          at + rate.offerSeconds * 1000,
        );
        best ??= t.id;
      } else if (o.status === "pending" && o.expires <= at)
        q("UPDATE offers SET status='expired' WHERE trip=? AND driver=?").run(t.id, u.id);
    }
    return best ? q("SELECT * FROM trips WHERE id=? AND status='requested'").get(best) : null;
  }

  /**
   * Para cada viaje en búsqueda: el lugar que ocupa cada chofer libre por
   * cercanía a la recogida, sin contar a quienes ya lo rechazaron.
   */
  function ranking(rate) {
    const at = now(),
      radius = rate.searchRadiusKm * 1000,
      trips = q(
        "SELECT id,payload FROM trips WHERE status='requested' ORDER BY created LIMIT 200",
      ).all();
    if (!trips.length) return [];
    const busy = new Set(
        q(`SELECT driver FROM trips WHERE status IN (${inList(ASSIGNED)})`)
          .all()
          .map((r) => r.driver),
      ),
      free = q(
        "SELECT u.id,u.location,u.category FROM users u JOIN vehicles v ON v.id=u.vehicle_id WHERE u.role='conductor' AND u.online=1 AND u.approved=1 AND u.blocked=0 AND u.deleted=0 AND v.approved=1",
      )
        .all()
        .filter((d) => !busy.has(d.id))
        .map((d) => ({ ...d, loc: freshLocation(d) }))
        .filter((d) => d.loc),
      rejected = new Set(
        q(
          "SELECT trip||'|'||driver k FROM offers WHERE status='rejected' AND trip IN (SELECT id FROM trips WHERE status='requested')",
        )
          .all()
          .map((r) => r.k),
      );
    return trips.map((row) => {
      const t = parse(row.payload),
        since = t.searchSince || t.created,
        order = free
          .filter(
            (d) =>
              !rejected.has(row.id + "|" + d.id) &&
              (!t.accessible || d.category === "preferente"),
          )
          .map((d) => ({ id: d.id, d: distance(d.loc, t.pickup) }))
          .filter((x) => x.d <= radius)
          .sort((a, b) => a.d - b.d);
      return {
        id: row.id,
        pickup: t.pickup,
        accessible: !!t.accessible,
        rank: new Map(order.map((x, i) => [x.id, i])),
        wave: 3 + 3 * Math.floor(Math.max(0, at - since) / 15000),
      };
    });
  }

  function totals(where, ...args) {
    const r = q(
        `SELECT COUNT(*) trips,COALESCE(SUM(fare),0) fares,COALESCE(SUM(commission),0) deducted,COALESCE(SUM(card_fee),0) fees FROM trips WHERE status='completed' AND ${where}`,
      )
      .get(...args);
    // «commission» es el ingreso de la plataforma; «cardFees» lo cobra la pasarela.
    const commission = round2(r.deducted - r.fees),
      gremio = round2((commission * tariff().gremioSharePct) / 100);
    return {
      trips: r.trips,
      fares: round2(r.fares),
      commission,
      cardFees: round2(r.fees),
      net: round2(r.fares - r.deducted),
      gremio,
      platform: round2(commission - gremio),
    };
  }

  /** Viajes terminados del usuario (se consulta al abrir «Actividad»). */
  function history(id) {
    const u = user(id);
    return q(
      `SELECT * FROM trips WHERE ${u.role === "conductor" ? "driver" : "passenger"}=? AND status IN ('completed','cancelled') ORDER BY created DESC LIMIT 30`,
    )
      .all(id)
      .map((t) => tripView(t, u));
  }

  /** Saldo del conductor: + la plataforma le debe, − él debe comisión. */
  function balance(id) {
    const t = q(
        "SELECT COALESCE(SUM(CASE WHEN method='card' AND paid IS NOT NULL THEN fare-commission WHEN method='cash' THEN -commission ELSE 0 END),0) due FROM trips WHERE driver=? AND status='completed'",
      ).get(id),
      p = q("SELECT COALESCE(SUM(amount),0) paid FROM payouts WHERE driver=?").get(
        id,
      );
    return round2(t.due - p.paid);
  }

  /** Saldos pendientes de todos los conductores (solo central). */
  function balances() {
    const paid = new Map(
      q("SELECT driver,SUM(amount) paid FROM payouts GROUP BY driver")
        .all()
        .map((r) => [r.driver, r.paid]),
    );
    return q(
      "SELECT t.driver id,u.name,u.plate,u.phone,SUM(CASE WHEN t.method='card' AND t.paid IS NOT NULL THEN t.fare-t.commission WHEN t.method='cash' THEN -t.commission ELSE 0 END) due FROM trips t JOIN users u ON u.id=t.driver WHERE t.status='completed' GROUP BY t.driver",
    )
      .all()
      .map((r) => ({
        id: r.id,
        name: r.name,
        plate: r.plate,
        phone: r.phone,
        balance: round2(r.due - (paid.get(r.id) || 0)),
      }))
      .filter((r) => Math.abs(r.balance) >= 0.01)
      .sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance))
      .slice(0, 500);
  }

  /** Búsqueda paginada de cuentas (solo central). */
  function users({ role = "conductor", query = "", filter = "", offset = 0 }) {
    const where = ["role=?", "deleted=0"],
      args = [["pasajero", "propietario"].includes(role) ? role : "conductor"],
      text = clean(query, 60).toLowerCase();
    if (text) {
      where.push(
        "(lower(name) LIKE ? OR lower(email) LIKE ? OR phone LIKE ? OR lower(plate) LIKE ?)",
      );
      const like = "%" + text.replace(/[%_]/g, "") + "%";
      args.push(like, like, like, like);
    }
    if (filter === "pending") where.push("approved=0 AND blocked=0");
    if (filter === "blocked") where.push("blocked=1");
    if (filter === "online") where.push("online=1");
    const clause = where.join(" AND "),
      skip = Math.max(0, Math.floor(Number(offset)) || 0);
    return {
      total: q(`SELECT COUNT(*) n FROM users WHERE ${clause}`).get(...args).n,
      offset: skip,
      items: q(
        `SELECT * FROM users WHERE ${clause} ORDER BY approved,created DESC LIMIT 30 OFFSET ?`,
      )
        .all(...args, skip)
        .map((x) => {
          const v = x.role === "conductor" ? verification(x) : null;
          return {
            ...safe(x),
            created: x.created,
            location: freshLocation(x),
            ...(v
              ? {
                  docs: {
                    uploaded: DRIVER_DOCUMENTS.length - v.missing.length,
                    required: DRIVER_DOCUMENTS.length,
                    rejected: v.rejected.length,
                  },
                  unit: v.vehicle && {
                    id: v.vehicle.id,
                    plate: v.vehicle.plate,
                    approved: v.vehicle.approved,
                    owner: v.vehicle.owner?.name,
                    mine: v.vehicle.mine,
                  },
                  request: v.request,
                }
              : {}),
            ...(x.role === "propietario"
              ? {
                  vehicles: q(
                    "SELECT id,plate,model,approved FROM vehicles WHERE owner=? ORDER BY created",
                  )
                    .all(x.id)
                    .map((c) => ({ ...c, approved: !!c.approved })),
                }
              : {}),
          };
        }),
    };
  }

  /**
   * Estado para un usuario. `lite` es el que se consulta cada pocos segundos:
   * omite los listados largos, que se piden aparte.
   */
  function snapshot(id, { lite = false } = {}) {
    return transaction(() => {
      const u = user(id),
        at = now(),
        rate = tariff(),
        today = dayStart(at, timeZone);
      sweep();
      let current = null,
        extra = {};
      if (u.role === "pasajero") {
        current = q(
            `SELECT * FROM trips WHERE passenger=? AND status IN (${inList(OPEN)}) ORDER BY created DESC LIMIT 1`,
          )
          .get(id);
        if (!current) {
          const last = q(
              "SELECT * FROM trips WHERE passenger=? AND status='completed' AND finished>? ORDER BY finished DESC LIMIT 1",
            )
            .get(id, at - RATING_MS);
          if (last && !parse(last.payload).rating) current = last;
        }
        // Un viaje con tarjeta sin pagar se muestra hasta liquidarlo.
        if (!current) current = unpaidTrip(id);
      }
      if (u.role === "conductor") {
        current = q(
            `SELECT * FROM trips WHERE driver=? AND status IN (${inList(ASSIGNED)}) ORDER BY created DESC LIMIT 1`,
          )
          .get(id);
        if (!current) {
          const last = q(
              "SELECT * FROM trips WHERE driver=? AND status='completed' AND finished>? ORDER BY finished DESC LIMIT 1",
            )
            .get(id, at - CLOSE_OUT_MS);
          const lp = last && parse(last.payload);
          if (last && !lp.cash && !lp.settled) current = last;
        }
        const loc = freshLocation(u);
        if (!current && u.approved && u.online && loc)
          current = dispatch(u, loc, rate);
        extra.earnings = cached("earn:" + id, 15000, () => ({
          today: totals("driver=? AND finished>=?", id, today),
          week: totals("driver=? AND finished>=?", id, today - 6 * 86400000),
          balance: balance(id),
        }));
      }
      let trip = current ? tripView(current, u, true) : null;
      if (trip?.status === "requested" && u.role === "conductor") {
        // Oferta: sin datos personales hasta aceptar.
        trip.offerExpires = q("SELECT expires FROM offers WHERE trip=? AND driver=?")
          .get(trip.id, id)?.expires;
        trip.passenger = {
          count: trip.passenger.count,
          rating: trip.passenger.rating,
        };
        trip.messages = [];
        const loc = parse(u.location);
        trip.pickupDistance = loc ? Math.round(distance(loc, trip.pickup)) : null;
      }
      // Último viaje cerrado: permite avisar por qué terminó.
      const lastRow =
        staff(u)
          ? null
          : q(
              `SELECT * FROM trips WHERE ${u.role === "conductor" ? "driver" : "passenger"}=? AND status IN ('completed','cancelled') ORDER BY created DESC LIMIT 1`,
            ).get(id);
      extra.last = lastRow ? tripView(lastRow, u) : null;
      if (!lite && !staff(u)) extra.history = history(id);
      if (u.role === "conductor") {
        extra.verification = lite
          ? cached("ver:" + id, 10000, () => verification(u))
          : verification(u);
        if (!lite || cached("owns:" + id, 30000, () => !!q("SELECT 1 FROM vehicles WHERE owner=?").get(id)))
          extra.owned = ownerPanel(id);
      }
      if (u.role === "propietario") extra.owned = ownerPanel(id);
      if (staff(u)) {
        extra = {
          policy: rules(),
          // Conductores en línea con GPS reciente, para el mapa.
          online: q(
            "SELECT id,name,plate,location FROM users WHERE role='conductor' AND online=1 AND deleted=0 AND blocked=0 LIMIT 5000",
          )
            .all()
            .map((d) => ({ ...d, location: freshLocation(d) }))
            .filter((d) => d.location)
            .map((d) => ({
              id: d.id,
              name: d.name,
              plate: d.plate,
              lat: d.location.lat,
              lng: d.location.lng,
            })),
          ...(lite
            ? {}
            : {
                history: [],
                drivers: users({ role: "conductor" }).items,
                passengers: users({ role: "pasajero" }).items,
              }),
          trips: q(
              `SELECT * FROM trips WHERE status IN (${inList(OPEN)}) ORDER BY created DESC LIMIT 200`,
            )
            .all()
            .map((t) => tripView(t, u)),
          recent: q(
              "SELECT * FROM trips WHERE status IN ('completed','cancelled') ORDER BY created DESC LIMIT 50",
            )
            .all()
            .map((t) => tripView(t, u)),
          stats: {
            today: totals("finished>=?", today),
            week: totals("finished>=?", today - 6 * 86400000),
            cancelledToday: q(
                "SELECT COUNT(*) n FROM trips WHERE status='cancelled' AND created>=?",
              )
              .get(today).n,
            passengers: q(
                "SELECT COUNT(*) n FROM users WHERE role='pasajero' AND deleted=0",
              )
              .get().n,
            drivers: q(
              "SELECT COUNT(*) n FROM users WHERE role='conductor' AND deleted=0",
            ).get().n,
            owners: q(
              "SELECT COUNT(*) n FROM users WHERE role='propietario' AND deleted=0",
            ).get().n,
            vehiclesPending: q(
              "SELECT COUNT(*) n FROM vehicles WHERE approved=0",
            ).get().n,
            pending: q(
              "SELECT COUNT(*) n FROM users WHERE role='conductor' AND deleted=0 AND approved=0 AND blocked=0",
            ).get().n,
            unpaid: q(
              "SELECT COUNT(*) n FROM trips WHERE status='completed' AND method='card' AND paid IS NULL",
            ).get().n,
          },
        };
      }
      const events = q(
          staff(u)
            ? "SELECT e.*,u.name ownerName,u.phone ownerPhone,u.role ownerRole FROM events e LEFT JOIN users u ON u.id=e.owner ORDER BY e.created DESC LIMIT 100"
            : "SELECT * FROM events WHERE owner=? ORDER BY created DESC LIMIT 30",
        )
        .all(...(staff(u) ? [] : [id]))
        .map((e) => ({ ...e, payload: parse(e.payload) }));
      return {
        now: at,
        user: safe(u),
        trip,
        zones: zones().filter((z) => staff(u) || z.enabled),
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

  /** Punto del tabulador más cercano que contiene la coordenada. */
  function farePlace(p) {
    let best = null;
    for (const place of (memo.places ??= q(
      "SELECT * FROM fare_places WHERE lat IS NOT NULL AND id IN (SELECT origin FROM fare_matrix UNION SELECT destination FROM fare_matrix)",
    ).all())) {
      const d = distance(p, place);
      if (d <= place.radius && (!best || d < best.d)) best = { ...place, d };
    }
    return best;
  }

  /** Tarifa del tabulador entre dos puntos, si ambos están en él. */
  function tabulated(pickup, destination, rate) {
    const a = farePlace(pickup),
      b = farePlace(destination);
    if (!a || !b || a.id === b.id) return null;
    const row =
      q("SELECT amount FROM fare_matrix WHERE origin=? AND destination=?").get(a.id, b.id) ||
      q("SELECT amount FROM fare_matrix WHERE origin=? AND destination=?").get(b.id, a.id);
    if (!row) return null;
    const night = rate.nightPct > 0 && isNight(rate, localHour(now(), timeZone));
    return {
      amount: Math.round(row.amount * (night ? 1 + rate.nightPct / 100 : 1)),
      km: Math.round((distance(pickup, destination) * rate.roadFactor) / 100) / 10,
      minutes: Math.max(1, Math.round((distance(pickup, destination) * rate.roadFactor) / (25000 / 60))),
      night,
      source: "tabulador",
      from: a.name,
      to: b.name,
    };
  }

  /**
   * Importa el tabulador: primera fila «ORIGEN,destino1,destino2…» y una fila
   * por origen con sus tarifas. Celdas vacías se ignoran.
   */
  function importFares(text) {
    const rows = String(text || "")
      .replace(/\r/g, "")
      .split("\n")
      .map((line) => line.split(/[,;\t]/).map((c) => c.trim().replace(/^"|"$/g, "")))
      .filter((r) => r.some(Boolean));
    if (rows.length < 2 || rows[0].length < 2)
      throw fail(400, "Pega la tabla con encabezado: ORIGEN y los destinos");
    const name = (x) => clean(x, 80).toUpperCase().replace(/\s+/g, " ");
    const destinations = rows[0].slice(1).map(name);
    if (destinations.some((d) => !d)) throw fail(400, "Hay un destino sin nombre en el encabezado");
    const placeId = (n) => {
      const found = q("SELECT id FROM fare_places WHERE name=?").get(n);
      if (found) return found.id;
      const id = randomUUID();
      q("INSERT INTO fare_places(id,name,source) VALUES(?,?,NULL)").run(id, n);
      return id;
    };
    let cells = 0;
    const errors = [];
    transaction(() => {
      const ids = destinations.map(placeId);
      rows.slice(1).forEach((r, i) => {
        const origin = name(r[0]);
        if (!origin) return;
        const from = placeId(origin);
        r.slice(1, ids.length + 1).forEach((cell, j) => {
          if (!cell) return;
          const amount = Number(cell.replace(/[$\s]/g, ""));
          if (!Number.isFinite(amount) || amount <= 0 || amount > 5000)
            return errors.push(`Fila ${i + 2}, ${destinations[j]}: «${cell}»`);
          q("INSERT OR REPLACE INTO fare_matrix VALUES(?,?,?)").run(from, ids[j], amount);
          cells++;
        });
      });
      if (errors.length > 20) throw fail(400, "Demasiadas celdas inválidas: " + errors.slice(0, 5).join("; "));
    });
    memo = {};
    return { cells, errors, places: q("SELECT COUNT(*) n FROM fare_places").get().n };
  }

  /** Ubicación de un punto del tabulador (desde CSV, mapa o geocodificador). */
  function locatePlace({ name, id, lat, lng, radius, source = "central" }) {
    const place = id
      ? q("SELECT * FROM fare_places WHERE id=?").get(id)
      : q("SELECT * FROM fare_places WHERE name=?").get(clean(name, 80).toUpperCase().replace(/\s+/g, " "));
    if (!place) throw fail(404, "Punto no encontrado: " + (name || id));
    const p = point({ lat: Number(lat), lng: Number(lng) }),
      r = Math.round(Number(radius) || place.radius || 700);
    if (r < 100 || r > 5000) throw fail(400, "Radio de 100 a 5000 m");
    q("UPDATE fare_places SET lat=?,lng=?,radius=?,source=? WHERE id=?").run(p.lat, p.lng, r, source, place.id);
    memo = {};
    return place.id;
  }

  function farePlaces() {
    return q(
      "SELECT p.*,(SELECT COUNT(*) FROM fare_matrix m WHERE m.origin=p.id OR m.destination=p.id) cells FROM fare_places p ORDER BY lat IS NOT NULL, name",
    ).all();
  }

  function fareFor(pickup, destination, rate, route) {
    const official = tabulated(pickup, destination, rate);
    if (official) return official;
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
        const old = q("SELECT * FROM requests WHERE owner=? AND key=?")
          .get(id, key);
        if (old) {
          if (old.fingerprint !== fingerprint)
            throw fail(409, "Petición ya utilizada");
          return parse(old.result);
        }
      }
      let result = { ok: true };
      const admin = () => {
        if (!staff(u)) throw fail(403, "Solo central");
      };
      // Dinero, tarifas, reglas y personal: solo la cuenta administradora.
      const owner = () => {
        if (u.role !== "admin") throw fail(403, "Solo la administración");
      };
      const at = now();

      if (action === "approve") {
        admin();
        const target = user(d.id);
        if (target?.role !== "conductor")
          throw fail(404, "Conductor no encontrado");
        if (d.approved) {
          const v = verification(target);
          if (requireDocuments && v.missing.length)
            throw fail(409, "Faltan documentos: " + v.missing.join(", "));
          if (requireDocuments && v.rejected.length)
            throw fail(409, "Hay documentos rechazados pendientes de corregir");
          // Aprobar la cuenta aprueba los documentos revisados.
          q(
            "UPDATE documents SET status='approved',reviewed=? WHERE user=? AND vehicle IS NULL AND status='pending' AND kind<>'shift'",
          ).run(at, d.id);
          // Y también su unidad, si aún no lo está y está completa.
          const car = vehicleRow(target.vehicle_id);
          if (car && !car.approved) approveVehicle(car, at);
        }
        q("UPDATE users SET approved=?,online=0 WHERE id=?").run(
          d.approved ? 1 : 0,
          d.id,
        );
      } else if (action === "vehicle-approve") {
        admin();
        const car = vehicleRow(d.id);
        if (!car) throw fail(404, "Unidad no encontrada");
        if (d.approved) approveVehicle(car, at);
        else {
          q("UPDATE vehicles SET approved=0 WHERE id=?").run(car.id);
          q("UPDATE users SET online=0 WHERE vehicle_id=?").run(car.id);
        }
      } else if (action === "vehicle-add") {
        if (!["propietario", "conductor"].includes(u.role))
          throw fail(403, "Solo propietarios");
        result = { ok: true, vehicle: addVehicle(id, d) };
        // Un conductor sin unidad empieza a manejar la que registra.
        if (u.role === "conductor" && !u.vehicle_id)
          assign(id, result.vehicle.id);
      } else if (action === "link-request") {
        if (u.role !== "conductor") throw fail(403, "Solo choferes");
        const car = q("SELECT * FROM vehicles WHERE plate=?").get(
          clean(d.plate, 15).toUpperCase(),
        );
        if (!car)
          throw fail(
            404,
            "Esa unidad aún no está registrada. Pide al propietario que la registre primero.",
          );
        requestLink(id, car);
      } else if (action === "link-respond") {
        const link = q(
          "SELECT l.*,v.owner FROM links l JOIN vehicles v ON v.id=l.vehicle WHERE l.id=?",
        ).get(d.id);
        if (!link || link.owner !== id || link.status !== "pending")
          throw fail(404, "Solicitud no encontrada");
        q("UPDATE links SET status=?,responded=? WHERE id=?").run(
          d.accept ? "active" : "rejected",
          at,
          link.id,
        );
        if (d.accept) {
          q(
            "UPDATE links SET status='ended',responded=? WHERE driver=? AND status='active' AND id<>?",
          ).run(at, link.driver, link.id);
          assign(link.driver, link.vehicle);
        }
      } else if (action === "unassign") {
        // El propietario retira a un chofer, o el chofer deja la unidad.
        const driver = user(d.driver || id),
          car = vehicleRow(driver?.vehicle_id);
        if (!car || (car.owner !== id && driver.id !== id))
          throw fail(404, "Chofer no encontrado");
        if (driver.id === car.owner && driver.id === id && d.driver === undefined)
          throw fail(409, "Eres el propietario de esta unidad");
        q(
          "UPDATE links SET status='ended',responded=? WHERE driver=? AND vehicle=? AND status='active'",
        ).run(at, driver.id, car.id);
        assign(driver.id, null);
      } else if (action === "doc-review") {
        admin();
        const doc = q("SELECT * FROM documents WHERE id=?").get(d.id);
        if (!doc) throw fail(404, "Documento no encontrado");
        if (!["approved", "rejected"].includes(d.status))
          throw fail(400, "Estado inválido");
        const note = clean(d.note, 160);
        if (d.status === "rejected" && !note)
          throw fail(400, "Escribe el motivo del rechazo");
        q("UPDATE documents SET status=?,note=?,reviewed=? WHERE id=?").run(
          d.status,
          note,
          at,
          d.id,
        );
        // Un documento rechazado retira la aprobación hasta corregirlo.
        if (d.status === "rejected" && doc.vehicle) {
          q("UPDATE vehicles SET approved=0 WHERE id=?").run(doc.vehicle);
          q("UPDATE users SET online=0 WHERE vehicle_id=?").run(doc.vehicle);
        } else if (d.status === "rejected" && doc.kind !== "shift")
          q("UPDATE users SET approved=0,online=0 WHERE id=?").run(doc.user);
      } else if (action === "staff-create") {
        owner();
        result = {
          ok: true,
          user: register({ ...d, role: "operador" }, true),
        };
      } else if (action === "block") {
        admin();
        const target = user(d.id);
        if (!target || staff(target)) throw fail(404, "Cuenta no encontrada");
        q("UPDATE users SET blocked=?,online=0 WHERE id=?").run(
          d.blocked ? 1 : 0,
          d.id,
        );
        if (d.blocked)
          q("DELETE FROM sessions WHERE user=?").run(d.id);
      } else if (action === "reset-code") {
        admin();
        const target = user(d.id);
        if (!target || target.deleted || staff(target))
          throw fail(404, "Cuenta no encontrada");
        const code = String(randomInt(0, 100000000)).padStart(8, "0");
        q(
          "UPDATE users SET reset_hash=?,reset_expires=?,failed=0,locked_until=0 WHERE id=?",
        ).run(hash(code), at + 30 * 60000, d.id);
        result = { ok: true, code, email: target.email, minutes: 30 };
      } else if (action === "online") {
        if (u.role !== "conductor" || !u.approved)
          throw fail(403, "Tu cuenta aún no está aprobada por la central");
        const value = typeof d.online === "boolean" ? d.online : !u.online;
        if (value && requirePhone && !u.phone_verified)
          throw fail(403, "Verifica tu teléfono antes de conectarte");
        const car = vehicleRow(u.vehicle_id);
        if (value && !car)
          throw fail(409, "Necesitas una unidad asignada para conectarte");
        if (value && !car.approved)
          throw fail(409, "La central aún no aprueba la unidad " + car.plate);
        if (value && verification(u).shiftSelfie)
          throw fail(428, "Tómate una selfie para iniciar tu jornada");
        q("UPDATE users SET online=? WHERE id=?").run(
          value ? 1 : 0,
          id,
        );
      } else if (action === "zone-save") {
        owner();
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
        q("INSERT OR REPLACE INTO zones VALUES(?,?)").run(
          z.id,
          JSON.stringify(z),
        );
        monitors.clear();
        memo = {};
      } else if (action === "zone-delete") {
        owner();
        q("DELETE FROM zones WHERE id=?").run(d.id);
        monitors.clear();
        memo = {};
      } else if (action === "policy") {
        owner();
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
        q("UPDATE policy SET payload=? WHERE id=1").run(
          JSON.stringify(p),
        );
        monitors.clear();
        memo = {};
      } else if (action === "tariff") {
        owner();
        q("UPDATE policy SET payload=? WHERE id=2").run(
          JSON.stringify(validateTariff(d)),
        );
        memo = {};
      } else if (action === "fares-import") {
        owner();
        result = { ok: true, ...importFares(d.text) };
      } else if (action === "fares-locate") {
        owner();
        // Una ubicación o varias: «nombre,lat,lng[,radio]» por línea.
        if (typeof d.text === "string") {
          let done = 0;
          const missing = [];
          for (const line of d.text.replace(/\r/g, "").split("\n")) {
            const [n, la, ln, r] = line.split(/[,;\t]/).map((x) => x.trim());
            if (!n || !Number.isFinite(Number(la))) continue;
            try {
              locatePlace({ name: n, lat: la, lng: ln, radius: r });
              done++;
            } catch {
              missing.push(n);
            }
          }
          result = { ok: true, done, missing };
        } else locatePlace(d);
      } else if (action === "fares-clear") {
        owner();
        q("DELETE FROM fare_matrix").run();
        q("DELETE FROM fare_places").run();
        memo = {};
      } else if (action === "resolve") {
        admin();
        q("UPDATE events SET resolved=1 WHERE id=?").run(d.id);
      } else if (action === "profile") {
        const name = clean(d.name, 60),
          phone = phoneOf(d.phone);
        if (name.length < 2) throw fail(400, "Escribe tu nombre");
        if (!staff(u) && (phone.length < 10 || phone.length > 15))
          throw fail(400, "Escribe tu teléfono a 10 dígitos");
        // Un número nuevo debe verificarse otra vez.
        q(
          "UPDATE users SET name=?,phone=?,phone_verified=CASE WHEN phone IS ? THEN phone_verified ELSE 0 END WHERE id=?",
        ).run(name, phone || null, phone || null, id);
      } else if (action === "password") {
        unlocked(u);
        if (!verify(u, d.current)) {
          strike(u);
          result = { ok: false, error: "La contraseña actual no coincide" };
        } else {
          const salt = randomBytes(16).toString("hex");
          q("UPDATE users SET salt=?,password=? WHERE id=?").run(
            salt,
            password(checkPassword(d.next), salt),
            id,
          );
          q("DELETE FROM sessions WHERE user=? AND token<>?").run(
            id,
            ctx.token ? hash(ctx.token) : "",
          );
        }
      } else if (action === "delete-account") {
        if (staff(u))
          throw fail(403, "La cuenta de central no se elimina desde la app");
        unlocked(u);
        if (!verify(u, d.password)) {
          strike(u);
          result = { ok: false, error: "La contraseña no coincide" };
        } else {
          if (
            q(
                `SELECT id FROM trips WHERE (passenger=? OR driver=?) AND status IN (${inList(OPEN)})`,
              )
              .get(id, id)
          )
            throw fail(409, "Termina o cancela tu viaje antes de eliminar la cuenta");
          // Sus unidades dejan de operar: los choferes quedan sin unidad.
          const cars = q("SELECT id FROM vehicles WHERE owner=?").all(id);
          for (const car of cars) {
            if (
              q(
                `SELECT t.id FROM trips t JOIN users u ON u.id=t.driver WHERE u.vehicle_id=? AND t.status IN (${inList(ASSIGNED)})`,
              ).get(car.id)
            )
              throw fail(409, "Uno de tus choferes tiene un viaje en curso");
            q(
              "UPDATE users SET vehicle_id=NULL,plate=NULL,vehicle=NULL,online=0 WHERE vehicle_id=?",
            ).run(car.id);
            q("UPDATE vehicles SET approved=0 WHERE id=?").run(car.id);
            q(
              "UPDATE links SET status='ended',responded=? WHERE vehicle=? AND status IN ('pending','active')",
            ).run(at, car.id);
          }
          q(
            "UPDATE links SET status='cancelled',responded=? WHERE driver=? AND status IN ('pending','active')",
          ).run(at, id);
          // Se conservan los viajes para contabilidad, sin datos personales.
          q(
            "UPDATE users SET email=?,name='Cuenta eliminada',phone=NULL,plate=NULL,vehicle=NULL,vehicle_id=NULL,location=NULL,password=?,online=0,approved=0,deleted=1 WHERE id=?",
          ).run(
            `eliminada-${id}@invalid`,
            randomBytes(64).toString("hex"),
            id,
          );
          q("DELETE FROM sessions WHERE user=?").run(id);
          q("DELETE FROM requests WHERE owner=?").run(id);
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
        q("UPDATE users SET location=? WHERE id=?").run(
          JSON.stringify(p),
          id,
        );
        if (u.role === "conductor") {
          const active = q("SELECT * FROM trips WHERE driver=? AND status='active'")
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
            q("UPDATE trips SET payload=? WHERE id=?").run(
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
        if (requirePhone && !u.phone_verified)
          throw fail(403, "Verifica tu teléfono para pedir un taxi");
        if (
          q(
              `SELECT id FROM trips WHERE passenger=? AND status IN (${inList(OPEN)})`,
            )
            .get(id)
        )
          throw fail(409, "Ya tienes un viaje en curso");
        if (unpaidTrip(id))
          throw fail(409, "Tienes un pago pendiente de tu viaje anterior");
        const method = d.payment === "card" ? "card" : "cash";
        if (method === "card" && !ctx.card)
          throw fail(400, "El pago con tarjeta no está disponible por ahora");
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
          payment: method,
          accessible: d.accessible === true,
          meters: 0,
          messages: [],
          track: [],
          created: at,
          searchSince: at,
        };
        q(
          "INSERT INTO trips(id,passenger,driver,status,payload,created,fare,method) VALUES(?,?,NULL,'requested',?,?,?,?)",
        ).run(tid, id, JSON.stringify(t), at, fare.amount, method);
        result.tripId = tid;
        result.quote = fare;
      } else if (action === "settle") {
        owner();
        const target = user(d.id),
          amount = round2(Number(d.amount));
        if (target?.role !== "conductor")
          throw fail(404, "Conductor no encontrado");
        if (!Number.isFinite(amount) || !amount || Math.abs(amount) > 1000000)
          throw fail(400, "Importe inválido");
        q("INSERT INTO payouts VALUES(?,?,?,?,?)").run(
          randomUUID(),
          d.id,
          amount,
          clean(d.note, 160),
          at,
        );
        result.balance = balance(d.id);
      } else if (action === "sos" && !d.tripId) {
        event(id, "SOS", {
          tripId: null,
          source: u.role,
          location: parse(u.location),
        });
      } else {
        const row = q("SELECT * FROM trips WHERE id=?").get(d.tripId);
        if (!row) throw fail(404, "Viaje no encontrado");
        const t = parse(row.payload),
          isPassenger = row.passenger === id,
          isDriver = row.driver === id,
          rate = tariff();
        let commission = row.commission || 0,
          cardFee = row.card_fee || 0,
          finished = row.finished,
          method = row.method || "cash";
        if (action === "accept" || action === "reject") {
          if (u.role !== "conductor" || !u.approved || !u.online)
            throw fail(403, "Conductor no disponible");
          const offer = q("SELECT * FROM offers WHERE trip=? AND driver=?")
            .get(row.id, id);
          if (
            row.status !== "requested" ||
            !offer ||
            offer.status !== "pending" ||
            offer.expires < at
          )
            throw fail(409, "La oferta venció o ya fue asignada");
          if (action === "reject")
            q(
              "UPDATE offers SET status='rejected' WHERE trip=? AND driver=?",
            ).run(row.id, id);
          else {
            if (
              q(
                  `SELECT id FROM trips WHERE driver=? AND status IN (${inList(ASSIGNED)})`,
                )
                .get(id)
            )
              throw fail(409, "Ya tienes un viaje");
            q("UPDATE trips SET driver=?,vehicle=? WHERE id=?").run(
              id,
              u.vehicle_id,
              row.id,
            );
            t.status = "accepted";
            t.accepted = at;
            q(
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
            // Comisión de la plataforma (porcentaje más fijo por viaje) y, con
            // tarjeta, el costo de la pasarela; ambos se descuentan al chofer.
            cardFee =
              method === "card"
                ? round2((t.estimate * rate.cardFeePct) / 100 + rate.cardFeeFixed)
                : 0;
            commission = round2(
              (t.estimate * rate.commissionPct) / 100 + rate.commissionFixed + cardFee,
            );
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
            q("UPDATE trips SET driver=NULL WHERE id=?").run(row.id);
            q("DELETE FROM offers WHERE trip=? AND driver<>?").run(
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
              q(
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
            q(
              "UPDATE users SET rating_sum=rating_sum+?,rating_count=rating_count+1 WHERE id=?",
            ).run(d.stars, row.passenger);
          } else if (action === "cash") {
            if (!isDriver || row.status !== "completed" || t.cash || row.paid)
              throw fail(400, "Cobro no disponible");
            if (method === "card") {
              // El pasajero terminó pagando en efectivo.
              method = t.payment = "cash";
              cardFee = 0;
              commission = round2(
                (t.estimate * rate.commissionPct) / 100 + rate.commissionFixed,
              );
            }
            if (!Number.isFinite(d.amount) || d.amount < t.estimate)
              throw fail(400, "El efectivo recibido no cubre la tarifa");
            if (d.amount > 100000) throw fail(400, "Importe inválido");
            t.cash = {
              received: d.amount,
              change: round2(d.amount - t.estimate),
            };
          } else if (action === "close") {
            if (!isDriver || row.status !== "completed" || !row.paid)
              throw fail(400, "El pago con tarjeta aún no se confirma");
            t.settled = true;
          } else throw fail(400, "Acción desconocida");
        }
        // Rechazar una oferta no modifica el viaje.
        if (action !== "reject")
          q(
            "UPDATE trips SET status=?,payload=?,commission=?,finished=?,method=?,card_fee=? WHERE id=?",
          ).run(
            t.status,
            JSON.stringify(t),
            commission,
            finished,
            method,
            cardFee,
            row.id,
          );
      }
      if (!["location", "quote"].includes(action)) cache.clear();
      if (key && !volatile && result.ok)
        q(
          "INSERT INTO requests(owner,key,fingerprint,result,created) VALUES(?,?,?,?,?)",
        ).run(id, key, fingerprint, JSON.stringify(result), at);
      return result;
    });
  }

  /** Aprueba una unidad (exige sus documentos si la central los pide). */
  function approveVehicle(car, at) {
    const v = vehicleView(car);
    if (requireDocuments && v.missing.length)
      throw fail(409, `Faltan documentos de la unidad ${car.plate}`);
    if (requireDocuments && v.rejected.length)
      throw fail(409, `La unidad ${car.plate} tiene documentos rechazados`);
    q(
      "UPDATE documents SET status='approved',reviewed=? WHERE vehicle=? AND status='pending'",
    ).run(at, car.id);
    q("UPDATE vehicles SET approved=1 WHERE id=?").run(car.id);
  }

  /** Último documento personal de cada tipo. */
  function documents(userId) {
    const latest = new Map();
    for (const doc of q(
      "SELECT id,kind,mime,size,status,note,created,reviewed FROM documents WHERE user=? AND vehicle IS NULL AND status<>'replaced' ORDER BY created",
    ).all(userId))
      latest.set(doc.kind, doc);
    return latest;
  }
  function verification(u) {
    const docs = documents(u.id),
      selfies = [docs.get("selfie"), docs.get("shift")]
        .filter(Boolean)
        .map((x) => x.created),
      last = selfies.length ? Math.max(...selfies) : 0,
      hours = tariff().shiftSelfieHours,
      car = vehicleRow(u.vehicle_id),
      link = q(
        "SELECT l.id,l.created,v.plate,o.name owner FROM links l JOIN vehicles v ON v.id=l.vehicle JOIN users o ON o.id=v.owner WHERE l.driver=? AND l.status='pending' ORDER BY l.created DESC LIMIT 1",
      ).get(u.id);
    return {
      documents: DRIVER_DOCUMENTS.map(
        (kind) => docs.get(kind) || { kind, status: "missing" },
      ),
      missing: DRIVER_DOCUMENTS.filter((k) => !docs.has(k)),
      rejected: DRIVER_DOCUMENTS.filter(
        (k) => docs.get(k)?.status === "rejected",
      ),
      vehicle: car ? { ...vehicleView(car), mine: car.owner === u.id } : null,
      request: link || null,
      lastSelfie: last || null,
      shiftSelfie:
        requireDocuments && hours > 0 && now() - last > hours * 3600000,
    };
  }

  /** Guarda un documento personal o de una unidad propia. */
  function upload(userId, kind, mime, data, vehicleId = null) {
    const u = user(userId);
    if (!u || u.deleted) throw fail(401, "Inicia sesión");
    if (!DOCUMENT_KINDS.includes(kind)) throw fail(400, "Tipo de documento inválido");
    let car = null;
    if (VEHICLE_DOCUMENTS.includes(kind)) {
      car = vehicleRow(vehicleId || u.vehicle_id);
      if (!car || car.owner !== userId)
        throw fail(403, "Solo el propietario sube los documentos de la unidad");
    } else if (u.role !== "conductor" && kind !== "selfie")
      throw fail(403, "Solo conductores");
    const magic = MIME[mime];
    if (!magic || !magic.every((b, i) => data[i] === b))
      throw fail(415, "Sube una foto (JPG, PNG o WebP) o un PDF");
    if (["selfie", "shift", "vehicle"].includes(kind) && mime === "application/pdf")
      throw fail(415, "Debe ser una foto");
    if (data.length < 1000) throw fail(400, "El archivo está vacío o dañado");
    const id = randomUUID(),
      at = now();
    writeFileSync(join(folder, id), data, { mode: 0o600 });
    transaction(() => {
      if (car)
        q(
          "UPDATE documents SET status='replaced' WHERE vehicle=? AND kind=? AND status<>'replaced'",
        ).run(car.id, kind);
      else if (kind !== "shift")
        q(
          "UPDATE documents SET status='replaced' WHERE user=? AND vehicle IS NULL AND kind=? AND status<>'replaced'",
        ).run(userId, kind);
      q("INSERT INTO documents VALUES(?,?,?,?,?,?,?,?,?,NULL,?)").run(
        id,
        userId,
        kind,
        mime,
        data.length,
        createHash("sha256").update(data).digest("hex"),
        kind === "shift" ? "approved" : "pending",
        "",
        at,
        car?.id ?? null,
      );
    });
    cache.clear();
    return { id, kind, status: kind === "shift" ? "approved" : "pending" };
  }

  /** Lee un documento: quien lo subió, el dueño de la unidad o la central. */
  function readDocument(viewerId, docId) {
    const viewer = user(viewerId),
      doc = q("SELECT * FROM documents WHERE id=?").get(String(docId)),
      car = doc?.vehicle ? vehicleRow(doc.vehicle) : null;
    if (
      !doc ||
      !(doc.user === viewerId || staff(viewer) || car?.owner === viewerId)
    )
      throw fail(404, "Documento no encontrado");
    return { mime: doc.mime, data: readFileSync(join(folder, doc.id)) };
  }

  /** Documentos de un chofer o de una unidad, para la central. */
  function reviewDocuments(viewerId, userId, vehicleId) {
    if (!staff(user(viewerId))) throw fail(403, "Solo central");
    if (vehicleId) {
      const car = vehicleRow(vehicleId);
      if (!car) throw fail(404, "Unidad no encontrada");
      return { vehicle: vehicleView(car, true) };
    }
    const target = user(userId);
    if (!target) throw fail(404, "Cuenta no encontrada");
    return {
      user: safe(target),
      ...verification(target),
      shifts: q(
        "SELECT id,created FROM documents WHERE user=? AND kind='shift' ORDER BY created DESC LIMIT 6",
      ).all(userId),
    };
  }

  /** Genera un código de verificación del teléfono (máximo 6 al día). */
  function otpIssue(userId) {
    return transaction(() => {
      const u = user(userId),
        at = now(),
        day = new Date(at).toISOString().slice(0, 10);
      if (!u || u.deleted) throw fail(401, "Inicia sesión");
      if (!u.phone) throw fail(400, "Agrega tu teléfono en tu cuenta");
      if (u.phone_verified) throw fail(409, "Tu teléfono ya está verificado");
      if (u.otp_sent && at - u.otp_sent < 60000)
        throw fail(429, "Espera un minuto para pedir otro código");
      const count = u.otp_day === day ? u.otp_count : 0;
      if (count >= 6)
        throw fail(429, "Llegaste al límite de códigos de hoy. Intenta mañana.");
      const code = String(randomInt(0, 1000000)).padStart(6, "0");
      q(
        "UPDATE users SET otp_hash=?,otp_expires=?,otp_tries=0,otp_sent=?,otp_day=?,otp_count=? WHERE id=?",
      ).run(hash(userId + code), at + OTP_MS, at, day, count + 1, userId);
      return { code, phone: u.phone };
    });
  }

  function otpCheck(userId, code) {
    return transaction(() => {
      const u = user(userId);
      if (!u?.otp_hash || u.otp_expires < now())
        throw fail(400, "El código venció. Pide uno nuevo.");
      if (u.otp_tries >= 5)
        throw fail(429, "Demasiados intentos. Pide un código nuevo.");
      const given = Buffer.from(hash(userId + clean(code, 10)));
      if (!timingSafeEqual(given, Buffer.from(u.otp_hash))) {
        q("UPDATE users SET otp_tries=otp_tries+1 WHERE id=?").run(userId);
        throw fail(400, "Código incorrecto");
      }
      // Un mismo número no puede verificar dos cuentas del mismo tipo.
      if (
        q(
          "SELECT id FROM users WHERE phone=? AND role=? AND phone_verified=1 AND deleted=0 AND id<>?",
        ).get(u.phone, u.role, userId)
      )
        throw fail(409, "Este teléfono ya está registrado en otra cuenta");
      q(
        "UPDATE users SET phone_verified=1,otp_hash=NULL,otp_expires=NULL WHERE id=?",
      ).run(userId);
      cache.clear();
      return { ok: true };
    });
  }

  /** Viaje con tarjeta que el pasajero aún debe (últimos 30 días). */
  function unpaidTrip(passengerId) {
    return q(
      "SELECT * FROM trips WHERE passenger=? AND status='completed' AND method='card' AND paid IS NULL AND finished>? ORDER BY finished DESC LIMIT 1",
    ).get(passengerId, now() - 30 * 86400000);
  }

  /** Datos para crear el cobro con tarjeta de un viaje del pasajero. */
  function payable(passengerId, tripId) {
    const row = q("SELECT * FROM trips WHERE id=?").get(tripId);
    if (!row || row.passenger !== passengerId)
      throw fail(404, "Viaje no encontrado");
    if (row.status !== "completed" || row.method !== "card")
      throw fail(409, "Este viaje no se paga con tarjeta");
    if (row.paid) throw fail(409, "Este viaje ya está pagado");
    const t = parse(row.payload);
    return {
      tripId: row.id,
      amount: row.fare,
      title: `Viaje Cerca: ${t.origin} a ${t.destinationName}`.slice(0, 120),
      checkout: t.checkout || null,
    };
  }

  function saveCheckout(tripId, checkout) {
    transaction(() => {
      const row = q("SELECT payload FROM trips WHERE id=?").get(tripId),
        t = parse(row.payload);
      t.checkout = checkout;
      q("UPDATE trips SET payload=? WHERE id=?").run(JSON.stringify(t), tripId);
    });
  }

  /**
   * Registra un pago aprobado por la pasarela. Es idempotente: la pasarela
   * puede avisar varias veces del mismo pago.
   */
  function confirmPayment(tripId, { id, amount, provider }) {
    return transaction(() => {
      const row = q("SELECT * FROM trips WHERE id=?").get(String(tripId));
      if (!row || row.status !== "completed" || row.method !== "card")
        return false;
      if (row.paid) return true;
      if (!Number.isFinite(amount) || amount + 0.005 < row.fare) return false;
      const t = parse(row.payload);
      t.paidInfo = { provider, id: String(id), amount, at: now() };
      q("UPDATE trips SET paid=?,payload=? WHERE id=?").run(
        now(),
        JSON.stringify(t),
        row.id,
      );
      return true;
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
      "forma_pago",
      "pagado",
      "cargo_cancelacion",
      "cancelado_por",
      "calificacion",
    ];
    const lines = q(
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
          row.method || "cash",
          row.status !== "completed"
            ? ""
            : row.method === "card"
              ? row.paid
                ? "si"
                : "pendiente"
              : "si",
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
    history,
    users,
    balances,
    payable,
    saveCheckout,
    confirmPayment,
    upload,
    farePlaces,
    locatePlace,
    readDocument,
    reviewDocuments,
    otpIssue,
    otpCheck,
    healthy() {
      return q("SELECT 1 ok").get().ok === 1;
    },
    logout(token) {
      q("DELETE FROM sessions WHERE token=?").run(hash(token));
    },
    close() {
      db.close();
      if (temporary) rmSync(folder, { recursive: true, force: true });
    },
  };
}
