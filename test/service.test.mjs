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
  let plates = 100;
  const account = (role, email, extra = {}) =>
    s.register({
      role,
      email,
      name: "Persona prueba",
      phone: "771 123 4567",
      password,
      accept: true,
      plate: role === "conductor" ? `HID-${plates++}` : undefined,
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
    assert.match(seenByPassenger.driver.plate, /^HID-\d{3}$/);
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
    // Comisión fija por viaje y reparto con el gremio.
    s.command(d.id, "cash", { tripId, amount: 60 });
    s.command(admin.id, "tariff", {
      ...defaultTariff,
      commissionPct: 0,
      commissionFixed: 3,
      gremioSharePct: 40,
    });
    const second = ride(s, p, d);
    s.command(d.id, "cash", { tripId: second, amount: 50 });
    const split = s.snapshot(admin.id, { lite: true }).stats.today;
    assert.deepEqual([split.commission, split.gremio, split.platform], [9, 3.6, 5.4]);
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
      version: "1.1.0",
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
      cardFeeFixed: 0,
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
        REQUIRE_DOCUMENTS: "0",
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

const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(2000, 7),
]);

test("registro: verificación por WhatsApp, documentos, selfie de jornada y operadores", () => {
  const clock = { at: Date.UTC(2026, 0, 15, 18) };
  const s = service(":memory:", {
    now: () => clock.at,
    requirePhone: true,
    requireDocuments: true,
  });
  try {
    const base = {
      name: "Persona prueba",
      phone: "7711234567",
      password,
      accept: true,
      plate: "HID-123",
      vehicle: "Sedán blanco",
    };
    const admin = s.register(
        { role: "admin", email: "a@example.test", name: "Central", password },
        true,
      ),
      p = s.register({ ...base, role: "pasajero", email: "p@example.test" }),
      d = s.register({ ...base, role: "conductor", email: "d@example.test" });
    assert.equal(s.snapshot(p.id).user.phoneVerified, false);
    assert.equal(s.snapshot(admin.id).user.phoneVerified, true);
    assert.throws(() => s.command(p.id, "request", payload), status(403));

    // Código por WhatsApp: espera entre envíos, intentos limitados.
    const { code, phone } = s.otpIssue(p.id);
    assert.equal(phone, "7711234567");
    assert.match(code, /^\d{6}$/);
    assert.throws(() => s.otpIssue(p.id), status(429));
    assert.throws(() => s.otpCheck(p.id, "000000x"), status(400));
    s.otpCheck(p.id, code);
    assert.equal(s.snapshot(p.id).user.phoneVerified, true);
    assert.throws(() => s.otpIssue(p.id), status(409));
    // Cambiar el número obliga a verificar de nuevo.
    s.command(p.id, "profile", { name: "Ana", phone: "7710000001" });
    assert.equal(s.snapshot(p.id).user.phoneVerified, false);
    clock.at += 61000;
    s.otpCheck(p.id, s.otpIssue(p.id).code);

    // El mismo número no verifica dos cuentas del mismo tipo.
    const twin = s.register({ ...base, role: "pasajero", email: "t@example.test", phone: "7710000001" });
    assert.throws(() => s.otpCheck(twin.id, s.otpIssue(twin.id).code), status(409));

    // Documentos del conductor.
    const v0 = s.snapshot(d.id).verification;
    assert.equal(v0.missing.length, 5);
    assert.equal(v0.vehicle.mine, true);
    assert.equal(v0.vehicle.missing.length, 4);
    assert.throws(() => s.command(admin.id, "approve", { id: d.id, approved: true }), status(409));
    assert.throws(() => s.upload(d.id, "ine_front", "image/png", JPEG), status(415));
    assert.throws(() => s.upload(d.id, "otro", "image/jpeg", JPEG), status(400));
    assert.throws(() => s.upload(p.id, "license", "image/jpeg", JPEG), status(403));
    assert.throws(
      () => s.upload(d.id, "selfie", "application/pdf", Buffer.concat([Buffer.from("%PDF"), Buffer.alloc(2000)])),
      status(415),
    );
    const ids = {};
    for (const kind of ["selfie", "ine_front", "ine_back", "license", "tarjeton", "circulation", "concession", "insurance", "vehicle"])
      ids[kind] = s.upload(d.id, kind, "image/jpeg", JPEG).id;
    assert.equal(s.readDocument(d.id, ids.license).data.length, JPEG.length);
    assert.equal(s.readDocument(admin.id, ids.license).mime, "image/jpeg");
    assert.throws(() => s.readDocument(p.id, ids.license), status(404));

    // Rechazo con motivo, corrección y aprobación.
    assert.throws(() => s.command(admin.id, "doc-review", { id: ids.license, status: "rejected" }), status(400));
    s.command(admin.id, "doc-review", { id: ids.license, status: "rejected", note: "Ilegible" });
    assert.deepEqual(s.snapshot(d.id).verification.rejected, ["license"]);
    assert.throws(() => s.command(admin.id, "approve", { id: d.id, approved: true }), status(409));
    s.upload(d.id, "license", "image/jpeg", JPEG);
    s.command(admin.id, "approve", { id: d.id, approved: true });
    const review = s.reviewDocuments(admin.id, d.id);
    assert.ok(review.documents.every((x) => x.status === "approved"));
    assert.equal(review.vehicle.approved, true, "aprobar al dueño-chofer aprueba su unidad");
    assert.ok(review.vehicle.documents.every((x) => x.status === "approved"));
    assert.throws(() => s.reviewDocuments(p.id, d.id), status(403));
    assert.equal(s.users({}).items[0].docs.uploaded, 5);

    // Conectarse exige teléfono verificado y selfie reciente.
    assert.throws(() => s.command(d.id, "online", { online: true }), status(403));
    s.otpCheck(d.id, s.otpIssue(d.id).code);
    s.command(d.id, "online", { online: true });
    s.command(d.id, "online", { online: false });
    clock.at += 13 * 3600000;
    assert.equal(s.snapshot(d.id).verification.shiftSelfie, true);
    assert.throws(() => s.command(d.id, "online", { online: true }), status(428));
    s.upload(d.id, "shift", "image/jpeg", JPEG);
    s.command(d.id, "online", { online: true });
    assert.equal(s.reviewDocuments(admin.id, d.id).shifts.length, 1);

    // Operadores de la central: operan, pero no tocan dinero ni tarifas.
    const op = s.command(admin.id, "staff-create", {
      name: "Operadora",
      email: "op@example.test",
      password,
    }).user;
    assert.equal(op.role, "operador");
    assert.throws(
      () => s.command(op.id, "staff-create", { name: "X", email: "x@example.test", password }),
      status(403),
    );
    assert.throws(() => s.command(op.id, "tariff", defaultTariff), status(403));
    assert.throws(() => s.command(op.id, "settle", { id: d.id, amount: 1 }), status(403));
    s.command(op.id, "approve", { id: d.id, approved: false });
    assert.ok(s.snapshot(op.id, { lite: true }).stats);
    assert.equal(s.reviewDocuments(op.id, d.id).user.id, d.id);
    assert.throws(() => s.command(op.id, "block", { id: admin.id, blocked: true }), status(404));
  } finally {
    s.close();
  }
});

test("HTTP: código por WhatsApp simulado y subida de documentos", async () => {
  const sent = [];
  const meta = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    sent.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
    res.setHeader("Content-Type", "application/json");
    res.end('{"messages":[{"id":"wamid.1"}]}');
  });
  await new Promise((r) => meta.listen(0, "127.0.0.1", r));
  const app = createApp({
      env: {
        GEOCODER_URL: "",
        WHATSAPP_TOKEN: "WA-token",
        WHATSAPP_PHONE_NUMBER_ID: "12345",
        WHATSAPP_API_URL: `http://127.0.0.1:${meta.address().port}`,
      },
    }),
    a = await app.listen(),
    base = `http://127.0.0.1:${a.port}`;
  try {
    assert.equal((await (await fetch(base + "/config")).json()).verify, "live");
    const post = (path, data, token, type = "application/json") =>
      fetch(base + path, {
        method: "POST",
        headers: {
          "Content-Type": type,
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
        body: type === "application/json" ? JSON.stringify(data) : data,
      });
    await post("/api/register", {
      role: "conductor",
      name: "Daniel",
      email: "d@example.test",
      phone: "7711112222",
      password,
      accept: true,
      plate: "HID-123",
      vehicle: "Sedán",
    });
    const { token } = await (
      await post("/api/login", { email: "d@example.test", password })
    ).json();
    const r = await (await post("/api/verify/send", {}, token)).json();
    assert.equal(r.code, undefined, "el código nunca viaja en la respuesta");
    assert.equal(sent[0].url, "/12345/messages");
    assert.equal(sent[0].auth, "Bearer WA-token");
    assert.equal(sent[0].body.to, "527711112222");
    const code = sent[0].body.template.components[0].parameters[0].text;
    assert.equal((await post("/api/verify/check", { code: "000000" }, token)).status, 400);
    const ok = await (await post("/api/verify/check", { code }, token)).json();
    assert.equal(ok.state.user.phoneVerified, true);

    const up = await post("/api/documents?kind=license", JPEG, token, "image/jpeg");
    assert.equal(up.status, 201);
    const { id } = await up.json();
    const file = await fetch(base + "/api/documents/" + id, {
      headers: { Authorization: "Bearer " + token },
    });
    assert.equal(file.status, 200);
    assert.match(file.headers.get("content-security-policy"), /sandbox/);
    assert.equal(Buffer.from(await file.arrayBuffer()).length, JPEG.length);
    assert.equal((await fetch(base + "/api/documents/" + id)).status, 401);
    assert.equal(
      (await post("/api/documents?kind=license", Buffer.from("<html>"), token, "image/jpeg")).status,
      415,
    );
    const big = await post(
      "/api/documents?kind=license",
      Buffer.alloc(9 * 1024 * 1024),
      token,
      "image/jpeg",
    ).catch(() => ({ status: 413 }));
    assert.equal(big.status, 413);
  } finally {
    await app.close();
    await new Promise((r) => meta.close(r));
  }
});


test("propietarios: registran unidades, aceptan choferes y ven lo que produce cada unidad", () => {
  const clock = { at: Date.UTC(2026, 0, 15, 18) };
  const s = service(":memory:", { now: () => clock.at, requireDocuments: true });
  try {
    const base = { name: "Persona prueba", phone: "7711234567", password, accept: true };
    const admin = s.register({ role: "admin", email: "a@example.test", name: "Central", password }, true),
      owner = s.register({ ...base, role: "propietario", email: "dueno@example.test", name: "Don Rafael" }),
      p = s.register({ ...base, role: "pasajero", email: "p@example.test" });
    assert.equal(owner.role, "propietario");

    // El chofer no puede ligarse a una unidad que no existe.
    assert.throws(
      () => s.register({ ...base, role: "conductor", email: "c@example.test", owner: false, plate: "PAC-001" }),
      status(404),
    );
    const { vehicle } = s.command(owner.id, "vehicle-add", {
      plate: "pac-001",
      model: "Nissan Versa 2023",
      category: "plus",
      concession: "HGO-12345",
    });
    assert.equal(vehicle.plate, "PAC-001");
    assert.throws(() => s.command(owner.id, "vehicle-add", { plate: "PAC-001", model: "Otro" }), status(409));
    assert.throws(() => s.command(p.id, "vehicle-add", { plate: "PAC-002", model: "Otro" }), status(403));
    for (const kind of ["circulation", "concession", "insurance", "vehicle"])
      s.upload(owner.id, kind, "image/jpeg", JPEG, vehicle.id);

    // Chofer que no es dueño: sus documentos personales y solicitud al dueño.
    const d = s.register({ ...base, role: "conductor", email: "c@example.test", owner: false, plate: "PAC-001" });
    const v = s.snapshot(d.id).verification;
    assert.equal(v.vehicle, null);
    assert.equal(v.request.plate, "PAC-001");
    assert.equal(v.request.owner, "Don Rafael");
    assert.throws(
      () => s.upload(d.id, "circulation", "image/jpeg", JPEG),
      status(403),
      "solo el propietario sube los documentos de la unidad",
    );
    for (const kind of ["selfie", "ine_front", "ine_back", "license", "tarjeton"])
      s.upload(d.id, kind, "image/jpeg", JPEG);

    const panel = s.snapshot(owner.id).owned;
    assert.equal(panel.vehicles[0].missing.length, 0);
    assert.equal(panel.requests.length, 1);
    assert.throws(() => s.command(d.id, "link-respond", { id: panel.requests[0].id, accept: true }), status(404));
    s.command(owner.id, "link-respond", { id: panel.requests[0].id, accept: true });
    const assigned = s.snapshot(d.id);
    assert.equal(assigned.user.plate, "PAC-001");
    assert.equal(assigned.user.category, "plus");
    assert.equal(assigned.verification.vehicle.mine, false);
    assert.equal(assigned.verification.vehicle.owner.name, "Don Rafael");

    // El dueño ve los documentos de su unidad, pero no los personales del chofer.
    const circ = s.reviewDocuments(admin.id, null, vehicle.id).vehicle.documents[0];
    assert.equal(s.readDocument(owner.id, circ.id).mime, "image/jpeg");
    const ine = assigned.verification.documents[1];
    assert.throws(() => s.readDocument(owner.id, ine.id), status(404));

    // La central aprueba al chofer y con él la unidad.
    s.command(admin.id, "approve", { id: d.id, approved: true });
    assert.equal(s.snapshot(owner.id).owned.vehicles[0].approved, true);
    s.command(d.id, "online", { online: true });
    s.command(d.id, "location", { ...payload.pickup, accuracy: 5 });

    // Un viaje queda registrado en la unidad.
    const { tripId } = s.command(p.id, "request", payload);
    s.snapshot(d.id);
    s.command(d.id, "accept", { tripId });
    s.command(d.id, "arrive", { tripId });
    s.command(d.id, "start", { tripId, pin: s.snapshot(p.id).trip.pin });
    s.command(d.id, "finish", { tripId });
    s.command(d.id, "cash", { tripId, amount: 50 });
    const unit = s.snapshot(owner.id).owned.vehicles[0];
    assert.equal(unit.earnings.today.trips, 1);
    assert.equal(unit.drivers[0].name, "Persona prueba");

    // Un documento de la unidad rechazado la desactiva.
    s.command(admin.id, "doc-review", { id: circ.id, status: "rejected", note: "Vencida" });
    assert.equal(s.snapshot(d.id).user.online, false);
    assert.throws(() => s.command(d.id, "online", { online: true }), status(409));

    // No se cambia de unidad a un chofer con viaje en curso.
    s.db.exec("UPDATE vehicles SET approved=1");
    s.command(d.id, "online", { online: true });
    s.command(d.id, "location", { ...payload.pickup, accuracy: 5 });
    const busy = s.command(p.id, "request", payload).tripId;
    s.snapshot(d.id);
    s.command(d.id, "accept", { tripId: busy });
    assert.throws(() => s.command(owner.id, "unassign", { driver: d.id }), status(409));
    s.command(d.id, "withdraw", { tripId: busy });
    s.command(p.id, "cancel", { tripId: busy });

    // El dueño retira al chofer.
    s.command(owner.id, "unassign", { driver: d.id });
    assert.equal(s.snapshot(d.id).verification.vehicle, null);
    assert.throws(() => s.command(d.id, "online", { online: true }), status(409));
    assert.equal(s.users({ role: "propietario" }).items[0].vehicles[0].plate, "PAC-001");
    assert.equal(s.snapshot(admin.id, { lite: true }).stats.owners, 1);

    // Placas duplicadas y registros que fallan no dejan cuentas a medias.
    assert.throws(
      () => s.register({ ...base, role: "conductor", email: "dup@example.test", plate: "PAC-001", vehicle: "Otro" }),
      status(409),
    );
    assert.throws(() => s.login({ email: "dup@example.test", password }), status(401));

    // Si el propietario elimina su cuenta, sus unidades dejan de operar.
    s.command(owner.id, "link-respond", { id: (s.command(d.id, "link-request", { plate: "PAC-001" }), s.snapshot(owner.id).owned.requests[0].id), accept: true });
    assert.equal(s.snapshot(d.id).user.plate, "PAC-001");
    s.command(owner.id, "delete-account", { password });
    assert.equal(s.snapshot(d.id).verification.vehicle, null);
    assert.equal(s.snapshot(d.id).user.online, false);
  } finally {
    s.close();
  }
});

test("migración: los conductores anteriores conservan su unidad", () => {
  const dir = mkdtempSync(join(tmpdir(), "cerca-"));
  const file = join(dir, "v3.sqlite");
  let s = service(file);
  const d = s.register({
    role: "conductor",
    email: "d@example.test",
    name: "Daniel",
    phone: "7711234567",
    password,
    accept: true,
    plate: "HID-900",
    vehicle: "Tsuru",
  });
  // Simula una base de la versión 3: sin unidades.
  s.db.exec("DELETE FROM vehicles; UPDATE users SET vehicle_id=NULL; PRAGMA user_version=3");
  s.close();
  s = service(file);
  try {
    const v = s.snapshot(d.id).verification.vehicle;
    assert.equal(v.plate, "HID-900");
    assert.equal(v.mine, true);
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});


test("tabulador oficial: importación, ubicación de puntos, tarifa y recargo nocturno", () => {
  const { s, admin, account, clock } = world();
  try {
    const p = account("pasajero", "p@example.test");
    const csv = [
      "ORIGEN,CENTRO (RELOJ MONUMENTAL),CENTRAL DE AUTOBUSES",
      "20 de Noviembre,$49.00,$53.00",
      "Acayuca,117,101",
      "Central de Autobuses,45,",
      "Mal,abc,",
    ].join("\n");
    assert.throws(() => s.command(p.id, "fares-import", { text: csv }), status(403));
    const r = s.command(admin.id, "fares-import", { text: csv });
    assert.equal(r.cells, 5);
    assert.equal(r.errors.length, 1);
    assert.throws(() => s.command(admin.id, "fares-import", { text: "solo una fila" }), status(400));

    // Sin ubicación, el tabulador no aplica: se usa la fórmula.
    assert.equal(s.command(p.id, "quote", payload).quote.source, "estimate");
    const located = s.command(admin.id, "fares-locate", {
      text: [
        "20 DE NOVIEMBRE,20.12,-98.74,500",
        "Centro (Reloj Monumental),20.13,-98.73",
        "No existe,20,-98",
      ].join("\n"),
    });
    assert.deepEqual([located.done, located.missing], [2, ["No existe"]]);
    const q1 = s.command(p.id, "quote", payload).quote;
    assert.deepEqual(
      [q1.amount, q1.source, q1.from, q1.to],
      [49, "tabulador", "20 DE NOVIEMBRE", "CENTRO (RELOJ MONUMENTAL)"],
    );
    // En sentido contrario se usa la misma celda si no hay otra.
    const back = s.command(p.id, "quote", {
      ...payload,
      pickup: payload.destination,
      destination: payload.pickup,
    }).quote;
    assert.equal(back.amount, 49);
    // 20 % de 00:00 a 05:00: $49 → $59.
    clock.at = Date.UTC(2026, 0, 15, 8);
    assert.equal(s.command(p.id, "quote", payload).quote.amount, 59);
    const { tripId } = s.command(p.id, "request", payload);
    assert.equal(s.snapshot(p.id).trip.estimate, 59);
    s.command(p.id, "cancel", { tripId });

    assert.equal(s.farePlaces().length, 5);
    s.command(admin.id, "fares-clear", {});
    assert.equal(s.command(p.id, "quote", payload).quote.source, "estimate");
  } finally {
    s.close();
  }
});

test("despacho escalonado: primero los 3 más cercanos, luego se amplía; tiempo estimado", () => {
  const { s, account, driver, wait } = world();
  try {
    const p = account("pasajero", "p@example.test");
    // Cinco choferes a 0.5, 1, 1.5, 2 y 2.5 km de la recogida.
    const ds = [1, 2, 3, 4, 5].map((i) =>
      driver(`d${i}@example.test`, { lat: payload.pickup.lat + 0.0045 * i, lng: payload.pickup.lng }),
    );
    const { tripId } = s.command(p.id, "request", payload);
    const offered = () => ds.map((d) => s.snapshot(d.id).trip?.id === tripId);
    assert.deepEqual(offered(), [true, true, true, false, false]);
    // Si el más cercano rechaza, entra el siguiente.
    s.command(ds[0].id, "reject", { tripId });
    wait(1.1);
    assert.deepEqual(offered(), [false, true, true, true, false]);
    // A los 15 s la ola crece y llega a todos.
    wait(15);
    for (const d of ds) s.command(d.id, "location", { ...s.snapshot(d.id).location, accuracy: 5 });
    assert.deepEqual(offered(), [false, true, true, true, true]);
    // El pasajero ve en cuánto llega su chofer.
    s.command(ds[1].id, "accept", { tripId });
    const eta = s.snapshot(p.id).trip.eta;
    assert.ok(eta >= 1 && eta <= 5, "≈1 km: " + eta);
  } finally {
    s.close();
  }
});
