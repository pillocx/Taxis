import { googleMap } from "./map.js";
const $ = (s) => document.querySelector(s),
  esc = (x) =>
    String(x ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    ),
  money = (x) =>
    new Intl.NumberFormat("es-MX", {
      style: "currency",
      currency: "MXN",
    }).format(x || 0);
let session;
try {
  session = JSON.parse(localStorage.getItem("cerca-session"));
} catch {}
let state = null,
  tab = "inicio",
  register = false,
  busy = false,
  polling = false,
  watch = null,
  latest = null,
  draft = { pickup: null, destination: null },
  pick = "pickup",
  map = null,
  draw = [],
  drawing = false,
  lastFingerprint = "",
  lastGpsSent = 0;
const pathRole =
  location.pathname === "/conductor"
    ? "conductor"
    : location.pathname === "/central"
      ? "admin"
      : location.pathname === "/pasajero"
        ? "pasajero"
        : null;
function toast(t) {
  $("#toast").textContent = t;
  $("#toast").style.display = "block";
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => ($("#toast").style.display = "none"), 5000);
}
async function api(path, data, anon = false, key) {
  const c = new AbortController(),
    timer = setTimeout(() => c.abort(), 12000);
  try {
    const r = await fetch("/api/" + path, {
      method: data ? "POST" : "GET",
      signal: c.signal,
      headers: {
        ...(data ? { "Content-Type": "application/json" } : {}),
        ...(!anon && session
          ? { Authorization: "Bearer " + session.token }
          : {}),
        ...(key ? { "Idempotency-Key": key } : {}),
      },
      body: data ? JSON.stringify(data) : undefined,
    });
    const value = await r.json();
    if (!r.ok) {
      if (r.status === 401 && !anon) {
        session = null;
        localStorage.removeItem("cerca-session");
        render();
      }
      throw Error(value.error);
    }
    return value;
  } finally {
    clearTimeout(timer);
  }
}
async function command(action, data = {}) {
  if (busy) return;
  busy = true;
  try {
    const result = await api(
      "command",
      {
        action,
        data: {
          ...data,
          ...(state?.trip && !data.tripId ? { tripId: state.trip.id } : {}),
        },
      },
      false,
      crypto.randomUUID(),
    );
    state = result.state;
    lastFingerprint = "";
    render();
    toast("Guardado en el servidor");
    return result;
  } catch (e) {
    toast(e.message);
  } finally {
    busy = false;
  }
}
async function refresh() {
  if (!session || polling || busy) return;
  polling = true;
  try {
    const next = await api("state");
    state = next;
    $("#connection").textContent = "● Conectado";
    const fingerprint = JSON.stringify({
      ...next,
      location: null,
      trip: next.trip
        ? {
            ...next.trip,
            driverLocation: null,
            track: null,
            seconds: null,
            meters: null,
          }
        : null,
    });
    if (fingerprint !== lastFingerprint) {
      lastFingerprint = fingerprint;
      if (!document.activeElement?.closest("form")) render();
    }
    updateTelemetry();
  } catch (e) {
    $("#connection").textContent = "Sin conexión";
    toast(e.message);
  } finally {
    polling = false;
  }
}
const labels = {
  requested: "Buscando conductor",
  accepted: "Conductor en camino",
  arrived: "Tu taxi llegó",
  active: "En viaje",
  completed: "Viaje finalizado",
  cancelled: "Cancelado",
};
function auth() {
  return `<div class="stack"><div class="hero"><span class="eyebrow">Pachuca, de cerca</span><h1>Tu ciudad.<br>Tu gente.<br><em>Tu taxi.</em></h1><p>Viajes locales con identidad y puntos de encuentro claros.</p></div><section class="card"><h2>${register ? "Vamos a conocernos" : "Qué gusto verte"}</h2><form id="auth">${register ? `<label>Nombre<input name="name" minlength="2" maxlength="60" required autocomplete="name"></label>${pathRole ? `<input type="hidden" name="role" value="${pathRole}">` : '<label>Soy<select name="role"><option value="pasajero">Pasajero</option><option value="conductor">Conductor</option></select></label>'}<label>Placas · solo conductor<input name="plate" maxlength="15" placeholder="HID-123"></label><label>Vehículo · solo conductor<input name="vehicle" maxlength="100" placeholder="Modelo, color y año"></label>` : ""}<label>Correo<input type="email" name="email" required autocomplete="username"></label><label>Contraseña<input name="password" type="password" minlength="10" maxlength="128" required autocomplete="${register ? "new-password" : "current-password"}"></label><button class="primary full">${register ? "Crear cuenta" : "Entrar"}</button><p class="form-error" id="auth-error" role="alert"></p></form>${pathRole !== "admin" ? `<button class="auth-toggle full" data-ui="auth-toggle">${register ? "Ya tengo cuenta" : "Quiero registrarme"}</button>` : ""}<small>Demostración piloto. Conductores sujetos a aprobación de la central; no equivale a validación oficial del tarjetón.</small></section></div>`;
}
function navigation() {
  const items = [
    ["inicio", "⌂ Inicio"],
    ["mapa", "⌖ Mapa"],
    ["seguridad", "◇ Seguridad"],
    ["actividad", "◷ Actividad"],
    ["cuenta", "☰ Cuenta"],
  ];
  $("#tabs").innerHTML = items
    .map(
      ([id, label]) =>
        `<button data-tab="${id}" class="${tab === id ? "active" : ""}">${label}</button>`,
    )
    .join("");
}
function tripCard(t) {
  const u = state.user,
    isP = u.role === "pasajero",
    isD = u.role === "conductor",
    open = ["accepted", "arrived", "active"].includes(t.status);
  return `<section class="card"><div class="topline"><span class="badge">${labels[t.status]}</span><small>${esc(t.id.slice(0, 8))}</small></div><div class="tripline"><p>● ${esc(t.origin)}</p><p>◆ ${esc(t.destinationName)}</p></div><div class="row"><div><small>Estimado · efectivo</small><div class="metric">${money(t.estimate)}</div></div><div><small>GPS / duración</small><div data-metrics>${(t.meters / 1000).toFixed(2)} km · ${Math.floor((t.seconds || 0) / 60)} min</div></div></div><p class="muted">${esc(t.fareSource)}</p>${t.driver ? `<div class="list-item"><strong>${esc(t.driver.name)}</strong><p>${esc(t.driver.vehicle)} · ${esc(t.driver.plate)}</p><span class="badge">Cuenta aprobada por central · documento oficial pendiente</span></div>` : ""}${isD ? `<p>Pasajero: ${esc(t.passenger.name || "Identidad disponible al aceptar")} · ${t.passenger.count} persona(s)</p>${t.passenger.reference ? `<p>Referencia: ${esc(t.passenger.reference)}</p>` : ""}` : ""}
${isP && open ? `<div class="card"><small>COMPÁRTELO SOLO CON TU CONDUCTOR</small><div class="pin">${esc(t.pin)}</div></div>` : ""}
<div class="tools">${isD && t.status === "requested" ? '<button data-action="reject">No aceptar</button><button class="primary" data-action="accept">Aceptar viaje</button>' : ""}${isD && t.status === "accepted" ? '<button class="primary" data-action="arrive">Ya llegué</button>' : ""}${isD && t.status === "arrived" ? '<form id="pin"><label>PIN del pasajero<input name="pin" pattern="[0-9]{4}" inputmode="numeric" maxlength="4" required></label><button class="primary full">Validar e iniciar</button></form>' : ""}${isD && t.status === "active" ? '<button class="primary" data-confirm="finish">Finalizar viaje</button>' : ""}${isD && ["accepted", "arrived"].includes(t.status) ? '<button data-confirm="withdraw">Liberar asignación · sin cargo</button>' : ""}${isP && ["requested", "accepted", "arrived"].includes(t.status) ? '<button class="danger" data-confirm="cancel">Cancelar · $45 de banderazo</button>' : ""}${open ? '<button data-tab="mapa">Ver mapa</button>' : ""}</div>
${open ? `<div class="tools"><a class="button" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=${(t.status === "active" ? t.destination : t.pickup).lat},${(t.status === "active" ? t.destination : t.pickup).lng}&travelmode=driving">Navegar en Google Maps ↗</a><button class="danger" data-confirm="sos">SOS</button></div><h3>Mensajes del viaje</h3>${t.messages.map((m) => `<div class="message"><small>${esc(m.sender)}</small><br>${esc(m.text)}</div>`).join("") || "<p>Aquí puedes coordinar el encuentro.</p>"}<form id="message" class="row"><input name="text" maxlength="500" required placeholder="Escribe un mensaje"><button>Enviar</button></form>` : ""}
${isP && t.status === "completed" && !t.rating ? `<form id="rating" data-trip-id="${t.id}"><h3>¿Cómo estaba la unidad?</h3><label>Calificación<select name="stars"><option value="5">★★★★★ Excelente</option><option value="4">★★★★ Bien</option><option value="3">★★★ Regular</option><option value="2">★★ Malo</option><option value="1">★ Muy malo</option></select></label><label>Comentario<textarea name="comment" maxlength="240"></textarea></label><button class="primary full">Calificar unidad</button></form>` : ""}${t.rating ? `<p class="stars">${"★".repeat(t.rating.stars)}</p><p>${esc(t.rating.comment)}</p>` : ""}${isD && t.status === "completed" ? `<form id="cash" data-trip-id="${t.id}"><label>Efectivo recibido<input name="amount" type="number" min="${t.estimate}" step=".01" required></label><button class="full">Registrar efectivo</button></form>${t.cash ? `<p>Cambio: ${money(t.cash.change)}</p>` : ""}` : ""}${t.status === "cancelled" ? `<p>Cancelación registrada: ${money(t.cancellation)}. No se procesó un cobro.</p>` : ""}</section>`;
}
function requestForm() {
  const p = draft.pickup,
    d = draft.destination;
  return `<section class="card"><span class="eyebrow">Sin prisas, sin sorpresas</span><h2>Planea tu viaje</h2><div class="tools"><button data-pick="pickup">${p ? "✓" : "+"} Recogida</button><button data-pick="destination">${d ? "✓" : "+"} Destino</button></div><p class="muted">Márcalos en el mapa o captura las coordenadas. GPS disponible para la recogida.</p><form id="request"><label>Nombre de la recogida<input name="origin" required placeholder="Ej. Plaza Juárez"></label><div class="row"><label>Latitud recogida<input name="plat" type="number" step="any" min="-90" max="90" value="${p?.lat ?? ""}" required></label><label>Longitud<input name="plng" type="number" step="any" min="-180" max="180" value="${p?.lng ?? ""}" required></label></div><button type="button" data-ui="gps-pickup">Usar mi GPS</button><label>Nombre del destino<input name="destinationName" required placeholder="Ej. Central de Autobuses"></label><div class="row"><label>Latitud destino<input name="dlat" type="number" step="any" min="-90" max="90" value="${d?.lat ?? ""}" required></label><label>Longitud<input name="dlng" type="number" step="any" min="-180" max="180" value="${d?.lng ?? ""}" required></label></div><label>Personas<select name="count"><option>1</option><option>2</option><option>3</option><option>4</option></select></label><label>Referencia<textarea name="reference" placeholder="Puerta, color de ropa, punto de encuentro" maxlength="240"></textarea></label><p class="notice">Referencia aportada: $45 por primeros 4 km y $4/km adicional. Esta reconstrucción estima con distancia recta; no reproduce la matriz oficial completa ni aplica recargo nocturno. Confirmar vigencia antes del piloto.</p><button class="primary full">Solicitar taxi</button></form></section>`;
}
function home() {
  const u = state.user,
    t = state.trip;
  return `<div class="hero"><span class="eyebrow">${u.role === "conductor" ? "Tu jornada, de cerca" : "Pachuca · movilidad local"}</span><h1>${u.role === "conductor" ? "Cada viaje<br><em>cuenta.</em>" : "Un taxi de aquí.<br><em>Para llegar a donde vas.</em>"}</h1><p>Hola, ${esc(u.name.split(" ")[0])}. ${u.role === "conductor" ? "Conecta con pasajeros de tu ciudad." : "Viaja con puntos claros y un PIN de seguridad."}</p></div><div class="grid"><div>${u.role === "conductor" ? `<section class="card"><span class="badge">${u.approved ? "Aprobado por central" : "Pendiente de aprobación"}</span><h2>${u.online ? "Listo para recibir viajes" : "Comienza tu jornada"}</h2><p>Activa ubicación y disponibilidad. Ofertas con GPS reciente; rechazar no cobra al pasajero.</p><div class="tools"><button data-ui="gps">Activar GPS</button><button class="primary" data-action="online" ${!u.approved ? "disabled" : ""}>${u.online ? "Desconectarme" : "Ponerme disponible"}</button></div><small data-gps-label>${latest ? "GPS recibido" : "GPS pendiente"}</small></section>` : !t || ["completed", "cancelled"].includes(t.status) ? requestForm() : ""}${t ? tripCard(t) : ""}</div><div><section class="card"><span class="eyebrow">Seguridad local</span><h2>Conoce con quién viajas.</h2><p>Revisa las placas, el vehículo y la identidad de la cuenta. Inicia el viaje con PIN.</p><button data-tab="seguridad">Ver herramientas de seguridad →</button></section><section class="card"><h3>Tu actividad</h3><div class="metric">${state.history.length}</div><p>Viajes guardados en tu cuenta</p><button data-tab="actividad">Ver historial</button></section></div></div>`;
}
function central() {
  return `<div class="hero"><span class="eyebrow">Central Cerca</span><h1>Tu operación.<br><em>A la vista.</em></h1><p>${state.drivers.length} conductores · ${state.trips.length} viajes abiertos</p></div><div class="grid"><section class="card"><h2>Conductores</h2>${state.drivers.map((u) => `<div class="list-item"><strong>${esc(u.name)}</strong><p>${esc(u.plate)} · ${esc(u.vehicle)}</p><button data-approve="${u.id}" data-value="${!u.approved}">${u.approved ? "Suspender" : "Aprobar cuenta"}</button></div>`).join("") || "<p>Aún no hay registros.</p>"}</section><section class="card"><h2>Viajes abiertos</h2>${state.trips.map((t) => `<div class="list-item"><span class="badge">${labels[t.status]}</span><p>${esc(t.origin)} → ${esc(t.destinationName)}</p><small>${esc(t.passenger.name)} · ${esc(t.driver?.name || "Buscando conductor")}</small></div>`).join("") || "<p>Sin viajes abiertos.</p>"}</section></div>`;
}
function zoneForm() {
  return `<section class="card"><h2>Cercos de operación</h2><p>Cobertura permite recogidas; una zona restringida las bloquea si habilitas la regla. No cancela viajes activos.</p>${state.zones.map((z) => `<div class="list-item"><strong>${esc(z.name)}</strong><p>${z.purpose === "coverage" ? "Cobertura" : "Restricción"} · ${z.shape === "circle" ? z.radius + " m" : z.vertices.length + " vértices"}</p><button data-zone-delete="${z.id}">Eliminar</button></div>`).join("")}<form id="zone"><label>Nombre<input name="name" required maxlength="80"></label><label>Uso<select name="purpose"><option value="coverage">Cobertura</option><option value="restricted">Restricción</option></select></label><label>Forma<select name="shape"><option value="circle">Círculo</option><option value="polygon">Polígono dibujado</option></select></label><div class="row"><label>Latitud<input name="lat" type="number" step="any" value="${latest?.lat ?? 20.12}"></label><label>Longitud<input name="lng" type="number" step="any" value="${latest?.lng ?? -98.74}"></label></div><label>Radio (metros)<input name="radius" type="number" min="100" max="50000" value="3000"></label><p>${draw.length} puntos dibujados</p><button type="button" data-ui="draw">Dibujar polígono en mapa</button><button class="primary full">Guardar cerco</button></form><form id="policy"><h3>Reglas GPS</h3><label><input name="enforcePickup" type="checkbox" ${state.policy.enforcePickup ? "checked" : ""}> Bloquear recogidas fuera de cobertura</label><label>Confirmar cambio después de (segundos)<input name="graceSeconds" type="number" min="10" max="120" value="${state.policy.graceSeconds}"></label><label>Precisión máxima (m)<input name="maxAccuracy" type="number" min="5" max="100" value="${state.policy.maxAccuracy}"></label><label>Margen del borde (m)<input name="margin" type="number" min="5" max="100" value="${state.policy.margin}"></label><button class="primary full">Guardar reglas</button></form></section>`;
}
function security() {
  return `<section class="card"><span class="eyebrow">Viaja acompañado</span><h1>Seguridad<br>de cerca.</h1><p>El SOS queda registrado en el servidor para una central atendida. No contacta al C5 ni al 911.</p><div class="tools"><a class="button danger" href="tel:911">Llamar al 911</a>${state.trip ? '<button class="danger" data-confirm="sos">Enviar SOS a central</button>' : ""}</div><p>Las cuentas aprobadas no equivalen a validación oficial de INE o tarjetón. Compara placas y vehículo antes de subir.</p></section>${state.user.role === "admin" ? zoneForm() : `<section class="card"><h2>Cobertura configurada</h2>${state.zones.map((z) => `<p>${esc(z.name)} · ${z.purpose === "coverage" ? "Cobertura" : "Restricción"}</p>`).join("") || "<p>La central aún no ha definido cercos.</p>"}</section>`}<section class="card"><h2>Incidencias</h2>${state.events.map((e) => `<div class="list-item"><span class="badge">${esc(e.kind)}</span><p>${esc(e.payload.zone || e.payload.tripId || "Incidencia")}</p><small>${new Date(e.created).toLocaleString("es-MX")} · ${e.resolved ? "Atendida" : "Pendiente"}</small>${state.user.role === "admin" && !e.resolved ? `<button data-resolve="${e.id}">Marcar atendida</button>` : ""}</div>`).join("") || "<p>Sin incidencias registradas.</p>"}</section>`;
}
function render() {
  if (!session) {
    $("#app").innerHTML = auth();
    $("#tabs").innerHTML = "";
    return;
  }
  if (!state) {
    $("#app").innerHTML =
      '<section class="card"><h2>Conectando con Cerca…</h2></section>';
    return;
  }
  navigation();
  let content = "";
  if (tab === "inicio")
    content = state.user.role === "admin" ? central() : home();
  if (tab === "seguridad") content = security();
  if (tab === "actividad")
    content = `<h1>Tus viajes.</h1>${state.history.map(tripCard).join("") || '<section class="card"><p>Todavía no tienes viajes terminados.</p></section>'}`;
  if (tab === "cuenta")
    content = `<section class="card"><div class="circle">${esc(state.user.name[0])}</div><h1>${esc(state.user.name)}</h1><p>${esc(state.user.email)} · ${esc(state.user.role)}</p><button data-ui="logout">Cerrar sesión</button><h3>Esta es una demo conectada</h3><p>Sin cobros bancarios ni validación oficial de documentos. GPS y sincronización con app abierta. No hay seguimiento en segundo plano ni entrega garantizada de SOS sin Internet.</p><p>El escudo oficial no se incluyó porque el archivo original no se recuperó. Usa una identidad propia hasta contar con permiso para representar al servicio.</p></section>`;
  if (tab === "mapa")
    content = `<div class="topline"><div><span class="eyebrow">Tu ciudad, en tiempo real</span><h2>Ubícate de cerca.</h2></div><button data-ui="gps">Mi GPS</button></div><div class="map" id="map"></div><div class="tools">${state.user.role === "pasajero" ? '<button data-pick="pickup">Marcar recogida</button><button data-pick="destination">Marcar destino</button><button data-tab="inicio">Volver a solicitar</button>' : ""}${drawing ? '<button data-ui="finish-draw">Terminar polígono</button>' : ""}</div><p data-gps-label class="muted">${latest ? "Ubicación recibida" : "Activa GPS para ubicarte. No hay posición confirmada."}</p><p class="notice">${drawing ? "Toca el mapa para agregar vértices." : state.user.role === "pasajero" ? "Toca el mapa para seleccionar " + (pick === "pickup" ? "recogida" : "destino") + "." : "La ruta guiada se abre en Google Maps externo."} La capa de tráfico no calcula un ETA. El mapa necesita Internet y clave autorizada.</p>`;
  $("#app").innerHTML = content;
  if (tab === "mapa") loadMap();
  updateTelemetry();
}
async function loadMap() {
  try {
    map = await googleMap($("#map"), {
      location: latest || state.location,
      pickup: state.trip?.pickup || draft.pickup,
      destination: state.trip?.destination || draft.destination,
      zones: state.zones,
      driver: state.trip?.driverLocation,
      track: state.trip?.track,
      onPick: (p) => {
        if (drawing) {
          draw.push(p);
          new google.maps.Marker({
            position: p,
            map,
            label: String(draw.length),
          });
          toast(draw.length + " vértices");
        } else if (state.user.role === "pasajero") {
          draft[pick] = p;
          toast((pick === "pickup" ? "Recogida" : "Destino") + " marcado");
          new google.maps.Marker({ position: p, map, title: pick });
        }
      },
    });
  } catch (e) {
    toast(e.message);
  }
}
function gps() {
  if (watch !== null) {
    toast("GPS ya activo");
    return;
  }
  if (!navigator.geolocation) return toast("GPS no disponible");
  watch = navigator.geolocation.watchPosition(
    async (p) => {
      latest = {
        lat: p.coords.latitude,
        lng: p.coords.longitude,
        accuracy: p.coords.accuracy,
      };
      updateTelemetry();
      if (Date.now() - lastGpsSent < 4000) return;
      lastGpsSent = Date.now();
      try {
        await api("command", { action: "location", data: latest });
      } catch (e) {
        toast("GPS sin sincronizar: " + e.message);
      }
    },
    (e) => {
      toast("GPS: " + e.message);
      navigator.geolocation.clearWatch(watch);
      watch = null;
    },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
  );
  toast("Solicitando permiso de ubicación");
}
function updateTelemetry() {
  window.cercaMapData = state
    ? {
        trip: state.trip,
        location: latest || state.location,
        zones: state.zones,
      }
    : {};
  if (map?.cercaMarkers) {
    const ps = {
      location: latest || state?.location,
      driver: state?.trip?.driverLocation,
    };
    for (const [name, p] of Object.entries(ps))
      if (p && map.cercaMarkers[name]) map.cercaMarkers[name].setPosition(p);
  }
  document
    .querySelectorAll("[data-gps-label]")
    .forEach(
      (n) =>
        (n.textContent = latest
          ? `GPS ±${Math.round(latest.accuracy)} m · ${latest.lat.toFixed(5)}, ${latest.lng.toFixed(5)}`
          : "Activa GPS"),
    );
  document
    .querySelectorAll("[data-metrics]")
    .forEach(
      (n) =>
        (n.textContent = `${((state?.trip?.meters || 0) / 1000).toFixed(2)} km · ${Math.floor((state?.trip?.seconds || 0) / 60)} min`),
    );
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  if (b.dataset.tab) {
    tab = b.dataset.tab;
    render();
    window.scrollTo(0, 0);
  }
  if (b.dataset.pick) {
    pick = b.dataset.pick;
    tab = "mapa";
    render();
  }
  if (b.dataset.action) command(b.dataset.action);
  if (b.dataset.confirm) {
    const a = b.dataset.confirm,
      msg = {
        cancel:
          "Se registrarán $45 de banderazo. No se cobra tarjeta. ¿Cancelar?",
        withdraw:
          "Se buscará otro conductor sin cargo al pasajero. ¿Continuar?",
        finish: "¿Llegaron al destino y terminó el recorrido?",
        sos: "Enviar incidencia a la central. No llama al 911. ¿Continuar?",
      }[a];
    if (confirm(msg)) command(a);
  }
  if (b.dataset.approve)
    command("approve", {
      id: b.dataset.approve,
      approved: b.dataset.value === "true",
    });
  if (b.dataset.resolve) command("resolve", { id: b.dataset.resolve });
  if (b.dataset.zoneDelete && confirm("¿Eliminar cerco?"))
    command("zone-delete", { id: b.dataset.zoneDelete });
  const a = b.dataset.ui;
  if (a === "auth-toggle") {
    register = !register;
    render();
  }
  if (a === "gps") gps();
  if (a === "gps-pickup") {
    if (!latest) return gps();
    draft.pickup = latest;
    $("#request [name=plat]").value = latest.lat;
    $("#request [name=plng]").value = latest.lng;
    toast("Recogida establecida con GPS");
  }
  if (a === "draw") {
    draw = [];
    drawing = true;
    tab = "mapa";
    render();
  }
  if (a === "finish-draw") {
    drawing = false;
    tab = "seguridad";
    render();
  }
  if (a === "logout") {
    try {
      await api("logout", {});
    } catch {}
    session = null;
    state = null;
    lastFingerprint = "";
    localStorage.removeItem("cerca-session");
    if (watch !== null) navigator.geolocation.clearWatch(watch);
    watch = null;
    latest = null;
    draft = { pickup: null, destination: null };
    render();
  }
});
document.addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target,
    d = Object.fromEntries(new FormData(f));
  if (f.id === "auth") {
    try {
      if (register) await api("register", d, true);
      const result = await api(
        "login",
        { email: d.email, password: d.password },
        true,
      );
      if (pathRole && result.user.role !== pathRole) {
        await fetch("/api/logout", {
          method: "POST",
          headers: { Authorization: "Bearer " + result.token },
        });
        throw Error("Usa la interfaz de tu rol: /" + result.user.role);
      }
      session = result;
      localStorage.setItem("cerca-session", JSON.stringify(session));
      state = null;
      render();
      await refresh();
    } catch (err) {
      $("#auth-error").textContent = err.message;
    }
    return;
  }
  if (f.id === "request") {
    const r = await command("request", {
      ...d,
      count: Number(d.count),
      pickup: { lat: Number(d.plat), lng: Number(d.plng) },
      destination: { lat: Number(d.dlat), lng: Number(d.dlng) },
    });
    if (r) draft = { pickup: null, destination: null };
  }
  if (f.id === "pin") command("start", d);
  if (f.id === "message") command("message", d);
  if (f.id === "rating")
    command("rate", { ...d, stars: Number(d.stars), tripId: f.dataset.tripId });
  if (f.id === "cash")
    command("cash", {
      amount: Number(d.amount),
      tripId: f.dataset.tripId || state.trip?.id,
    });
  if (f.id === "zone")
    command("zone-save", {
      ...d,
      center: { lat: Number(d.lat), lng: Number(d.lng) },
      radius: Number(d.radius),
      vertices: draw,
    });
  if (f.id === "policy")
    command("policy", { ...d, enforcePickup: !!d.enforcePickup });
});
render();
refresh();
setInterval(() => {
  if (!document.hidden) refresh();
}, 2000);
