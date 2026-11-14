import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { service, inside, distance } from "../backend/service.mjs";
import { edgeDistance } from "../backend/geo.mjs";
import { defaultTariff, quote, isNight } from "../backend/fares.mjs";
import { places } from "../backend/places.mjs";
import { createApp } from "../server.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";

const password = "fixture-password-123";
const payload = {
  pickup: { lat: 20.12, lng: -98.74 },
  destination: { lat: 20.13, lng: -98.73 },
  origin: "Plaza Juárez",
  destinationName: "Central",
};
const status = (code) => (e) => e.status === code;

/** Servicio en memoria con reloj controlable. */
function world() {
  const clock = { at: Date.UTC(2026, 0, 15, 18, 0, 0) }; // mediodía en México
  const s = service(":memory:", { now: () => clock.at });
  const account = (role, email, extra = {}) =>
    s.register({
      role,
      email,
      name: "Persona prueba",
      phone: "771 123 4567",
      password,
      accept: true,
      plate: "HID-123",
      vehicle: "Sedán blanco",
      ...extra,
    });
  const admin = s.register(
    { role: "admin", email: "a@example.test", name: "Central", password },
    true,
  );
  const driver = (email, at = payload.pickup) => {
    const d = account("conductor", email);
    s.command(admin.id, "approve", { id: d.id, approved: true });
    s.command(d.id, "online");
    s.command(d.id, "location", { ...at, accuracy: 5 });
    return d;
  };
  return {
    s,
    clock,
    admin,
    account,
    driver,
    wait: (seconds) => (clock.at += seconds * 1000),
  };
}

test("viaje completo: oferta exclusiva, PIN, chat, SOS, cobro y calificaciones", () => {
  const { s, admin, account, driver } = world();
  try {
    const p = account("pasajero", "p@example.test"),
      pending = account("conductor", "x@example.test");
    assert.throws(() => s.command(pending.id, "online"), status(403));
    const d = driver("d@example.test"),
      other = driver("o@example.test");
    const { tripId, quote: q } = s.command(
      p.id,
      "request",
      payload,
      "request-fixture-001",
    );
    assert.equal(q.amount, 45);
    assert.equal(q.source, "estimate");
    const offer = s.snapshot(d.id).trip;
    assert.equal(offer.id, tripId);
    assert.equal(offer.pin, undefined);
    assert.equal(offer.passenger.name, undefined, "oferta sin datos personales");
    assert.equal(offer.pickupDistance, 0);
    assert.equal(s.snapshot(other.id).trip.id, tripId);

    s.command(d.id, "accept", { tripId });
    assert.throws(() => s.command(other.id, "accept", { tripId }), status(409));
    assert.throws(
      () => s.command(other.id, "message", { tripId, text: "no" }),
      status(403),
    );
    assert.equal(s.snapshot(other.id).trip, null);
    const seenByPassenger = s.snapshot(p.id).trip;
    assert.equal(seenByPassenger.driver.phone, "7711234567");
    assert.equal(seenByPassenger.driver.plate, "HID-123");
    assert.equal(s.snapshot(d.id).trip.passenger.phone, "7711234567");
    assert.equal(s.snapshot(d.id).trip.pin, undefined);

    s.command(d.id, "arrive", { tripId });
    assert.throws(
      () => s.command(d.id, "start", { tripId, pin: "bad" }),
      status(400),
    );
    s.command(d.id, "start", { tripId, pin: s.snapshot(p.id).trip.pin });
    s.command(d.id, "message", { tripId, text: "A bordo" });
    assert.equal(s.snapshot(p.id).trip.messages[0].text, "A bordo");
    s.command(p.id, "sos", { tripId });
    const sos = s.snapshot(admin.id).events[0];
    assert.equal(sos.kind, "SOS");
    assert.equal(sos.ownerPhone, "7711234567");

    s.command(d.id, "finish", { tripId });
    // El conductor cierra el cobro antes de recibir nuevas ofertas.
    assert.equal(s.snapshot(d.id).trip.status, "completed");
    assert.throws(
      () => s.command(d.id, "cash", { tripId, amount: 10 }),
      status(400),
    );
    s.command(d.id, "cash", { tripId, amount: 100 });
    assert.throws(
      () => s.command(d.id, "cash", { tripId, amount: 100 }),
      status(400),
    );
    s.command(d.id, "rate-passenger", { tripId, stars: 4 });
    assert.equal(s.snapshot(d.id).trip, null);
    assert.equal(s.snapshot(d.id).earnings.today.trips, 1);
    assert.equal(s.snapshot(d.id).earnings.today.fares, 45);

    // El pasajero ve el viaje terminado hasta calificar.
    const done = s.snapshot(p.id).trip;
    assert.equal(done.status, "completed");
    assert.equal(done.cash.change, 55);
    assert.equal(done.driverLocation, null, "sin rastreo tras el viaje");
    assert.equal(done.driver.phone, undefined);
    s.command(p.id, "rate", { tripId, stars: 5, comment: "Limpia" });
    assert.throws(
      () => s.command(p.id, "rate", { tripId, stars: 4 }),
      status(400),
    );
    assert.equal(s.snapshot(p.id).trip, null);
    assert.equal(s.snapshot(d.id).history[0].rating.stars, 5);
    assert.equal(s.snapshot(d.id).user.rating, 5);
    assert.equal(s.snapshot(p.id).user.rating, 4);
    assert.equal(s.snapshot(admin.id).stats.today.trips, 1);

    const csv = s.exportTrips();
    assert.match(csv, /Plaza Juárez/);
    assert.match(csv, /completed/);
  } finally {
    s.close();
  }
});

test("despacho por cercanía, reoferta y búsqueda con tiempo límite", () => {
  const { s, account, driver, wait } = world();
  try {
    const p = account("pasajero", "p@example.test"),
      near = driver("near@example.test"),
      far = driver("far@example.test", { lat: 20.5, lng: -98.74 });
    const { tripId } = s.command(p.id, "request", payload);
    assert.equal(s.snapshot(near.id).trip.id, tripId);
    assert.equal(s.snapshot(far.id).trip, null, "fuera del radio");

    // La oferta vence y, tras una pausa, vuelve a ofrecerse.
    wait(50);
    s.command(near.id, "location", { ...payload.pickup, accuracy: 5 });
    assert.equal(s.snapshot(near.id).trip, null);
    wait(40);
    s.command(near.id, "location", { ...payload.pickup, accuracy: 5 });
    assert.equal(s.snapshot(near.id).trip.id, tripId);

    // Un rechazo es definitivo para ese conductor.
    s.command(near.id, "reject", { tripId });
    wait(60);
    s.command(near.id, "location", { ...payload.pickup, accuracy: 5 });
    assert.equal(s.snapshot(near.id).trip, null);

    // Sin conductor, la búsqueda se cancela sola y sin cargo.
    assert.equal(s.snapshot(p.id).trip.status, "requested");
    wait(200);
    const after = s.snapshot(p.id);
    assert.equal(after.trip, null);
    assert.equal(after.history[0].status, "cancelled");
    assert.equal(after.history[0].cancellation.by, "sistema");
    assert.equal(after.history[0].cancellation.fee, 0);

    // GPS antiguo: el conductor deja de recibir ofertas.
    const again = s.command(p.id, "request", payload).tripId;
    wait(130);
    assert.equal(s.snapshot(far.id).trip, null);
    assert.ok(again);
  } finally {
    s.close();
  }
});

test("cancelaciones: gratis al inicio, con cargo tarde, ausencia y central", () => {
  const { s, admin, account, driver, wait } = world();
  try {
    const p = account("pasajero", "p@example.test"),
      d = driver("d@example.test");
    const refresh = () =>
      s.command(d.id, "location", { ...payload.pickup, accuracy: 5 });
    const take = () => {
      refresh();
      const { tripId } = s.command(p.id, "request", payload);
      s.snapshot(d.id);
      s.command(d.id, "accept", { tripId });
      return tripId;
    };
    // Antes de asignar conductor: sin cargo.
    let tripId = s.command(p.id, "request", payload).tripId;
    assert.equal(s.snapshot(p.id).trip.cancelFee, 0);
    s.command(p.id, "cancel", { tripId });
    assert.equal(s.snapshot(p.id).history[0].cancellation.fee, 0);

    // Dentro del tiempo de gracia: sin cargo. Después: banderazo.
    wait(40);
    tripId = take();
    wait(60);
    s.command(p.id, "cancel", { tripId });
    assert.equal(s.snapshot(p.id).history[0].cancellation.fee, 0);
    tripId = take();
    wait(180);
    assert.equal(s.snapshot(p.id).trip.cancelFee, 45);
    s.command(p.id, "cancel", { tripId });
    assert.equal(s.snapshot(p.id).history[0].cancellation.fee, 45);

    // Pasajero ausente: solo tras la espera de cortesía.
    tripId = take();
    s.command(d.id, "arrive", { tripId });
    assert.throws(() => s.command(d.id, "no-show", { tripId }), status(409));
    wait(301);
    s.command(d.id, "no-show", { tripId });
    const noShow = s.snapshot(p.id).history[0].cancellation;
    assert.deepEqual([noShow.by, noShow.fee], ["conductor", 45]);

    // El conductor libera: el viaje vuelve a buscarse sin cargo.
    tripId = take();
    s.command(d.id, "withdraw", { tripId });
    assert.equal(s.snapshot(p.id).trip.status, "requested");

    // La central cancela sin cargo; un pasajero no puede.
    assert.throws(
      () => s.command(p.id, "admin-cancel", { tripId }),
      status(403),
    );
    s.command(admin.id, "admin-cancel", { tripId, reason: "Prueba" });
    assert.equal(s.snapshot(p.id).history[0].cancellation.by, "central");
  } finally {
    s.close();
  }
});

test("tarifa configurable, recargo nocturno y comisión", () => {
  const { s, admin, account, driver } = world();
  try {
    const day = Date.UTC(2026, 0, 15, 18),
      night = Date.UTC(2026, 0, 15, 8), // 02:00 en México
      zone = "America/Mexico_City";
    assert.equal(quote(defaultTariff, 3000, 600, day, zone).amount, 45);
    assert.equal(quote(defaultTariff, 10000, 1200, day, zone).amount, 69);
    const withNight = defaultTariff; // 20 % de 00:00 a 05:00
    assert.equal(quote(withNight, 10000, 1200, day, zone).night, false);
    assert.equal(quote(withNight, 10000, 1200, night, zone).amount, 83);
    assert.equal(isNight(defaultTariff, 2), true);
    assert.equal(isNight(defaultTariff, 5), false);
    assert.equal(isNight(defaultTariff, 12), false);

    const p = account("pasajero", "p@example.test"),
      d = driver("d@example.test");
    assert.throws(
      () => s.command(p.id, "tariff", defaultTariff),
      status(403),
    );
    assert.throws(
      () => s.command(admin.id, "tariff", { ...defaultTariff, base: -1 }),
      status(400),
    );
    s.command(admin.id, "tariff", {
      ...defaultTariff,
      base: 60,
      minimum: 60,
      commissionPct: 10,
    });
    assert.equal(s.command(p.id, "quote", payload).quote.amount, 60);
    // Con distancia por calles resuelta por el servidor.
    const routed = s.command(p.id, "quote", payload, undefined, {
      route: { meters: 14000, seconds: 1500 },
    }).quote;
    assert.deepEqual([routed.amount, routed.source], [100, "route"]);

    const { tripId } = s.command(p.id, "request", payload);
    s.snapshot(d.id);
    s.command(d.id, "accept", { tripId });
    s.command(d.id, "arrive", { tripId });
    s.command(d.id, "start", { tripId, pin: s.snapshot(p.id).trip.pin });
    s.command(d.id, "finish", { tripId });
    const earnings = s.snapshot(d.id).earnings.today;
    assert.deepEqual(
      [earnings.fares, earnings.commission, earnings.net],
      [60, 6, 54],
    );
    assert.throws(
      () =>
        s.command(p.id, "request", {
          ...payload,
          destination: payload.pickup,
        }),
      status(400),
    );
  } finally {
    s.close();
  }
});

test("cuentas: validación, bloqueo por intentos, perfil, contraseña, restablecer y eliminar", () => {
  const { s, admin, account, clock, wait } = world();
  try {
    assert.throws(
      () => account("pasajero", "t@example.test", { accept: false }),
      status(400),
    );
    assert.throws(
      () => account("pasajero", "t@example.test", { phone: "123" }),
      status(400),
    );
    assert.throws(
      () => account("admin", "t@example.test"),
      status(400),
      "nadie se registra como central",
    );
    const p = account("pasajero", "p@example.test");
    assert.throws(() => account("pasajero", "P@example.test"), status(409));

    // Bloqueo temporal tras varios intentos fallidos.
    for (let i = 0; i < 8; i++)
      assert.throws(
        () => s.login({ email: "p@example.test", password: "x" }),
        status(401),
      );
    assert.throws(
      () => s.login({ email: "p@example.test", password }),
      status(429),
    );
    wait(16 * 60);
    const session = s.login({ email: "p@example.test", password });

    s.command(p.id, "profile", { name: "Ana López", phone: "7719998888" });
    assert.equal(s.snapshot(p.id).user.name, "Ana López");

    // Cambiar contraseña conserva esta sesión y cierra las demás.
    const other = s.login({ email: "p@example.test", password });
    assert.equal(
      s.command(p.id, "password", { current: "mal", next: "nueva-clave-456" })
        .ok,
      false,
    );
    s.command(
      p.id,
      "password",
      { current: password, next: "nueva-clave-456" },
      undefined,
      { token: session.token },
    );
    assert.equal(s.authenticate(session.token).id, p.id);
    assert.throws(() => s.authenticate(other.token), status(401));

    // Restablecer con el código de un solo uso de la central.
    assert.throws(() => s.command(p.id, "reset-code", { id: p.id }), status(403));
    const { code } = s.command(admin.id, "reset-code", { id: p.id });
    assert.match(code, /^\d{8}$/);
    assert.throws(
      () =>
        s.reset({ email: "p@example.test", code: "00000000x", password }),
      status(400),
    );
    s.reset({ email: "p@example.test", code, password: "otra-clave-7890" });
    assert.throws(
      () => s.reset({ email: "p@example.test", code, password }),
      status(400),
    );
    assert.throws(() => s.authenticate(session.token), status(401));
    const fresh = s.login({
      email: "p@example.test",
      password: "otra-clave-7890",
    });

    // La sesión se renueva con el uso y vence sin él.
    clock.at += 20 * 86400000;
    s.authenticate(fresh.token);
    clock.at += 20 * 86400000;
    assert.equal(s.authenticate(fresh.token).id, p.id);
    clock.at += 31 * 86400000;
    assert.throws(() => s.authenticate(fresh.token), status(401));

    // Suspensión por la central.
    s.command(admin.id, "block", { id: p.id, blocked: true });
    assert.throws(
      () => s.login({ email: "p@example.test", password: "otra-clave-7890" }),
      status(403),
    );
    s.command(admin.id, "block", { id: p.id, blocked: false });

    // Eliminar cuenta: no con viaje abierto; después, sin datos personales.
    const { tripId } = s.command(p.id, "request", payload);
    assert.throws(
      () => s.command(p.id, "delete-account", { password: "otra-clave-7890" }),
      status(409),
    );
    s.command(p.id, "cancel", { tripId });
    assert.equal(
      s.command(p.id, "delete-account", { password: "otra-clave-7890" })
        .deleted,
      true,
    );
    assert.throws(
      () => s.login({ email: "p@example.test", password: "otra-clave-7890" }),
      status(401),
    );
    assert.equal(s.snapshot(admin.id).passengers.length, 0);
    assert.doesNotMatch(s.exportTrips(), /Ana López/);
  } finally {
    s.close();
  }
});

test("persistencia, sesión revocable, idempotencia y migración de datos anteriores", () => {
  const dir = mkdtempSync(join(tmpdir(), "cerca-"));
  const file = join(dir, "test.sqlite");
  // Base creada por la versión 0.7.
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,name TEXT NOT NULL,role TEXT NOT NULL,salt TEXT NOT NULL,password TEXT NOT NULL,plate TEXT,vehicle TEXT,approved INTEGER DEFAULT 0,online INTEGER DEFAULT 0,location TEXT);
 CREATE TABLE trips(id TEXT PRIMARY KEY,passenger TEXT REFERENCES users(id),driver TEXT REFERENCES users(id),status TEXT,payload TEXT,created INTEGER);
 INSERT INTO users VALUES('u1','viejo@example.test','Pasajero anterior','pasajero','00','00',NULL,NULL,1,0,NULL);
 INSERT INTO trips VALUES('t1','u1',NULL,'cancelled','{"origin":"A","destinationName":"B","pickup":{"lat":20.1,"lng":-98.7},"destination":{"lat":20.2,"lng":-98.7},"passenger":{"name":"Pasajero anterior","count":1},"estimate":45,"cancellation":45,"created":1}',1);`);
  old.close();
  let s = service(file);
  try {
    const legacy = s.snapshot("u1").history[0];
    assert.deepEqual(
      [legacy.cancellation.fee, legacy.cancellation.by],
      [45, "pasajero"],
    );
    const p = s.register({
        role: "pasajero",
        email: "p@example.test",
        name: "Persona prueba",
        phone: "7711234567",
        password,
        accept: true,
      }),
      session = s.login({ email: "p@example.test", password });
    const first = s.command(p.id, "request", payload, "persistent-req");
    assert.deepEqual(
      s.command(p.id, "request", payload, "persistent-req"),
      first,
    );
    assert.throws(
      () =>
        s.command(
          p.id,
          "request",
          { ...payload, origin: "Otro" },
          "persistent-req",
        ),
      status(409),
    );
    assert.throws(() => s.command(p.id, "request", payload), status(409));
    assert.throws(() => s.command(p.id, "request", null), status(409));
    s.close();
    s = service(file);
    assert.equal(s.authenticate(session.token).id, p.id);
    assert.equal(s.snapshot(p.id).trip.id, first.tripId);
    s.cleanup();
    s.logout(session.token);
    assert.throws(() => s.authenticate(session.token), status(401));
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cercos: cobertura, reglas y geometría", () => {
  const { s, admin: a, account } = world();
  try {
    const p = account("pasajero", "p@example.test");
    assert.throws(() => s.command(p.id, "zone-save", {}), status(403));
    s.command(a.id, "zone-save", {
      name: "Centro",
      shape: "circle",
      purpose: "coverage",
      center: payload.pickup,
      radius: 1000,
    });
    s.command(a.id, "policy", {
      enforcePickup: true,
      graceSeconds: 20,
      maxAccuracy: 50,
      margin: 15,
    });
    assert.throws(
      () =>
        s.command(p.id, "request", {
          ...payload,
          pickup: { lat: 21, lng: -99 },
        }),
      status(400),
    );
    assert.throws(
      () =>
        s.command(p.id, "quote", { ...payload, pickup: { lat: 21, lng: -99 } }),
      status(400),
    );
    assert.ok(s.command(p.id, "request", payload).tripId);
    assert.equal(inside(payload.pickup, s.snapshot(p.id).zones[0]), true);
    assert.ok(distance(payload.pickup, payload.destination) > 1000);
    const square = {
      shape: "polygon",
      vertices: [
        { lat: -1, lng: -1 },
        { lat: 1, lng: -1 },
        { lat: 1, lng: 1 },
        { lat: -1, lng: 1 },
      ],
    };
    assert.ok(inside({ lat: 0, lng: 0 }, square));
    assert.ok(!inside({ lat: 2, lng: 0 }, square));
    const edge = edgeDistance({ lat: 0, lng: 0.999 }, square);
    assert.ok(edge > 90 && edge < 130, "≈111 m al borde: " + edge);
  } finally {
    s.close();
  }
});

test("direcciones y rutas: servicio externo simulado, caché y tolerancia a fallos", async () => {
  let hits = 0;
  const upstream = http.createServer((req, res) => {
    hits++;
    res.setHeader("Content-Type", "application/json");
    if (req.url.startsWith("/search"))
      return res.end(
        JSON.stringify([
          {
            lat: "20.1267",
            lon: "-98.7325",
            name: "Reloj Monumental",
            display_name: "Reloj Monumental, Centro, Pachuca",
            address: { road: "Plaza Independencia", suburb: "Centro" },
          },
        ]),
      );
    if (req.url.startsWith("/reverse"))
      return res.end(
        JSON.stringify({
          display_name: "Av. Juárez 10, Centro",
          address: { road: "Av. Juárez", house_number: "10", suburb: "Centro" },
        }),
      );
    if (req.url.startsWith("/route"))
      return res.end(
        JSON.stringify({ routes: [{ distance: 14000, duration: 1500 }] }),
      );
    res.statusCode = 500;
    res.end("{}");
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${upstream.address().port}`;
  try {
    const geo = places({ geocoderUrl: base, routingUrl: base });
    const found = await geo.search("reloj");
    assert.equal(found[0].name, "Reloj Monumental");
    assert.equal(found[0].lat, 20.1267);
    await geo.search("Reloj");
    assert.equal(hits, 1, "segunda búsqueda desde caché");
    assert.equal((await geo.reverse(payload.pickup)).name, "Av. Juárez 10");
    assert.equal(
      (await geo.route(payload.pickup, payload.destination)).meters,
      14000,
    );
    const down = places({
      geocoderUrl: "http://127.0.0.1:1",
      routingUrl: "http://127.0.0.1:1",
    });
    assert.deepEqual(await down.search("reloj"), []);
    assert.equal(await down.route(payload.pickup, payload.destination), null);
    const off = places();
    assert.deepEqual(await off.search("reloj"), []);

    // El servidor usa la ruta por calles para cotizar.
    const app = createApp({
        env: { GEOCODER_URL: base, ROUTING_URL: base },
      }),
      a = await app.listen();
    try {
      const url = `http://127.0.0.1:${a.port}`,
        post = (path, data, token) =>
          fetch(url + path, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(token ? { Authorization: "Bearer " + token } : {}),
            },
            body: JSON.stringify(data),
          }).then((r) => r.json());
      await post("/api/register", {
        role: "pasajero",
        name: "Prueba",
        email: "r@example.test",
        phone: "7711234567",
        password,
        accept: true,
      });
      const { token } = await post("/api/login", {
        email: "r@example.test",
        password,
      });
      const quoted = await post(
        "/api/command",
        { action: "quote", data: payload },
        token,
      );
      assert.deepEqual(
        [quoted.quote.amount, quoted.quote.source],
        [85, "route"],
      );
      const list = await fetch(url + "/api/places?q=reloj", {
        headers: { Authorization: "Bearer " + token },
      }).then((r) => r.json());
      assert.equal(list.results[0].name, "Reloj Monumental");
      assert.equal((await fetch(url + "/api/places?q=reloj")).status, 401);
    } finally {
      await app.close();
    }
  } finally {
    await new Promise((r) => upstream.close(r));
  }
});

test("HTTP: páginas, cabeceras, registro, sesión, permisos y reporte", async () => {
  const app = createApp({
      env: { GEOCODER_URL: "", PUBLIC_ORIGIN: "https://cerca.example" },
    }),
    a = await app.listen();
  const base = `http://127.0.0.1:${a.port}`;
  try {
    const home = await fetch(base);
    assert.equal(home.status, 200);
    assert.match(home.headers.get("content-security-policy"), /default-src/);
    assert.match(home.headers.get("strict-transport-security"), /max-age/);
    assert.equal(home.headers.get("x-frame-options"), "DENY");
    const cached = await fetch(base, {
      headers: { "If-None-Match": home.headers.get("etag") },
    });
    assert.equal(cached.status, 304);
    for (const path of [
      "/pasajero",
      "/conductor",
      "/central",
      "/terminos",
      "/privacidad",
      "/app.js",
      "/sw.js",
      "/manifest.webmanifest",
      "/vendor/leaflet/leaflet.js",
    ])
      assert.equal((await fetch(base + path)).status, 200, path);
    for (const path of ["/../server.mjs", "/%2e%2e/package.json", "/nada"])
      assert.equal((await fetch(base + path)).status, 404, path);
    assert.doesNotMatch(await (await fetch(base + "/terminos")).text(), /\{\{/);
    assert.deepEqual(await (await fetch(base + "/health")).json(), {
      ok: true,
      version: "1.0.0",
    });
    const config = await (await fetch(base + "/config")).json();
    assert.equal(config.city, "Pachuca");
    assert.equal(config.search, false);

    assert.equal((await fetch(base + "/api/state")).status, 401);
    const post = (path, data, token) =>
      fetch(base + path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
        body: typeof data === "string" ? data : JSON.stringify(data),
      });
    assert.equal((await post("/api/register", "{mal")).status, 400);
    assert.equal(
      (
        await post("/api/register", {
          role: "pasajero",
          name: "Prueba",
          email: "http@example.test",
          phone: "7711234567",
          password,
          accept: true,
        })
      ).status,
      201,
    );
    const login = await (
      await post("/api/login", { email: "http@example.test", password })
    ).json();
    const auth = { Authorization: "Bearer " + login.token };
    assert.equal(
      (await fetch(base + "/api/state", { headers: auth })).status,
      200,
    );
    assert.equal(
      (await post("/api/command", { action: "approve", data: {} }, login.token))
        .status,
      403,
    );
    // Datos mal formados no tumban el servidor.
    assert.equal(
      (await post("/api/command", { action: "request", data: null }, login.token))
        .status,
      400,
    );
    assert.equal(
      (
        await post(
          "/api/command",
          { action: "password", data: { current: "x", next: password } },
          login.token,
        )
      ).status,
      400,
    );
    assert.equal(
      (await fetch(base + "/api/admin/trips.csv", { headers: auth })).status,
      403,
    );
    app.store.register(
      { role: "admin", email: "c@example.test", name: "Central", password },
      true,
    );
    const admin = await (
      await post("/api/login", { email: "c@example.test", password })
    ).json();
    const csv = await fetch(base + "/api/admin/trips.csv", {
      headers: { Authorization: "Bearer " + admin.token },
    });
    assert.equal(csv.status, 200);
    assert.match(csv.headers.get("content-type"), /text\/csv/);
    assert.equal(
      (
        await fetch(base + "/api/state", {
          headers: { Origin: "https://evil.example" },
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(base + "/api/state", {
          headers: { ...auth, Origin: "https://cerca.example" },
        })
      ).status,
      200,
    );
  } finally {
    await app.close();
  }
});

test("HTTP: límite de intentos de acceso por IP", async () => {
  const app = createApp({ env: { GEOCODER_URL: "" } }),
    a = await app.listen();
  try {
    let last;
    for (let i = 0; i < 32; i++)
      last = await fetch(`http://127.0.0.1:${a.port}/api/login`, {
        method: "POST",
        body: JSON.stringify({ email: "nadie@example.test", password: "x" }),
      });
    assert.equal(last.status, 429);
  } finally {
    await app.close();
  }
});

/** Lleva un viaje hasta «finalizado» y devuelve su identificador. */
function ride(s, p, d, extra = {}, ctx = {}) {
  s.command(d.id, "location", { ...payload.pickup, accuracy: 5 });
  const { tripId } = s.command(
    p.id,
    "request",
    { ...payload, ...extra },
    undefined,
    ctx,
  );
  s.snapshot(d.id);
  s.command(d.id, "accept", { tripId });
  s.command(d.id, "arrive", { tripId });
  s.command(d.id, "start", { tripId, pin: s.snapshot(p.id).trip.pin });
  s.command(d.id, "finish", { tripId });
  return tripId;
}

test("pago con tarjeta, cambio a efectivo, saldos y liquidación", () => {
  const { s, admin, account, driver } = world();
  try {
    const p = account("pasajero", "p@example.test"),
      d = driver("d@example.test"),
      card = { card: true };
    s.command(admin.id, "tariff", {
      ...defaultTariff,
      commissionPct: 10,
      cardFeePct: 4,
    });
    assert.throws(
      () => s.command(p.id, "request", { ...payload, payment: "card" }),
      status(400),
      "sin pasarela configurada no se ofrece tarjeta",
    );
    const tripId = ride(s, p, d, { payment: "card" }, card);
    const pending = s.snapshot(p.id).trip;
    assert.deepEqual(
      [pending.status, pending.payment, pending.paid],
      ["completed", "card", false],
    );
    // Con un pago pendiente no se puede pedir otro viaje.
    s.command(p.id, "skip-rating", { tripId });
    assert.equal(s.snapshot(p.id).trip.id, tripId);
    assert.throws(() => s.command(p.id, "request", payload), status(409));
    assert.throws(() => s.command(d.id, "close", { tripId }), status(400));
    assert.equal(s.payable(p.id, tripId).amount, 45);
    assert.throws(() => s.payable(d.id, tripId), status(404));

    // Solo cuenta un pago aprobado por el importe completo; es idempotente.
    const paid = { id: "777", provider: "mercadopago" };
    assert.equal(s.confirmPayment(tripId, { ...paid, amount: 40 }), false);
    assert.equal(s.confirmPayment("no-existe", { ...paid, amount: 45 }), false);
    assert.equal(s.confirmPayment(tripId, { ...paid, amount: 45 }), true);
    assert.equal(s.confirmPayment(tripId, { ...paid, amount: 45 }), true);
    assert.throws(() => s.payable(p.id, tripId), status(409));
    assert.throws(
      () => s.command(d.id, "cash", { tripId, amount: 45 }),
      status(400),
      "un viaje pagado con tarjeta no se cobra en efectivo",
    );
    assert.equal(s.snapshot(d.id).trip.paid, true);
    s.command(d.id, "close", { tripId });
    assert.equal(s.snapshot(d.id).trip, null);
    assert.equal(s.snapshot(p.id).trip, null);

    // La plataforma cobró $45 y debe al conductor el neto (10 % + 4 %).
    assert.equal(s.snapshot(d.id).earnings.balance, 38.7);
    assert.equal(s.balances()[0].balance, 38.7);
    assert.throws(
      () => s.command(d.id, "settle", { id: d.id, amount: 38.7 }),
      status(403),
    );
    s.command(admin.id, "settle", { id: d.id, amount: 38.7, note: "SPEI" });
    assert.equal(s.snapshot(d.id).earnings.balance, 0);
    assert.deepEqual(s.balances(), []);

    // Si el pasajero termina pagando en efectivo, el conductor debe comisión.
    const second = ride(s, p, d, { payment: "card" }, card);
    s.command(d.id, "cash", { tripId: second, amount: 50 });
    assert.equal(s.snapshot(d.id).earnings.balance, -4.5);
    s.command(p.id, "skip-rating", { tripId: second });
    assert.equal(s.snapshot(p.id).trip, null);
    assert.equal(s.snapshot(admin.id).stats.unpaid, 0);
    assert.match(s.exportTrips(), /card,si/);
  } finally {
    s.close();
  }
});

test("unidad accesible, búsqueda de cuentas y estado ligero", () => {
  const { s, admin, account, driver } = world();
  try {
    const p = account("pasajero", "p@example.test"),
      basic = driver("basico@example.test"),
      d = account("conductor", "pref@example.test", {
        category: "preferente",
        plate: "PRF-900",
        name: "Rosa Accesible",
      });
    const waiting = account("conductor", "espera@example.test");
    s.command(admin.id, "approve", { id: d.id, approved: true });
    s.command(d.id, "online");
    s.command(d.id, "location", { ...payload.pickup, accuracy: 5 });
    const { tripId } = s.command(p.id, "request", {
      ...payload,
      accessible: true,
    });
    assert.equal(s.snapshot(basic.id).trip, null);
    assert.equal(s.snapshot(d.id).trip.id, tripId);
    assert.equal(s.snapshot(d.id).trip.accessible, true);
    assert.equal(s.snapshot(d.id).user.category, "preferente");

    assert.equal(s.users({ role: "conductor" }).total, 3);
    assert.equal(s.users({ query: "prf-9" }).items[0].name, "Rosa Accesible");
    assert.equal(s.users({ filter: "pending" }).items[0].id, waiting.id);
    assert.equal(s.users({ role: "pasajero", query: "%" }).total, 1);

    const lite = s.snapshot(admin.id, { lite: true });
    assert.equal(lite.drivers, undefined);
    assert.equal(lite.online.length, 2);
    assert.deepEqual([lite.stats.drivers, lite.stats.pending], [3, 1]);
    s.command(p.id, "cancel", { tripId });
    const mine = s.snapshot(p.id, { lite: true });
    assert.equal(mine.history, undefined);
    assert.equal(mine.last.id, tripId);
    assert.equal(s.history(p.id)[0].id, tripId);
  } finally {
    s.close();
  }
});

test("HTTP: cobro con tarjeta contra una pasarela simulada", async () => {
  let tripId,
    created = 0;
  const gateway = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.headers.authorization !== "Bearer TEST-token") {
      res.statusCode = 401;
      return res.end("{}");
    }
    if (req.url === "/checkout/preferences") {
      created++;
      return res.end(
        JSON.stringify({ id: "pref-1", init_point: "https://pago.example/1" }),
      );
    }
    const payment = (status, amount) => ({
      id: 777,
      status,
      currency_id: "MXN",
      external_reference: tripId,
      transaction_amount: amount,
    });
    if (req.url === "/v1/payments/111")
      return res.end(JSON.stringify(payment("rejected", 45)));
    if (req.url === "/v1/payments/777")
      return res.end(JSON.stringify(payment("approved", 45)));
    if (req.url.startsWith("/v1/payments/search"))
      return res.end(JSON.stringify({ results: [] }));
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise((r) => gateway.listen(0, "127.0.0.1", r));
  const app = createApp({
      env: {
        GEOCODER_URL: "",
        MERCADOPAGO_ACCESS_TOKEN: "TEST-token",
        MERCADOPAGO_API_URL: `http://127.0.0.1:${gateway.address().port}`,
      },
    }),
    a = await app.listen(),
    base = `http://127.0.0.1:${a.port}`,
    s = app.store;
  try {
    assert.equal((await (await fetch(base + "/config")).json()).card, "live");
    const user = (role, email) =>
      s.register({
        role,
        email,
        name: "Persona prueba",
        phone: "7711234567",
        password,
        accept: true,
        plate: "HID-123",
        vehicle: "Sedán blanco",
      });
    const admin = s.register(
        { role: "admin", email: "a@example.test", name: "Central", password },
        true,
      ),
      p = user("pasajero", "p@example.test"),
      d = user("conductor", "d@example.test");
    s.command(admin.id, "approve", { id: d.id, approved: true });
    s.command(d.id, "online");
    tripId = ride(s, p, d, { payment: "card" }, { card: true });
    const token = s.login({ email: "p@example.test", password }).token,
      post = (path, data, auth = true) =>
        fetch(base + path, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(auth ? { Authorization: "Bearer " + token } : {}),
          },
          body: JSON.stringify(data),
        });
    assert.equal((await post("/api/pay", { tripId }, false)).status, 401);
    const first = await (await post("/api/pay", { tripId })).json();
    assert.equal(first.url, "https://pago.example/1");
    await post("/api/pay", { tripId });
    assert.equal(created, 1, "la página de pago se reutiliza");
    assert.equal((await post("/api/pay/demo", { tripId })).status, 404);

    // Avisos falsos o de pagos rechazados no marcan el viaje como pagado.
    await post("/api/payments/webhook", { type: "payment", data: { id: "abc" } }, false);
    await post("/api/payments/webhook?type=payment&data.id=111", {}, false);
    let check = await (await post("/api/pay/check", { tripId })).json();
    assert.equal(check.state.trip.paid, false);
    const hook = await post(
      "/api/payments/webhook",
      { type: "payment", data: { id: "777" } },
      false,
    );
    assert.equal(hook.status, 200);
    const state = await (
      await fetch(base + "/api/state", {
        headers: { Authorization: "Bearer " + token },
      })
    ).json();
    assert.equal(state.trip.paid, true);
    assert.equal(state.history, undefined);
    assert.equal((await post("/api/pay", { tripId })).status, 409);
    const history = await (
      await fetch(base + "/api/history", {
        headers: { Authorization: "Bearer " + token },
      })
    ).json();
    assert.equal(history.history[0].id, tripId);
    assert.equal(
      (
        await fetch(base + "/api/admin/users", {
          headers: { Authorization: "Bearer " + token },
        })
      ).status,
      403,
    );

    // El modo demostración no se activa en producción.
    const prod = createApp({
      env: { GEOCODER_URL: "", PAYMENTS_DEMO: "1", NODE_ENV: "production" },
    });
    const pa = await prod.listen();
    try {
      const config = await (
        await fetch(`http://127.0.0.1:${pa.port}/config`)
      ).json();
      assert.equal(config.card, "");
    } finally {
      await prod.close();
    }
  } finally {
    await app.close();
    await new Promise((r) => gateway.close(r));
  }
});
