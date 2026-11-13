import test from "node:test";
import assert from "node:assert/strict";
import { service, inside, distance } from "../backend/service.mjs";
import { createApp } from "../server.mjs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const password = "fixture-password-123";
const account = (s, role, email) =>
  s.register({
    role,
    email,
    name: "Persona prueba",
    password,
    plate: "HID-123",
    vehicle: "Sedán blanco",
  });
const payload = {
  pickup: { lat: 20.12, lng: -98.74 },
  destination: { lat: 20.13, lng: -98.73 },
  origin: "Plaza Juárez",
  destinationName: "Central",
};
test("viaje compartido: aprobación, oferta exclusiva, PIN, mensajes, SOS, efectivo y calificación", () => {
  const s = service();
  try {
    const admin = s.register(
        { role: "admin", email: "a@example.test", name: "Central", password },
        true,
      ),
      p = account(s, "pasajero", "p@example.test"),
      d = account(s, "conductor", "d@example.test"),
      other = account(s, "conductor", "o@example.test");
    assert.throws(
      () => s.command(d.id, "online"),
      (e) => e.status === 403,
    );
    for (const u of [d, other]) {
      s.command(admin.id, "approve", { id: u.id, approved: true });
      s.command(u.id, "online");
      s.command(u.id, "location", { ...payload.pickup, accuracy: 5 });
    }
    const { tripId } = s.command(
      p.id,
      "request",
      payload,
      "request-fixture-001",
    );
    assert.equal(s.snapshot(d.id).trip.id, tripId);
    assert.equal(s.snapshot(other.id).trip.id, tripId);
    assert.equal(s.snapshot(d.id).trip.pin, undefined);
    s.command(d.id, "accept", { tripId });
    assert.throws(
      () => s.command(other.id, "accept", { tripId }),
      (e) => e.status === 409,
    );
    assert.throws(
      () => s.command(other.id, "message", { tripId, text: "no" }),
      (e) => e.status === 403,
    );
    s.command(d.id, "arrive", { tripId });
    assert.throws(
      () => s.command(d.id, "start", { tripId, pin: "bad" }),
      (e) => e.status === 400,
    );
    s.command(d.id, "start", { tripId, pin: s.snapshot(p.id).trip.pin });
    s.command(d.id, "message", { tripId, text: "A bordo" });
    assert.equal(s.snapshot(p.id).trip.messages[0].text, "A bordo");
    s.command(p.id, "sos", { tripId });
    assert.equal(s.snapshot(admin.id).events[0].kind, "SOS");
    s.command(d.id, "finish", { tripId });
    s.command(d.id, "cash", { tripId, amount: 100 });
    s.command(p.id, "rate", { tripId, stars: 5, comment: "Limpia" });
    assert.equal(s.snapshot(d.id).history[0].rating.stars, 5);
    assert.throws(
      () => s.command(p.id, "rate", { tripId, stars: 4 }),
      (e) => e.status === 400,
    );
    assert.equal(s.snapshot(p.id).trip.cash.change, 55);
  } finally {
    s.close();
  }
});
test("persistencia, sesión revocable e idempotencia", () => {
  const dir = mkdtempSync(join(tmpdir(), "cerca-"));
  let s = service(join(dir, "test.sqlite"));
  try {
    const p = account(s, "pasajero", "p@example.test"),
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
      (e) => e.status === 409,
    );
    s.close();
    s = service(join(dir, "test.sqlite"));
    assert.equal(s.authenticate(session.token).id, p.id);
    assert.equal(s.snapshot(p.id).trip.id, first.tripId);
    s.logout(session.token);
    assert.throws(
      () => s.authenticate(session.token),
      (e) => e.status === 401,
    );
  } finally {
    s.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test("cercos y cancelación por banderazo", () => {
  const s = service();
  try {
    const a = s.register(
        { role: "admin", email: "a@example.test", name: "Central", password },
        true,
      ),
      p = account(s, "pasajero", "p@example.test");
    assert.throws(
      () => s.command(p.id, "zone-save", {}),
      (e) => e.status === 403,
    );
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
      (e) => e.status === 400,
    );
    const r = s.command(p.id, "request", payload);
    s.command(p.id, "cancel", { tripId: r.tripId });
    assert.equal(s.snapshot(p.id).trip.cancellation, 45);
    assert.equal(inside(payload.pickup, s.snapshot(p.id).zones[0]), true);
    assert.ok(distance(payload.pickup, payload.destination) > 1000);
    assert.ok(
      inside(
        { lat: 0, lng: 0 },
        {
          shape: "polygon",
          vertices: [
            { lat: -1, lng: -1 },
            { lat: 1, lng: -1 },
            { lat: 1, lng: 1 },
            { lat: -1, lng: 1 },
          ],
        },
      ),
    );
  } finally {
    s.close();
  }
});
test("HTTP: interfaz, registro, sesión y acceso privado", async () => {
  const app = createApp(),
    a = await app.listen();
  const base = `http://127.0.0.1:${a.port}`;
  try {
    assert.equal((await fetch(base)).status, 200);
    assert.equal((await fetch(base + "/api/state")).status, 401);
    const post = (path, data, token) =>
      fetch(base + path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
        body: JSON.stringify(data),
      });
    assert.equal(
      (
        await post("/api/register", {
          role: "pasajero",
          name: "Prueba",
          email: "http@example.test",
          password,
        })
      ).status,
      201,
    );
    const login = await (
      await post("/api/login", { email: "http@example.test", password })
    ).json();
    assert.equal(
      (
        await fetch(base + "/api/state", {
          headers: { Authorization: "Bearer " + login.token },
        })
      ).status,
      200,
    );
    assert.equal(
      (await post("/api/command", { action: "approve", data: {} }, login.token))
        .status,
      403,
    );
    assert.equal(
      (
        await fetch(base + "/api/state", {
          headers: { Origin: "https://evil.example" },
        })
      ).status,
      403,
    );
  } finally {
    await app.close();
  }
});
