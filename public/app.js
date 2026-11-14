// Controlador: sesión, sincronización con el servidor, GPS, mapa y eventos.
import {
  $,
  esc,
  money,
  toast,
  ask,
  alertUser,
  systemNotice,
  shrink,
  captureSelfie,
} from "./ui.js";
import { createMap } from "./map.js";
import {
  authView,
  mainView,
  navigation,
  quoteBox,
  chatMessages,
  reviewView,
  unitReview,
} from "./views.js";

const OPEN = ["requested", "accepted", "arrived", "active"];
const ASSIGNED = ["accepted", "arrived", "active"];
const MAP_POINT = "Punto marcado en el mapa";
const pathRole =
  {
    "/conductor": "conductor",
    "/central": "admin",
    "/pasajero": "pasajero",
    "/propietario": "propietario",
  }[
    location.pathname
  ] || null;
const app = $("#app"),
  tabs = $("#tabs");

let config = {
  city: "",
  center: { lat: 20.12, lng: -98.74 },
  version: "",
  search: false,
};
let session = null;
try {
  session = JSON.parse(localStorage.getItem("cerca-session"));
} catch {}
const freshDraft = () => ({
  pickup: null,
  destination: null,
  origin: "",
  destinationName: "",
  count: 1,
  reference: "",
  quote: null,
  quoteError: null,
  results: null,
  payment: "cash",
  accessible: false,
});
let state = null,
  tab = "inicio",
  busy = false,
  polling = false,
  timer = null,
  lastKey = "",
  offset = 0, // reloj del servidor − reloj local
  watch = null,
  latest = null,
  lastGpsSent = 0,
  pendingPickup = false,
  wakeLock = null,
  draft = freshDraft(),
  pick = "pickup",
  draw = [],
  quoteSeq = 0,
  history = null, // viajes terminados; se cargan al abrir «Actividad»
  fares = null, // puntos del tabulador; se cargan al abrir «Ajustes»
  fleet = { view: "conductor", q: "", filter: "", data: null, balances: null };
const ui = {
  auth: {
    mode: "login",
    role: ["conductor", "propietario"].includes(pathRole) ? pathRole : "pasajero",
    owns: true,
    values: {},
  },
  stars: 5,
  zoneShape: "circle",
  verify: { sent: false, demo: "", until: 0, wait: 0 },
};
const context = () => ({
  state,
  config,
  draft,
  ui,
  latest,
  pick,
  draw,
  tab,
  pathRole,
  history,
  fleet,
  fares,
  canNotify: "Notification" in window && Notification.permission === "default",
});

/* ───────── Servidor ───────── */

async function api(path, data, { anon = false, key } = {}) {
  const control = new AbortController(),
    timeout = setTimeout(() => control.abort(), 15000);
  try {
    const r = await fetch("/api/" + path, {
      method: data ? "POST" : "GET",
      signal: control.signal,
      headers: {
        ...(data ? { "Content-Type": "application/json" } : {}),
        ...(!anon && session
          ? { Authorization: "Bearer " + session.token }
          : {}),
        ...(key ? { "Idempotency-Key": key } : {}),
      },
      body: data ? JSON.stringify(data) : undefined,
    });
    const value = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (r.status === 401 && !anon) signOut();
      throw Error(value.error || "No pudimos completar la operación");
    }
    return value;
  } catch (e) {
    if (e.name === "AbortError" || e instanceof TypeError)
      throw Error("Sin conexión. Revisa tu Internet e intenta de nuevo.");
    throw e;
  } finally {
    clearTimeout(timeout);
  }
}

async function command(action, data = {}) {
  if (busy) return;
  busy = true;
  document.body.classList.add("busy");
  try {
    const result = await api(
      "command",
      {
        action,
        data: {
          ...(state?.trip && !data.tripId ? { tripId: state.trip.id } : {}),
          ...data,
        },
      },
      { key: crypto.randomUUID() },
    );
    if (result.state) apply(result.state, true);
    return result;
  } catch (e) {
    toast(e.message);
  } finally {
    busy = false;
    document.body.classList.remove("busy");
    schedule();
  }
}

function connection(ok) {
  const node = $("#connection");
  node.className = ok ? "ok" : "off";
  node.textContent = ok ? "En línea" : "Sin conexión";
}

async function refresh() {
  if (!session || polling || busy) return;
  polling = true;
  try {
    const next = await api("state");
    if (session) {
      apply(next);
      connection(true);
    }
  } catch {
    if (session) connection(false);
  } finally {
    polling = false;
  }
}

const isActive = () =>
  !!state &&
  ((state.trip && OPEN.includes(state.trip.status)) ||
    (state.user.role === "conductor" && state.user.online));

function schedule() {
  clearTimeout(timer);
  if (!session) return;
  const active = isActive(),
    delay = !state
      ? 1500
      : state.trip && OPEN.includes(state.trip.status)
        ? 2000
        : active
          ? 3000
        : state.user.role === "admin"
          ? 4000
          : 8000;
  timer = setTimeout(
    async () => {
      // En segundo plano solo se consulta si hay algo en curso; en la APK
      // de eso se encarga el servicio de jornada.
      if (!document.hidden || (active && !window.CercaNative)) await refresh();
      schedule();
    },
    document.hidden ? Math.max(delay, 5000) : delay,
  );
}

/** Incorpora un estado nuevo del servidor y actualiza la pantalla. */
function apply(next, force = false) {
  // Los operadores usan la misma consola que la administración, con menos permisos.
  if (next.user.role === "operador") {
    next.user.role = "admin";
    next.user.operator = true;
  }
  const prev = state;
  state = next;
  offset = next.now - Date.now();
  const role = next.user.role,
    want = "/" + (role === "admin" ? "central" : role);
  if (location.pathname !== want) history.replaceState(null, "", want);
  announce(prev, next);
  if (prev?.last?.id !== next.last?.id || prev?.trip?.id !== next.trip?.id) {
    history = null;
    if (tab === "actividad") loadHistory();
  }
  const key = JSON.stringify({
    ...next,
    now: 0,
    location: null,
    trip: next.trip && {
      ...next.trip,
      driverLocation: null,
      track: null,
      seconds: 0,
      meters: 0,
    },
    online: next.online?.length,
    trips: next.trips?.map((t) => ({ ...t, driverLocation: null, seconds: 0 })),
  });
  const critical =
      !prev ||
      prev.trip?.id !== next.trip?.id ||
      prev.trip?.status !== next.trip?.status ||
      prev.trip?.paid !== next.trip?.paid ||
      prev.user.approved !== next.user.approved ||
      prev.user.phoneVerified !== next.user.phoneVerified,
    focused = document.activeElement,
    typing =
      app.contains(focused) && focused.matches("input,textarea,select");
  if (force || critical || (key !== lastKey && !typing)) {
    lastKey = key;
    render();
  } else {
    // No se interrumpe a quien escribe; el chat y el mapa sí se actualizan.
    const chat = $("#chat");
    if (
      chat &&
      next.trip &&
      prev?.trip?.messages?.length !== next.trip.messages?.length
    ) {
      chat.innerHTML = chatMessages(context(), next.trip);
      chat.scrollTop = chat.scrollHeight;
    }
    syncMap();
  }
  window.cercaMapData = {
    trip: next.trip,
    location: latest || next.location,
    zones: next.zones,
  };
  autoGps();
  wake();
  nativeSync();
}

/** Avisa a la app Android para que mantenga GPS y avisos en segundo plano. */
function nativeSync() {
  try {
    window.CercaNative?.sync(session ? session.token : "", isActive());
  } catch {}
}

async function loadHistory() {
  try {
    history = (await api("history")).history;
  } catch {
    history = [];
  }
  if (tab === "actividad") render();
}

async function loadFares() {
  try {
    fares = (await api("admin/fares")).places;
  } catch (e) {
    toast(e.message);
  }
  if (tab === "ajustes") render();
}

async function loadFleet() {
  const f = fleet;
  try {
    if (f.view === "saldos") f.balances = (await api("admin/balances")).balances;
    else
      f.data = await api(
        `admin/users?role=${f.view}&q=${encodeURIComponent(f.q)}&filter=${f.view === "conductor" ? f.filter : ""}&offset=${f.offset || 0}`,
      );
  } catch (e) {
    toast(e.message);
  }
  if (tab === "flota") render();
}

function say(title, body = "", strong = false) {
  toast(body ? `${title} · ${body}` : title);
  alertUser(strong);
  systemNotice(title, body);
}

/** Avisa de los cambios que el usuario no provocó. */
function announce(prev, next) {
  if (!prev) return;
  const a = prev.trip,
    b = next.trip,
    role = next.user.role,
    same = a && b && a.id === b.id,
    gone = (list) =>
      a && list.includes(a.status) && (!b || b.id !== a.id) && next.last?.id === a.id
        ? next.last
        : null;
  if (role === "pasajero") {
    if (same && a.status !== b.status) {
      if (b.status === "accepted")
        say("Tu conductor va en camino", `${b.driver.name} · ${b.driver.plate}`);
      if (b.status === "arrived")
        say("Tu taxi llegó", "Dale tu PIN al conductor al subir", true);
      if (b.status === "requested")
        say("Buscando otro conductor", "El anterior no pudo tomar el viaje");
    }
    const ended = gone(OPEN);
    if (ended?.status === "cancelled" && ended.cancellation?.by !== "pasajero")
      say("Viaje cancelado", ended.cancellation?.reason, true);
  }
  if (role === "conductor") {
    if (b?.status === "requested" && a?.id !== b.id)
      say("Nuevo viaje disponible", `${b.origin} · ${money(b.estimate)}`, true);
    const ended = gone(ASSIGNED);
    if (ended?.status === "cancelled" && ended.cancellation?.by !== "conductor")
      say("El viaje fue cancelado", ended.cancellation?.reason, true);
    if (!prev.user.approved && next.user.approved)
      say("Tu cuenta fue aprobada", "Ya puedes conectarte y recibir viajes");
  }
  if (same && !a.paid && b.paid)
    say(
      role === "conductor" ? "Pago con tarjeta recibido" : "Pago recibido",
      money(b.estimate),
      role === "conductor",
    );
  if (same && b.messages?.length > (a.messages?.length || 0)) {
    const last = b.messages[b.messages.length - 1];
    if (last.sender !== role) say("Nuevo mensaje", last.text);
  }
  if (role === "admin") {
    const pending = (s) =>
      s.events.filter((e) => e.kind === "SOS" && !e.resolved).length;
    if (pending(next) > pending(prev))
      say("Alerta SOS", next.events[0]?.ownerName || "", true);
  }
}

/* ───────── Pantalla ───────── */

function keepForms() {
  const kept = new Map();
  for (const f of app.querySelectorAll("form[id]"))
    if (f.id !== "auth")
      for (const el of f.elements)
        if (el.name && !el.dataset.draft)
          kept.set(f.id + "/" + el.name, {
            value: el.value,
            checked: el.checked,
          });
  const focused = document.activeElement;
  return {
    kept,
    focus:
      app.contains(focused) && focused.name
        ? {
            selector:
              (focused.form?.id
                ? "#" + focused.form.id
                : focused.form?.dataset.search
                  ? `[data-search=${focused.form.dataset.search}]`
                  : "") + ` [name=${focused.name}]`,
            start: focused.selectionStart,
          }
        : null,
    trip: state?.trip?.id,
  };
}

function restoreForms(saved, tripBefore) {
  if (saved.trip === tripBefore)
    for (const f of app.querySelectorAll("form[id]"))
      for (const el of f.elements) {
        const old = saved.kept.get(f.id + "/" + el.name);
        if (!old) continue;
        if (el.type === "checkbox") el.checked = old.checked;
        else el.value = old.value;
      }
  if (saved.focus) {
    const el = $(saved.focus.selector, app);
    if (el) {
      el.focus({ preventScroll: true });
      try {
        el.setSelectionRange(saved.focus.start, saved.focus.start);
      } catch {}
    }
  }
}

let renderedTrip;
function render() {
  document.body.dataset.role = session && state ? state.user.role : "guest";
  if (!session) {
    tabs.hidden = true;
    app.innerHTML = authView(context());
    return;
  }
  if (!state) {
    tabs.hidden = true;
    app.innerHTML =
      '<div class="loading"><div class="pulse"></div><p>Conectando…</p></div>';
    return;
  }
  if (!tabExists()) tab = "inicio";
  const saved = keepForms();
  tabs.hidden = false;
  tabs.innerHTML = navigation(context());
  app.innerHTML = mainView(context());
  restoreForms(saved, renderedTrip);
  renderedTrip = state.trip?.id;
  mountMap();
  live();
  const chat = $("#chat");
  if (chat) chat.scrollTop = chat.scrollHeight;
}
const tabExists = () =>
  ["inicio", "actividad", "seguridad", "cuenta", "flota", "ajustes", "alertas"]
    .filter((t) =>
      state.user.role === "admin"
        ? !["actividad", "seguridad"].includes(t)
        : !["flota", "ajustes", "alertas"].includes(t),
    )
    .includes(tab);

/** Contadores y etiquetas que cambian cada segundo sin redibujar. */
function live() {
  const now = Date.now() + offset;
  for (const n of document.querySelectorAll("[data-until]")) {
    const left = Math.max(
      0,
      Math.ceil((Number(n.dataset.until) - now) / 1000),
    );
    n.textContent =
      n.dataset.format === "s"
        ? left + " s"
        : left > 0
          ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`
          : (n.dataset.done ?? "0:00");
  }
  for (const n of document.querySelectorAll("[data-since]"))
    n.textContent =
      Math.max(0, Math.floor((now - Number(n.dataset.since)) / 60000)) + " min";
  const gps = $("[data-gps-label]");
  if (gps && state?.user.online)
    gps.textContent = !latest
      ? "Esperando señal de GPS…"
      : latest.accuracy > 100
        ? `Señal de GPS débil (±${Math.round(latest.accuracy)} m)`
        : "GPS activo";
}

/* ───────── Mapa ───────── */

const host = Object.assign(document.createElement("div"), { id: "map-host" });
let map = null,
  mapLoading = null,
  fitKey = "";

function mountMap() {
  const slot = $("[data-map-slot]");
  if (!slot) return;
  slot.prepend(host);
  if (map) {
    map.resize();
    syncMap();
  } else
    mapLoading ??= createMap(host, config, onMapClick)
      .then((m) => {
        map = m;
        map.resize();
        syncMap();
      })
      .catch((e) => {
        mapLoading = null;
        host.innerHTML = `<p class="map-error">${esc(e.message)}</p>`;
      });
}

function syncMap() {
  if (!map || !state || !host.isConnected) return;
  const role = state.user.role,
    t = state.trip,
    markers = [],
    zones = state.zones.filter((z) => z.enabled);
  let track = [],
    fit = [],
    key;
  if (latest) markers.push({ id: "me", ...latest, kind: "me", label: "" });
  if (role === "admin" && tab === "ajustes") {
    for (const p of fares || [])
      if (p.lat != null)
        markers.push({ id: "f" + p.id, lat: p.lat, lng: p.lng, kind: "place", label: "", title: p.name });
    draw.forEach((p, i) =>
      markers.push({
        id: "v" + i,
        ...p,
        kind: "vertex",
        label: ui.zoneShape === "circle" ? "" : i + 1,
      }),
    );
    key = "ajustes";
  } else if (role === "admin") {
    for (const d of state.online)
      markers.push({
          id: "d" + d.id,
          lat: d.lat,
          lng: d.lng,
          kind: "driver",
          label: "",
          title: `${d.name} · ${d.plate}`,
        });
    for (const trip of state.trips)
      markers.push({
        id: "p" + trip.id,
        ...trip.pickup,
        kind: "pickup",
        label: "",
        title: `${trip.origin} → ${trip.destinationName}`,
      });
    fit = markers;
    key = "admin" + (markers.length > 0);
  } else {
    const pickup = t ? t.pickup : draft.pickup,
      destination = t ? t.destination : draft.destination,
      car = role === "pasajero" ? t?.driverLocation : null;
    if (pickup) markers.push({ id: "pickup", ...pickup, kind: "pickup", label: "A" });
    if (destination)
      markers.push({ id: "destination", ...destination, kind: "destination", label: "B" });
    if (car) markers.push({ id: "driver", ...car, kind: "driver", label: "" });
    if (t?.status === "active") track = t.track || [];
    const self = car || latest;
    fit =
      t?.status === "active"
        ? [self, destination]
        : t && t.status !== "requested"
          ? [self, pickup]
          : [pickup, destination];
    if (!fit.some(Boolean)) fit = [latest];
    key = t
      ? t.id + t.status + !!self
      : `draft|${pickup?.lat},${pickup?.lng}|${destination?.lat},${destination?.lng}|${!!latest}`;
  }
  map.update({ markers, zones, track });
  if (key !== fitKey) {
    fitKey = key;
    map.fit(fit);
  }
}

function onMapClick(p) {
  if (!state) return;
  if (state.user.role === "admin") {
    if (tab !== "ajustes") return;
    if (ui.placePick) {
      const id = ui.placePick;
      ui.placePick = null;
      command("fares-locate", { id, lat: p.lat, lng: p.lng }).then((r) => {
        if (r) toast("Punto ubicado");
        loadFares();
      });
      return;
    }
    if (ui.zoneShape === "circle") draw = [p];
    else if (draw.length < 80) draw.push(p);
    syncMap();
    const hint = $("#draw-hint");
    if (hint)
      hint.textContent =
        ui.zoneShape === "circle"
          ? "Centro marcado en el mapa."
          : `${draw.length} puntos marcados. Toca el mapa para agregar vértices (mínimo 3).`;
  } else if (state.user.role === "pasajero" && !state.trip && tab === "inicio")
    setPoint(pick, p, null);
}

/* ───────── Solicitud del pasajero ───────── */

function setPoint(kind, p, name) {
  const key = kind === "pickup" ? "origin" : "destinationName",
    point = { lat: p.lat, lng: p.lng };
  draft[kind] = point;
  draft[key] = name || MAP_POINT;
  draft.results = null;
  draft.quote = draft.quoteError = null;
  if (kind === "pickup" && !draft.destination) pick = "destination";
  render();
  requote();
  if (!name && config.search)
    api(`reverse?lat=${p.lat}&lng=${p.lng}`)
      .then(({ place }) => {
        if (!place || draft[kind] !== point || draft[key] !== MAP_POINT) return;
        draft[key] = place.name;
        const input = $(`[data-search=${kind}] input`);
        if (input && document.activeElement !== input) input.value = place.name;
      })
      .catch(() => {});
}

async function requote() {
  if (!draft.pickup || !draft.destination) return;
  const seq = ++quoteSeq;
  try {
    const r = await api("command", {
      action: "quote",
      data: { pickup: draft.pickup, destination: draft.destination },
    });
    if (seq !== quoteSeq) return;
    draft.quote = r.quote;
    draft.quoteError = null;
  } catch (e) {
    if (seq !== quoteSeq) return;
    draft.quote = null;
    draft.quoteError = e.message;
  }
  const box = $("#quote"),
    button = $("#request-button");
  if (box) box.innerHTML = quoteBox(context());
  if (button) button.disabled = !draft.quote;
}

async function search(kind, q) {
  if (!config.search)
    return toast("Toca el mapa para marcar el punto");
  if (q.trim().length < 3) return toast("Escribe al menos 3 letras");
  draft.results = { field: kind, loading: true, items: [] };
  render();
  try {
    const { results } = await api("places?q=" + encodeURIComponent(q));
    draft.results = { field: kind, items: results };
  } catch (e) {
    draft.results = null;
    toast(e.message);
  }
  render();
}

/* ───────── Ubicación ───────── */

function shouldShare() {
  if (!state) return false;
  const t = state.trip;
  if (state.user.role === "conductor")
    return state.user.online || (!!t && t.status !== "completed");
  return state.user.role === "pasajero" && !!t && OPEN.includes(t.status);
}

async function sendLocation() {
  if (!latest || !shouldShare() || Date.now() - lastGpsSent < 4000) return;
  lastGpsSent = Date.now();
  try {
    await api("command", { action: "location", data: latest });
  } catch {}
}

function startGps(quiet = false) {
  if (watch !== null) return;
  if (!navigator.geolocation) {
    if (!quiet) toast("Este dispositivo no ofrece ubicación");
    return;
  }
  watch = navigator.geolocation.watchPosition(
    (p) => {
      latest = {
        lat: p.coords.latitude,
        lng: p.coords.longitude,
        accuracy: p.coords.accuracy,
      };
      if (pendingPickup) {
        pendingPickup = false;
        setPoint("pickup", latest, config.search ? null : "Mi ubicación actual");
      }
      syncMap();
      live();
      sendLocation();
    },
    (e) => {
      if (e.code === 1) {
        navigator.geolocation.clearWatch(watch);
        watch = null;
        pendingPickup = false;
      }
      if (!quiet || e.code === 1)
        toast(
          e.code === 1
            ? "Activa el permiso de ubicación para usar el GPS"
            : "No pudimos obtener tu ubicación",
        );
    },
    { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 },
  );
}

function stopGps() {
  if (watch !== null) navigator.geolocation.clearWatch(watch);
  watch = null;
  latest = null;
}

/** Enciende el GPS cuando hace falta, sin pedir permiso por sorpresa. */
async function autoGps() {
  if (watch !== null || !state) return;
  if (shouldShare()) return startGps(true);
  try {
    const status = await navigator.permissions.query({ name: "geolocation" });
    if (status.state === "granted" && state.user.role !== "admin")
      startGps(true);
  } catch {}
}

/** Mantiene la pantalla encendida mientras el conductor está en línea. */
async function wake() {
  const needed =
    state?.user.role === "conductor" && state.user.online && !document.hidden;
  try {
    if (needed && !wakeLock && "wakeLock" in navigator) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => (wakeLock = null));
    } else if (!needed && wakeLock) await wakeLock.release();
  } catch {}
}

/* ───────── Sesión ───────── */

function signOut() {
  session = null;
  history = null;
  fleet = { view: "conductor", q: "", filter: "", data: null, balances: null };
  nativeSync();
  state = null;
  lastKey = "";
  localStorage.removeItem("cerca-session");
  stopGps();
  wakeLock?.release().catch(() => {});
  draft = freshDraft();
  draw = [];
  tab = "inicio";
  ui.auth.values = {};
  ui.auth.mode = "login";
  clearTimeout(timer);
  $("#connection").textContent = "";
  render();
}

async function authenticate(form) {
  const d = Object.fromEntries(new FormData(form)),
    { mode, role } = ui.auth,
    error = $("#auth-error"),
    button = $("button.primary", form);
  error.textContent = "";
  button.disabled = true;
  try {
    if (mode === "reset") {
      await api("reset", d, { anon: true });
      ui.auth.mode = "login";
      ui.auth.values = { email: d.email };
      render();
      return toast("Contraseña actualizada. Ya puedes iniciar sesión.");
    }
    if (mode === "register")
      await api(
        "register",
        {
          ...d,
          role,
          accept: !!d.accept,
          owner: role === "conductor" ? ui.auth.owns : undefined,
        },
        { anon: true },
      );
    session = await api(
      "login",
      { email: d.email, password: d.password },
      { anon: true },
    );
    localStorage.setItem("cerca-session", JSON.stringify(session));
    ui.auth.values = {};
    state = null;
    render();
    await refresh();
    schedule();
  } catch (e) {
    if ($("#auth-error")) $("#auth-error").textContent = e.message;
  } finally {
    button.disabled = false;
  }
}

/* ───────── Registro: documentos y selfies ───────── */

async function sendFile(kind, blob, vehicle) {
  const r = await fetch(
    "/api/documents?kind=" + kind + (vehicle ? "&vehicle=" + encodeURIComponent(vehicle) : ""),
    {
    method: "POST",
    headers: {
      Authorization: "Bearer " + session.token,
      "Content-Type": blob.type || "image/jpeg",
    },
    body: blob,
    },
  );
  const value = await r.json().catch(() => ({}));
  if (!r.ok) throw Error(value.error || "No pudimos subir el archivo");
  return value;
}

/** Elige una foto (cámara o galería) o PDF y la sube. */
function pickDocument(kind, vehicle) {
  const input = Object.assign(document.createElement("input"), {
    type: "file",
    accept: "image/*,application/pdf",
  });
  input.onchange = async () => {
    const file = input.files[0];
    if (!file) return;
    document.body.classList.add("busy");
    try {
      await sendFile(kind, await shrink(file), vehicle);
      toast("Documento enviado a revisión");
      await refresh();
    } catch (e) {
      toast(e.message);
    } finally {
      document.body.classList.remove("busy");
    }
  };
  input.click();
}

async function takeSelfie(kind, title) {
  const blob = await captureSelfie(title);
  if (!blob) return false;
  try {
    await sendFile(kind, blob);
    return true;
  } catch (e) {
    toast(e.message);
    return false;
  }
}

/** Carga con la sesión las imágenes de documentos del diálogo. */
function loadImages(urls) {
  for (const img of document.querySelectorAll("#dialog [data-doc-src]"))
    fetch("/api/documents/" + img.dataset.docSrc, {
      headers: { Authorization: "Bearer " + session.token },
    })
      .then((r) => r.blob())
      .then((b) => {
        const url = URL.createObjectURL(b);
        urls.push(url);
        img.src = url;
        img.onclick = () => window.open(url, "_blank");
      })
      .catch(() => {});
}

/** Revisión de documentos de una unidad (central). */
async function reviewUnit(vehicleId) {
  let data;
  try {
    data = (await api("admin/documents?vehicle=" + vehicleId)).vehicle;
  } catch (e) {
    return toast(e.message);
  }
  const urls = [],
    open = ask({
      title: "Unidad " + data.plate,
      html: unitReview(data),
      confirm: data.approved ? "Cerrar" : "Aprobar unidad",
      cancel: data.approved ? "Retirar aprobación" : "Cerrar",
    });
  $("#dialog").classList.add("wide");
  loadImages(urls);
  const handler = (e) => docActions(e, handler, () => reviewUnit(vehicleId));
  $("#dialog").addEventListener("click", handler);
  const ok = await open;
  $("#dialog").removeEventListener("click", handler);
  $("#dialog").classList.remove("wide");
  urls.forEach((u) => URL.revokeObjectURL(u));
  if (ok && !data.approved) {
    if (await command("vehicle-approve", { id: vehicleId, approved: true }))
      toast("Unidad aprobada");
  } else if (!ok && data.approved) {
    if (
      await ask({
        title: "¿Retirar la aprobación?",
        body: `La unidad ${data.plate} dejará de recibir viajes hasta que la apruebes de nuevo.`,
        confirm: "Retirar aprobación",
        cancel: "No",
        danger: true,
      })
    )
      await command("vehicle-approve", { id: vehicleId, approved: false });
  }
  loadFleet();
}

/** Abrir PDF o rechazar un documento desde un diálogo de revisión. */
async function docActions(e, handler, reopen) {
  const reject = e.target.closest("[data-doc-reject]"),
    pdf = e.target.closest("[data-doc-open]");
  if (pdf) {
    const r = await fetch("/api/documents/" + pdf.dataset.docOpen, {
      headers: { Authorization: "Bearer " + session.token },
    });
    window.open(URL.createObjectURL(await r.blob()), "_blank");
  }
  if (reject) {
    const id = reject.dataset.docReject;
    $("#dialog").removeEventListener("click", handler);
    $("#dialog").classList.remove("wide");
    $("#dialog").close();
    const note = await ask({
      title: "Rechazar documento",
      body: "Quien lo subió verá el motivo y podrá subirlo de nuevo.",
      input: { label: "Motivo (ej. foto borrosa, documento vencido)" },
      confirm: "Rechazar",
      danger: true,
    });
    if (note) await command("doc-review", { id, status: "rejected", note });
    reopen();
  }
}

/** Muestra los documentos de un chofer para revisarlos (central). */
async function reviewDocuments(userId) {
  let data;
  try {
    data = await api("admin/documents?user=" + userId);
  } catch (e) {
    return toast(e.message);
  }
  const urls = [],
    open = ask({
      title: "Documentos del chofer",
      html: reviewView(data),
      confirm: data.user.approved ? "Cerrar" : "Aprobar chofer",
      cancel: data.user.approved ? "" : "Cerrar",
    });
  $("#dialog").classList.add("wide");
  loadImages(urls);
  const handler = (e) => docActions(e, handler, () => reviewDocuments(userId));
  $("#dialog").addEventListener("click", handler);
  const approve = await open;
  $("#dialog").removeEventListener("click", handler);
  $("#dialog").classList.remove("wide");
  urls.forEach((u) => URL.revokeObjectURL(u));
  if (approve && !data.user.approved) {
    if (await command("approve", { id: userId, approved: true }))
      toast("Chofer aprobado");
    loadFleet();
  }
}

/* ───────── Acciones ───────── */

async function shareTrip() {
  const t = state.trip;
  if (!t?.driver) return;
  const text = `Voy en un taxi Cerca de ${t.origin} a ${t.destinationName}. Conductor: ${t.driver.name}. Vehículo: ${t.driver.vehicle}, placas ${t.driver.plate}.`;
  try {
    if (navigator.share) await navigator.share({ text });
    else {
      await navigator.clipboard.writeText(text);
      toast("Datos del viaje copiados. Pégalos en un mensaje.");
    }
  } catch {}
}

const actions = {
  locate() {
    if (latest) map?.fit([latest]);
    else startGps();
  },
  "gps-pickup"() {
    if (latest)
      return setPoint("pickup", latest, config.search ? null : "Mi ubicación actual");
    pendingPickup = true;
    toast("Obteniendo tu ubicación…");
    startGps();
  },
  async online() {
    const going = !state.user.online;
    if (going && state.verification?.shiftSelfie) {
      const ok = await takeSelfie(
        "shift",
        "Selfie para iniciar tu jornada",
      );
      if (!ok) return;
    }
    if (going) {
      startGps();
      if ("Notification" in window && Notification.permission === "default")
        Notification.requestPermission().catch(() => {});
    }
    await command("online", { online: going });
  },
  share: shareTrip,
  async notify() {
    await Notification.requestPermission().catch(() => {});
    render();
  },
  async sos() {
    if (
      await ask({
        title: "Enviar alerta SOS",
        body: "Avisaremos a la central con tu ubicación y los datos del viaje. Si estás en peligro, llama también al 911.",
        confirm: "Enviar SOS",
        danger: true,
      })
    ) {
      if (!latest) startGps(true);
      const r = await command("sos", state.trip ? {} : { tripId: null });
      if (r) toast("Alerta enviada a la central");
    }
  },
  async cancel() {
    const fee = state.trip.cancelFee;
    if (
      await ask({
        title: "¿Cancelar el viaje?",
        body: fee
          ? `Tu conductor ya está en camino. Se registrará un cargo de ${money(fee)} por cancelación.`
          : "No tiene costo en este momento.",
        confirm: "Sí, cancelar",
        cancel: "Seguir con el viaje",
        danger: true,
      })
    )
      await command("cancel");
  },
  async finish() {
    if (
      await ask({
        title: "¿Finalizar el viaje?",
        body: "Confirma que llegaron al destino.",
        confirm: "Finalizar",
      })
    ) {
      ui.stars = 5;
      await command("finish");
    }
  },
  async withdraw() {
    if (
      await ask({
        title: "¿Liberar este viaje?",
        body: "Buscaremos otro conductor para el pasajero.",
        confirm: "Liberar viaje",
        danger: true,
      })
    )
      await command("withdraw");
  },
  async "no-show"() {
    const left = Number(state.trip.noShowAt) - (Date.now() + offset);
    if (left > 0)
      return toast(
        `Espera ${Math.ceil(left / 60000)} min más antes de reportar la ausencia`,
      );
    if (
      await ask({
        title: "¿El pasajero no llegó?",
        body: "El viaje se cancelará y se registrará el cargo por cancelación al pasajero.",
        confirm: "Reportar ausencia",
        danger: true,
      })
    )
      await command("no-show");
  },
  async logout() {
    try {
      await api("logout", {});
    } catch {}
    signOut();
  },
  async "delete-account"() {
    const password = await ask({
      title: "Eliminar tu cuenta",
      body: "Se borrarán tus datos personales y no podrás recuperar la cuenta. Tus viajes se conservan sin tu nombre por obligaciones contables.",
      input: {
        label: "Escribe tu contraseña para confirmar",
        type: "password",
        autocomplete: "current-password",
      },
      confirm: "Eliminar cuenta",
      danger: true,
    });
    if (!password) return;
    const r = await command("delete-account", { password });
    if (r?.deleted) {
      signOut();
      toast("Tu cuenta fue eliminada");
    }
  },
  async pay() {
    const tripId = state.trip.id;
    try {
      const r = await api("pay", { tripId });
      if (r.url) return (location.href = r.url);
      if (
        r.demo &&
        (await ask({
          title: "Pago de demostración",
          body: "Esta instalación está en modo de demostración: se simulará un pago aprobado y no se cobrará nada.",
          confirm: "Simular pago",
        }))
      )
        apply((await api("pay/demo", { tripId })).state, true);
    } catch (e) {
      toast(e.message);
    }
  },
  async "pay-check"(quiet) {
    try {
      const r = await api("pay/check", { tripId: state.trip.id });
      apply(r.state, true);
      if (quiet !== true && !r.state.trip?.paid && r.state.trip?.payment === "card")
        toast("Aún no vemos tu pago. Si ya pagaste, espera unos segundos.");
    } catch (e) {
      if (quiet !== true) toast(e.message);
    }
  },
  async "close-trip"() {
    const tripId = state.trip.id;
    await command("rate-passenger", { stars: ui.stars, tripId });
    if (await command("close", { tripId })) toast("Viaje cerrado");
    ui.stars = 5;
  },
  async "leave-unit"() {
    if (
      await ask({
        title: "¿Dejar esta unidad?",
        body: "No podrás recibir viajes hasta que te asignen otra unidad.",
        confirm: "Dejar unidad",
        danger: true,
      })
    )
      await command("unassign", {});
  },
  async "fares-geocode"() {
    let left = 1;
    try {
      while (left > 0) {
        toast("Ubicando puntos del tabulador…");
        const r = await api("admin/fares/geocode", {});
        left = r.done ? r.left : 0;
        await loadFares();
      }
      toast("Listo. Revisa en el mapa los puntos ubicados automáticamente.");
    } catch (e) {
      toast(e.message);
    }
  },
  async "fares-clear"() {
    if (
      await ask({
        title: "¿Borrar el tabulador?",
        body: "Se cobrará con la fórmula de banderazo y km hasta que importes otro.",
        confirm: "Borrar",
        danger: true,
      })
    ) {
      await command("fares-clear", {});
      loadFares();
    }
  },
  async "otp-send"() {
    try {
      const r = await api("verify/send", {});
      ui.verify = {
        sent: true,
        demo: r.code || "",
        until: Date.now() + offset + 60000,
        wait: 60,
      };
      setTimeout(() => {
        ui.verify.wait = 0;
        if (!state?.user.phoneVerified) render();
      }, 60000);
      render();
      toast("Te enviamos el código por WhatsApp");
    } catch (e) {
      toast(e.message);
    }
  },
  "draw-clear"() {
    draw = [];
    render();
  },
};

document.addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b || b.closest("dialog")) return;
  const d = b.dataset;
  if (d.tab) {
    tab = d.tab;
    render();
    window.scrollTo(0, 0);
    if (tab === "actividad" && !history) loadHistory();
    if (tab === "flota") loadFleet();
    if (tab === "ajustes") loadFares();
  } else if (d.upload) pickDocument(d.upload, d.vehicle);
  else if (d.unit) reviewUnit(d.unit);
  else if (d.placePick) {
    ui.placePick = ui.placePick === d.placePick ? null : d.placePick;
    render();
    if (ui.placePick) {
      $("[data-map-slot]")?.scrollIntoView({ behavior: "smooth", block: "center" });
      toast("Toca el mapa en el lugar del punto");
    }
  }
  else if (d.link) {
    const accept = d.accept === "1";
    if (
      accept ||
      (await ask({ title: "¿Rechazar la solicitud?", confirm: "Rechazar", danger: true }))
    )
      if (await command("link-respond", { id: d.link, accept }))
        toast(accept ? "Chofer aceptado" : "Solicitud rechazada");
  } else if (d.unassign) {
    if (
      await ask({
        title: `¿Quitar a ${d.name}?`,
        body: "Dejará de manejar esta unidad y no podrá recibir viajes con ella.",
        confirm: "Quitar chofer",
        danger: true,
      })
    )
      await command("unassign", { driver: d.unassign });
  }
  else if (d.selfie) {
    if (await takeSelfie(d.selfie)) {
      toast("Selfie enviada a revisión");
      await refresh();
    }
  } else if (d.docs) reviewDocuments(d.docs);
  else if (d.payment) {
    draft.payment = d.payment;
    render();
  } else if (d.fleet) {
    fleet = { ...fleet, view: d.fleet, q: "", filter: "", offset: 0, data: null };
    render();
    loadFleet();
  } else if (d.fleetFilter !== undefined) {
    fleet = { ...fleet, filter: d.fleetFilter, offset: 0, data: null };
    render();
    loadFleet();
  } else if (d.fleetPage) {
    fleet.offset = Number(d.fleetPage);
    loadFleet();
    window.scrollTo(0, 0);
  } else if (d.settle) {
    const amount = Number(d.amount);
    if (
      await ask({
        title: "Registrar liquidación",
        body:
          amount > 0
            ? `Confirma que ya pagaste ${money(amount)} a ${d.name}. Su saldo quedará en cero.`
            : `Confirma que ${d.name} ya pagó ${money(-amount)} de comisión. Su saldo quedará en cero.`,
        confirm: "Registrar",
      })
    ) {
      if (await command("settle", { id: d.settle, amount })) toast("Liquidación registrada");
      loadFleet();
    }
  } else if (d.pick) {
    pick = d.pick;
    render();
  } else if (d.auth) {
    ui.auth.mode = d.auth;
    render();
  } else if (d.role) {
    ui.auth.role = d.role;
    render();
  } else if (d.owns) {
    ui.auth.owns = d.owns === "1";
    render();
  } else if (d.stars) {
    ui.stars = Number(d.stars);
    for (const s of b.parentElement.children)
      s.classList.toggle("on", Number(s.dataset.stars) <= ui.stars);
  } else if (d.result) {
    const item = draft.results?.items[Number(d.result)];
    if (item) setPoint(draft.results.field, item, item.name);
  } else if (d.action) {
    if (d.action === "accept") startGps(true);
    await command(d.action);
  } else if (d.approve) {
    await command("approve", { id: d.approve, approved: d.value === "true" });
    loadFleet();
  } else if (d.block) {
    const blocked = d.value === "true";
    if (
      !blocked ||
      (await ask({
        title: "¿Suspender esta cuenta?",
        body: "La persona no podrá iniciar sesión hasta que la reactives.",
        confirm: "Suspender",
        danger: true,
      }))
    )
    {
      await command("block", { id: d.block, blocked });
      loadFleet();
    }
  } else if (d.reset) {
    const r = await command("reset-code", { id: d.reset });
    if (r?.code)
      await ask({
        title: "Código de recuperación",
        body: `Dicta este código a ${r.email}. Vale ${r.minutes} minutos y un solo uso. Verifica la identidad de quien lo solicita.`,
        html: `<div class="pin">${esc(r.code)}</div>`,
        confirm: "Listo",
        cancel: "",
      });
  } else if (d.resolve) await command("resolve", { id: d.resolve });
  else if (d.zoneDelete) {
    if (
      await ask({
        title: "¿Eliminar la zona?",
        confirm: "Eliminar",
        danger: true,
      })
    )
      await command("zone-delete", { id: d.zoneDelete });
  } else if (d.adminCancel) {
    if (
      await ask({
        title: "¿Cancelar este viaje?",
        body: "Se cancelará sin cargo y se avisará al pasajero y al conductor.",
        confirm: "Cancelar viaje",
        danger: true,
      })
    )
      await command("admin-cancel", { tripId: d.adminCancel });
  } else if (d.ui && actions[d.ui]) await actions[d.ui]();
});

document.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target,
    d = Object.fromEntries(new FormData(f));
  if (f.id === "auth") return authenticate(f);
  if (f.dataset.search) return search(f.dataset.search, d.q);
  if (f.id === "request") {
    if (!draft.pickup || !draft.destination) return;
    const r = await command("request", {
      pickup: draft.pickup,
      destination: draft.destination,
      origin: draft.origin,
      destinationName: draft.destinationName,
      count: Number(draft.count),
      reference: draft.reference,
      payment: config.card ? draft.payment : "cash",
      accessible: !!draft.accessible,
    });
    if (r) {
      draft = freshDraft();
      pick = "pickup";
      if ("Notification" in window && Notification.permission === "default")
        Notification.requestPermission().catch(() => {});
    }
  } else if (f.id === "otp") {
    try {
      const r = await api("verify/check", { code: d.code });
      apply(r.state, true);
      toast("¡Listo! Tu número quedó verificado");
    } catch (err) {
      toast(err.message);
    }
  } else if (f.id === "fares-import") {
    const r = await command("fares-import", { text: d.text });
    if (r) {
      toast(`Tabulador importado: ${r.cells} tarifas${r.errors.length ? `, ${r.errors.length} celdas con error` : ""}`);
      if (r.errors.length)
        await ask({ title: "Celdas no importadas", body: r.errors.slice(0, 10).join(" · "), confirm: "Entendido", cancel: "" });
      f.reset();
      loadFares();
    }
  } else if (f.id === "fares-locate") {
    const r = await command("fares-locate", { text: d.text });
    if (r) {
      toast(`${r.done} puntos ubicados${r.missing.length ? ` · no encontrados: ${r.missing.slice(0, 5).join(", ")}` : ""}`);
      f.reset();
      loadFares();
    }
  } else if (f.id === "link") {
    if (await command("link-request", { plate: d.plate }))
      toast("Solicitud enviada al propietario");
  } else if (f.id === "vehicle-add") {
    const r = await command("vehicle-add", d);
    if (r?.vehicle) toast(`Unidad ${r.vehicle.plate} registrada. Sube sus documentos.`);
  } else if (f.id === "staff") {
    const r = await command("staff-create", d);
    if (r?.user) {
      f.reset();
      toast(`Operador creado: ${r.user.email}`);
    }
  } else if (f.id === "fleet-search") {
    fleet = { ...fleet, q: d.q, offset: 0 };
    loadFleet();
  } else if (f.id === "pin") {
    if (await command("start", d)) f.reset();
  } else if (f.id === "message") {
    f.reset();
    await command("message", d);
  } else if (f.id === "rating") {
    f.reset();
    const r = await command("rate", { stars: ui.stars, comment: d.comment });
    if (r) toast("¡Gracias por calificar!");
    ui.stars = 5;
  } else if (f.id === "cash") {
    const amount = Number(d.amount) || state.trip.estimate,
      tripId = state.trip.id;
    if (amount < state.trip.estimate)
      return toast("El efectivo recibido no cubre la tarifa");
    await command("rate-passenger", { stars: ui.stars, tripId });
    if (await command("cash", { amount, tripId })) toast("Viaje cerrado");
    ui.stars = 5;
  } else if (f.id === "profile") {
    if (await command("profile", d)) toast("Datos actualizados");
  } else if (f.id === "password") {
    f.reset();
    if (await command("password", d)) toast("Contraseña actualizada");
  } else if (f.id === "tariff") {
    const values = Object.fromEntries(
      Object.entries(d).map(([k, v]) => [k, Number(v)]),
    );
    if (await command("tariff", values)) toast("Tarifas guardadas");
  } else if (f.id === "zone") {
    const circle = ui.zoneShape === "circle";
    if (circle ? !draw.length : draw.length < 3)
      return toast(
        circle
          ? "Toca el mapa para marcar el centro"
          : "Marca al menos 3 puntos en el mapa",
      );
    const r = await command("zone-save", {
      name: d.name,
      purpose: d.purpose,
      shape: ui.zoneShape,
      center: draw[0],
      radius: Number(d.radius),
      vertices: draw,
    });
    if (r) {
      draw = [];
      f.reset();
      render();
      toast("Zona guardada");
    }
  } else if (f.id === "policy") {
    const r = await command("policy", {
      enforcePickup: !!d.enforcePickup,
      graceSeconds: Number(d.graceSeconds),
      maxAccuracy: Number(d.maxAccuracy),
      margin: Number(d.margin),
    });
    if (r) toast("Reglas guardadas");
  } else if (f.id === "export") {
    const days = Number(d.range),
      from = days ? Date.now() - days * 86400000 : 0;
    try {
      const r = await fetch("/api/admin/trips.csv?from=" + from, {
        headers: { Authorization: "Bearer " + session.token },
      });
      if (!r.ok) throw Error("No se pudo generar el reporte");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await r.blob());
      link.download = `viajes-cerca-${new Date().toISOString().slice(0, 10)}.csv`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    } catch (err) {
      toast(err.message);
    }
  }
});

document.addEventListener("input", (e) => {
  const el = e.target;
  if (el.dataset.draft)
    draft[el.dataset.draft] = el.type === "checkbox" ? el.checked : el.value;
  else if (el.form?.id === "auth")
    ui.auth.values[el.name] = el.type === "checkbox" ? el.checked : el.value;
  else if (el.form?.id === "cash") {
    const change = Number(el.value) - state.trip.estimate;
    $("#change").textContent =
      el.value && change >= 0 ? `Cambio: ${money(change)}` : "";
  }
});
document.addEventListener("change", (e) => {
  if (e.target.dataset.uiChange === "zone-shape") {
    ui.zoneShape = e.target.value;
    draw = [];
    render();
  }
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && session) {
    refresh();
    wake();
    // Al volver de la página de pago se consulta si ya quedó registrado.
    const t = state?.trip;
    if (state?.user.role === "pasajero" && t?.payment === "card" && !t.paid && t.status === "completed")
      actions["pay-check"](true);
  }
});
window.addEventListener("online", () => session && refresh());
window.addEventListener("offline", () => session && connection(false));

setInterval(() => {
  live();
  // Sin movimiento el GPS no emite; se reenvía para seguir «disponible».
  if (Date.now() - lastGpsSent > 20000) sendLocation();
}, 1000);

if ("serviceWorker" in navigator)
  navigator.serviceWorker.register("/sw.js").catch(() => {});

try {
  config = await fetch("/config").then((r) => r.json());
  $("#city").textContent = config.city;
  $("#emblem").hidden = !config.emblem;
} catch {}
render();
await refresh();
schedule();
