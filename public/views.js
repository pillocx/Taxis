// Vistas: funciones puras que devuelven HTML a partir del contexto `c`.
import {
  esc,
  money,
  when,
  km,
  icon,
  stars,
  phoneText,
  clockTime,
} from "./ui.js";

export const CATEGORY = {
  basico: "Básico",
  plus: "Plus",
  premium: "Premium",
  preferente: "Preferente · accesible",
};
export const DOC_LABEL = {
  selfie: ["Selfie", "Foto de tu rostro con la cámara, sin lentes ni gorra"],
  ine_front: ["INE (frente)", "Credencial para votar vigente"],
  ine_back: ["INE (reverso)", ""],
  license: ["Licencia de conducir", "Vigente, tipo para servicio público"],
  tarjeton: ["Tarjetón de operador", "Gafete o tarjetón expedido por Movilidad"],
  circulation: ["Tarjeta de circulación", "De la unidad que vas a manejar"],
  vehicle: ["Foto de la unidad", "Que se vean las placas y la cromática"],
  concession: ["Concesión o permiso", "Título de concesión del servicio de taxi"],
  insurance: ["Póliza de seguro", "Vigente, con cobertura para pasajeros"],
};
const DOC_STATUS = {
  missing: ["Falta", "warn"],
  pending: ["En revisión", ""],
  approved: ["Aprobado", "ok"],
  rejected: ["Rechazado", "warn"],
};
const payText = (t) => (t.payment === "card" ? "tarjeta" : "efectivo");
const OPEN = ["requested", "accepted", "arrived", "active"];
const ASSIGNED = ["accepted", "arrived", "active"];
const LABELS = {
  pasajero: {
    requested: "Buscando tu taxi",
    accepted: "Tu conductor va en camino",
    arrived: "Tu taxi llegó",
    active: "En viaje",
    completed: "Llegaste a tu destino",
    cancelled: "Viaje cancelado",
  },
  conductor: {
    requested: "Nuevo viaje",
    accepted: "Ve por tu pasajero",
    arrived: "Esperando al pasajero",
    active: "En viaje",
    completed: "Viaje finalizado",
    cancelled: "Viaje cancelado",
  },
  admin: {
    requested: "Buscando conductor",
    accepted: "Conductor en camino",
    arrived: "Conductor en el punto",
    active: "En viaje",
    completed: "Finalizado",
    cancelled: "Cancelado",
  },
};
export const TABS = {
  pasajero: [
    ["inicio", "Viaje", "car"],
    ["actividad", "Actividad", "clock"],
    ["seguridad", "Seguridad", "shield"],
    ["cuenta", "Cuenta", "user"],
  ],
  conductor: [
    ["inicio", "Jornada", "car"],
    ["actividad", "Ganancias", "cash"],
    ["seguridad", "Seguridad", "shield"],
    ["cuenta", "Cuenta", "user"],
  ],
  propietario: [
    ["inicio", "Unidades", "car"],
    ["cuenta", "Cuenta", "user"],
  ],
  admin: [
    ["inicio", "Operación", "pin"],
    ["flota", "Flota", "users"],
    ["ajustes", "Ajustes", "gear", "owner"],
    ["alertas", "Alertas", "bell"],
    ["cuenta", "Cuenta", "user"],
  ],
};

const label = (c, status) => LABELS[c.state.user.role][status] || status;
const first = (name) => esc(String(name || "").split(" ")[0]);
const ratingText = (p) =>
  p?.rating ? `${icon("star", true)} ${p.rating.toFixed(1)}` : "Nuevo";
const field = (name, text, attrs = "", value = "") =>
  `<label>${text}<input name="${name}" value="${esc(value)}" ${attrs}></label>`;
const mapSlot = (extra = "") =>
  `<div class="map" data-map-slot><button type="button" class="map-btn" data-ui="locate" aria-label="Centrar en mi ubicación">${icon("gps")}</button>${extra}</div>`;
const tripline = (t) =>
  `<div class="tripline"><p><span class="dot dot-pickup"></span>${esc(t.origin)}</p><p><span class="dot dot-destination"></span>${esc(t.destinationName)}</p></div>`;
const mapsLink = (p) =>
  `https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}&travelmode=driving`;

/* ───────── Acceso ───────── */

export function authView(c) {
  const { mode, role, values: v } = c.ui.auth,
    admin = c.pathRole === "admin",
    support = c.config.supportPhone
      ? ` al <a href="tel:${esc(c.config.supportPhone)}">${esc(phoneText(c.config.supportPhone))}</a>`
      : "";
  let form;
  if (mode === "register")
    form = `<h2>Crea tu cuenta</h2>
    ${
      c.pathRole && c.pathRole !== "conductor" && c.pathRole !== "propietario"
        ? ""
        : `<div class="segmented" role="group" aria-label="Tipo de cuenta">${(c.pathRole ? [] : [["pasajero", "Pasajero"]])
            .concat([
              ["conductor", "Chofer"],
              ["propietario", "Propietario"],
            ])
            .map(([id, text]) => `<button type="button" data-role="${id}" class="${role === id ? "active" : ""}">${text}</button>`)
            .join("")}</div>`
    }
    ${
      role === "conductor"
        ? `<div class="segmented small-seg" role="group" aria-label="¿La unidad es tuya?"><button type="button" data-owns="1" class="${c.ui.auth.owns ? "active" : ""}">Soy dueño de la unidad</button><button type="button" data-owns="0" class="${c.ui.auth.owns ? "" : "active"}">Manejo la unidad de otra persona</button></div>`
        : role === "propietario"
          ? '<p class="muted">Registra tus unidades con sus documentos y acepta a los choferes que las manejan. Si tú también manejas, regístrate como chofer dueño de la unidad.</p>'
          : ""
    }
    <form id="auth">
      ${field("name", "Nombre completo", 'minlength="2" maxlength="60" required autocomplete="name"', v.name)}
      ${field("phone", "Teléfono celular", 'type="tel" inputmode="tel" minlength="10" maxlength="18" required autocomplete="tel" placeholder="10 dígitos"', v.phone)}
      ${
        role === "conductor" && c.ui.auth.owns
          ? vehicleFields(v)
          : role === "conductor"
            ? field("plate", "Placas de la unidad que manejas", 'maxlength="15" required placeholder="A-123-BCD" autocapitalize="characters"', v.plate) +
              '<p class="muted">El propietario debe tener la unidad registrada en Cerca. Le llegará tu solicitud para aceptarte.</p>'
            : ""
      }
      ${field("email", "Correo electrónico", 'type="email" required autocomplete="username"', v.email)}
      ${field("password", "Contraseña", 'type="password" minlength="10" maxlength="128" required autocomplete="new-password" placeholder="Mínimo 10 caracteres"', v.password)}
      <label class="check"><input type="checkbox" name="accept" required ${v.accept ? "checked" : ""}><span>Acepto los <a href="/terminos" target="_blank" rel="noopener">términos y condiciones</a> y el <a href="/privacidad" target="_blank" rel="noopener">aviso de privacidad</a>.</span></label>
      <button class="primary full">Crear cuenta</button>
      <p class="form-error" id="auth-error" role="alert"></p>
    </form>
    ${role === "conductor" ? '<p class="muted">La central revisará tus documentos antes de activar tu cuenta.</p>' : ""}
    <button class="link full" data-auth="login">Ya tengo cuenta</button>`;
  else if (mode === "reset")
    form = `<h2>Recupera tu acceso</h2>
    <p>Solicita a la central${support} un código de recuperación. Es válido por 30 minutos y de un solo uso.</p>
    <form id="auth">
      ${field("email", "Correo electrónico", 'type="email" required autocomplete="username"', v.email)}
      ${field("code", "Código de recuperación", 'inputmode="numeric" pattern="[0-9]{8}" maxlength="8" required autocomplete="one-time-code" placeholder="8 dígitos"', v.code)}
      ${field("password", "Nueva contraseña", 'type="password" minlength="10" maxlength="128" required autocomplete="new-password" placeholder="Mínimo 10 caracteres"', v.password)}
      <button class="primary full">Cambiar contraseña</button>
      <p class="form-error" id="auth-error" role="alert"></p>
    </form>
    <button class="link full" data-auth="login">Volver a iniciar sesión</button>`;
  else
    form = `<h2>${admin ? "Acceso de la central" : "Inicia sesión"}</h2>
    <form id="auth">
      ${field("email", "Correo electrónico", 'type="email" required autocomplete="username"', v.email)}
      ${field("password", "Contraseña", 'type="password" required maxlength="128" autocomplete="current-password"', v.password)}
      <button class="primary full">Entrar</button>
      <p class="form-error" id="auth-error" role="alert"></p>
    </form>
    ${admin ? "" : '<button class="secondary full" data-auth="register">Crear cuenta nueva</button>'}
    <button class="link full" data-auth="reset">Olvidé mi contraseña</button>`;
  return `<div class="auth"><div class="hero">${c.config.emblem ? '<img class="emblem" src="/escudo-hidalgo.png" alt="Escudo del Estado de Hidalgo" width="62" height="72">' : ""}<span class="eyebrow">${esc(c.config.city)} · taxis de aquí</span><h1>Tu taxi,<br><em>de cerca.</em></h1><p>Precio fijo antes de pedir, conductores aprobados por la central y viaje protegido con PIN.</p></div><section class="card">${form}</section></div>`;
}

function vehicleFields(v = {}) {
  return (
    field("plate", "Placas", 'maxlength="15" required placeholder="A-123-BCD" autocapitalize="characters"', v.plate) +
    field("vehicle", "Vehículo", 'maxlength="100" required placeholder="Marca, modelo, color y año"', v.vehicle) +
    `<label>Tipo de servicio<select name="category">${Object.entries(CATEGORY)
      .map(([id, text]) => `<option value="${id}" ${v.category === id ? "selected" : ""}>${text}</option>`)
      .join("")}</select></label>` +
    field("concession", "Número de concesión o permiso (opcional)", 'maxlength="40"', v.concession)
  );
}

/* ───────── Verificación del teléfono ───────── */

function verifyPhone(c) {
  const u = c.state.user,
    v = c.ui.verify;
  return `<section class="card sheet verify">
    <div class="wa-icon">${icon("chat")}</div>
    <h2>Confirma tu número</h2>
    <p>Te enviaremos un código por <strong>WhatsApp</strong> al <strong>${esc(phoneText(u.phone))}</strong>. Así protegemos tu cuenta y la central puede comunicarse contigo.</p>
    ${
      v.sent
        ? `<form id="otp"><label>Código de 6 dígitos<input name="code" class="pin-input" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" required autocomplete="one-time-code" placeholder="••••••"></label>${v.demo ? `<p class="notice">Modo de demostración: tu código es <strong>${esc(v.demo)}</strong></p>` : ""}<button class="primary full big">Verificar</button></form>
           <button class="link full" data-ui="otp-send" ${v.wait > 0 ? "disabled" : ""}>Reenviar código${v.wait > 0 ? ` en <span data-until="${v.until}" data-format="s"></span>` : ""}</button>`
        : '<button class="primary full big" data-ui="otp-send">Enviar código por WhatsApp</button>'
    }
    <button class="link full" data-tab="cuenta">Cambiar mi número</button>
  </section>`;
}

/* ───────── Pasajero ───────── */

export function quoteBox(c) {
  const d = c.draft;
  if (!d.pickup || !d.destination)
    return '<p class="muted">Elige recogida y destino para ver el precio.</p>';
  if (d.quoteError) return `<p class="notice">${esc(d.quoteError)}</p>`;
  if (!d.quote) return '<p class="muted">Calculando tarifa…</p>';
  return `<div class="quote"><div><small>Tarifa del viaje · pago ${d.payment === "card" ? "con tarjeta" : "en efectivo"}</small><div class="price">${money(d.quote.amount)}</div></div><div class="quote-meta">${d.quote.km} km · ${d.quote.minutes} min aprox.${d.quote.night ? "<br>Incluye tarifa nocturna (+20 %)" : ""}</div></div>${d.quote.source === "tabulador" ? `<p class="official">${icon("check")} Tarifa oficial del tabulador: ${esc(d.quote.from)} → ${esc(d.quote.to)}</p>` : ""}<p class="muted">Precio fijo: es lo que pagas al llegar${d.payment === "card" ? ", desde la app" : ""}.</p>`;
}

function placeField(c, kind, text) {
  const d = c.draft,
    key = kind === "pickup" ? "origin" : "destinationName",
    list = d.results?.field === kind ? d.results : null;
  return `<form class="place ${c.pick === kind ? "active" : ""} ${d[kind] ? "set" : ""}" data-search="${kind}">
    <span class="dot dot-${kind}"></span>
    <input name="q" data-draft="${key}" value="${esc(d[key])}" placeholder="${text}" aria-label="${text}" autocomplete="off" enterkeyhint="search" maxlength="120">
    ${kind === "pickup" ? `<button type="button" class="icon-btn" data-ui="gps-pickup" aria-label="Usar mi ubicación actual">${icon("gps")}</button>` : ""}
    ${c.config.search ? `<button class="icon-btn" aria-label="Buscar dirección">${icon("search")}</button>` : ""}
  </form>${
    list
      ? `<div class="results">${
          list.loading
            ? '<p class="muted">Buscando…</p>'
            : list.items.length
              ? list.items
                  .map(
                    (r, i) =>
                      `<button type="button" data-result="${i}">${icon("pin")}<span><strong>${esc(r.name)}</strong><small>${esc(r.detail)}</small></span></button>`,
                  )
                  .join("")
              : '<p class="muted">Sin resultados. Prueba con otra referencia o marca el punto en el mapa.</p>'
        }</div>`
      : ""
  }`;
}

function requestCard(c) {
  const d = c.draft,
    ready = d.pickup && d.destination && d.quote;
  return `<section class="card sheet">
    <h2>¿A dónde vamos, ${first(c.state.user.name)}?</h2>
    <div class="places">${placeField(c, "pickup", "Punto de recogida")}${placeField(c, "destination", "¿A dónde vas?")}</div>
    <div class="segmented" role="group" aria-label="Punto que se marca al tocar el mapa"><button type="button" data-pick="pickup" class="${c.pick === "pickup" ? "active" : ""}">Marcar recogida</button><button type="button" data-pick="destination" class="${c.pick === "destination" ? "active" : ""}">Marcar destino</button></div>
    <p class="muted">${c.config.search ? "Busca una dirección o toca el mapa" : "Toca el mapa"} para fijar cada punto.</p>
    <form id="request">
      <div class="row">
        <label class="narrow">Pasajeros<select name="count" data-draft="count">${[1, 2, 3, 4].map((n) => `<option ${Number(d.count) === n ? "selected" : ""}>${n}</option>`).join("")}</select></label>
        <label>Referencia para el conductor<input name="reference" data-draft="reference" value="${esc(d.reference)}" maxlength="240" placeholder="Ej. portón negro, frente a la farmacia"></label>
      </div>
      ${
        c.config.card
          ? `<div class="segmented" role="group" aria-label="Forma de pago"><button type="button" data-payment="cash" class="${d.payment === "card" ? "" : "active"}">${icon("cash")} Efectivo</button><button type="button" data-payment="card" class="${d.payment === "card" ? "active" : ""}">${icon("card")} Tarjeta</button></div>`
          : ""
      }
      <label class="check"><input type="checkbox" name="accessible" data-draft="accessible" ${d.accessible ? "checked" : ""}><span>Necesito una unidad accesible (servicio Preferente)</span></label>
      <div id="quote">${quoteBox(c)}</div>
      <button class="primary full" id="request-button" ${ready ? "" : "disabled"}>Pedir taxi</button>
    </form>
  </section>`;
}

function stepper(status) {
  const at = OPEN.indexOf(status);
  return `<div class="stepper" aria-hidden="true">${OPEN.map((_, i) => `<span class="${i <= at ? "done" : ""}"></span>`).join("")}</div>`;
}

export function chatMessages(c, t) {
  const me = c.state.user.role;
  return (
    t.messages
      .map(
        (m) =>
          `<div class="message ${m.sender === me ? "mine" : ""}">${esc(m.text)}<small>${clockTime(m.at)}</small></div>`,
      )
      .join("") ||
    '<p class="muted">Escribe para coordinar el punto de encuentro.</p>'
  );
}

function chat(c, t) {
  return `<div class="chat-box"><h3>Mensajes</h3><div class="chat" id="chat">${chatMessages(c, t)}</div><form id="message" class="inline"><input name="text" maxlength="500" required placeholder="Escribe un mensaje" aria-label="Mensaje" autocomplete="off"><button class="primary" aria-label="Enviar">${icon("nav")}</button></form></div>`;
}

function personCard(p, sub) {
  return `<div class="person"><div class="avatar">${esc((p.name || "?")[0].toUpperCase())}</div><div><strong>${esc(p.name)}</strong><span class="rating">${ratingText(p)}</span><p>${sub}</p></div></div>`;
}

function passengerTrip(c, t) {
  const assigned = ASSIGNED.includes(t.status),
    d = t.driver;
  return `<section class="card sheet">
    <div class="status"><h2>${label(c, t.status)}</h2>${stepper(t.status)}</div>
    ${t.eta ? `<p class="eta">${t.status === "active" ? `Llegas a tu destino en ~${t.eta} min` : `Llega por ti en ~${t.eta} min`}</p>` : ""}
    ${
      t.status === "requested"
        ? `<div class="searching"><div class="pulse"></div><p>Avisando a los conductores cercanos. Si nadie acepta en <strong data-until="${t.searchUntil}"></strong> cancelamos la búsqueda sin costo.</p></div>`
        : ""
    }
    ${
      d
        ? personCard(d, `${esc(d.vehicle)} · ${CATEGORY[d.category] || "Básico"}`) +
          `<div class="plate" aria-label="Placas">${esc(d.plate)}</div>`
        : ""
    }
    ${
      ["accepted", "arrived"].includes(t.status)
        ? `<div class="pin-box"><small>PIN de inicio · dáselo al conductor al subir</small><div class="pin">${esc(t.pin)}</div></div>`
        : ""
    }
    ${t.status === "active" ? `<p class="muted">En camino desde hace <strong data-since="${t.started}"></strong>. Comparte tu viaje con alguien de confianza.</p>` : ""}
    ${tripline(t)}
    <div class="fare-row"><span>Tarifa fija · ${payText(t)}</span><strong>${money(t.estimate)}</strong></div>
    ${
      assigned
        ? `<div class="actions">${d.phone ? `<a class="button" href="tel:${esc(d.phone)}">${icon("phone")} Llamar</a>` : ""}<button data-ui="share">${icon("share")} Compartir</button><button class="danger" data-ui="sos">${icon("shield")} SOS</button></div>${chat(c, t)}`
        : ""
    }
    ${
      t.status !== "active"
        ? `<button class="danger full" data-ui="cancel">${t.cancelFee ? `Cancelar viaje · cargo de ${money(t.cancelFee)}` : "Cancelar viaje sin costo"}</button>`
        : ""
    }
  </section>`;
}

function starPicker(value) {
  return `<div class="star-picker" role="group" aria-label="Calificación">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-stars="${n}" class="${n <= value ? "on" : ""}" aria-label="${n} estrellas" aria-pressed="${n === value}">${icon("star", true)}</button>`).join("")}</div>`;
}

function passengerReceipt(c, t) {
  const owes = t.payment === "card" && !t.paid;
  return `<section class="card sheet receipt">
    <span class="eyebrow">Viaje finalizado</span>
    <h2>Llegaste a tu destino</h2>
    <div class="price">${money(t.estimate)}</div>
    ${
      owes
        ? `<p class="muted">Paga tu viaje con tarjeta en la página segura de Mercado Pago. Cerca no ve ni guarda los datos de tu tarjeta.</p>
           <button class="primary full big" data-ui="pay">${icon("card")} Pagar ${money(t.estimate)} con tarjeta</button>
           <button class="link full" data-ui="pay-check">Ya pagué · actualizar</button>
           <p class="muted">¿Prefieres efectivo? Págale al conductor y él lo registrará.</p>`
        : `<p class="muted">${t.payment === "card" ? `${icon("check")} Pagado con tarjeta` : `Pago en efectivo al conductor${t.cash ? ` · cambio ${money(t.cash.change)}` : ""}`}</p>`
    }
    ${tripline(t)}
    ${t.driver ? personCard(t.driver, `${esc(t.driver.vehicle)} · ${esc(t.driver.plate)}`) : ""}
    ${
      t.rating
        ? ""
        : `<form id="rating">
      <h3>¿Cómo estuvo tu viaje?</h3>
      ${starPicker(c.ui.stars)}
      <label>Comentario (opcional)<textarea name="comment" maxlength="240" placeholder="Unidad, trato, manejo…"></textarea></label>
      <button class="${owes ? "secondary" : "primary"} full">Enviar calificación</button>
    </form>
    ${owes ? "" : '<button class="link full" data-action="skip-rating">Ahora no</button>'}`
    }
  </section>`;
}

function passengerHome(c) {
  const t = c.state.trip;
  if (!t) return mapSlot() + requestCard(c);
  if (t.status === "completed") return passengerReceipt(c, t);
  return mapSlot() + passengerTrip(c, t);
}

/* ───────── Conductor ───────── */

function earningsCard(c) {
  const e = c.state.earnings,
    b = e.balance || 0;
  return `<div class="stats two"><div><small>Hoy</small><strong>${money(e.today.net)}</strong><span>${e.today.trips} viaje${e.today.trips === 1 ? "" : "s"}</span></div><div><small>Últimos 7 días</small><strong>${money(e.week.net)}</strong><span>${e.week.trips} viaje${e.week.trips === 1 ? "" : "s"}</span></div></div>${
    Math.abs(b) >= 0.01
      ? `<div class="balance ${b > 0 ? "plus" : "minus"}"><span>${b > 0 ? "Saldo a tu favor por viajes con tarjeta" : "Comisión pendiente de pagar a la plataforma"}</span><strong>${money(Math.abs(b))}</strong></div>`
      : ""
  }`;
}

/** Filas de documentos con su estado y botón para subir. */
function docRows(list, { vehicle = null, readOnly = false } = {}) {
  return `<div class="docs">${list
    .map((d) => {
      const [title, hint] = DOC_LABEL[d.kind],
        [state, tone] = DOC_STATUS[d.status],
        needs = d.status === "missing" || d.status === "rejected",
        target = vehicle ? ` data-vehicle="${esc(vehicle)}"` : "";
      return `<div class="doc ${d.status}"><div><strong>${title}</strong><span class="badge ${tone}">${state}</span>${d.status === "rejected" && d.note ? `<p class="danger-text">${esc(d.note)}</p>` : hint ? `<p class="muted">${hint}</p>` : ""}</div>${
        readOnly || d.status === "approved"
          ? d.status === "approved"
            ? icon("check")
            : ""
          : d.kind === "selfie"
            ? `<button class="small ${needs ? "primary" : ""}" data-selfie="selfie">${icon("user")} ${d.status === "missing" ? "Tomar" : "Repetir"}</button>`
            : `<button class="small ${needs ? "primary" : ""}" data-upload="${d.kind}"${target}>${icon("download")} ${d.status === "missing" ? "Subir" : "Cambiar"}</button>`
      }</div>`;
    })
    .join("")}</div>`;
}

/** Sección de la unidad en el registro del chofer. */
function unitSection(c) {
  const v = c.state.verification,
    car = v.vehicle;
  if (car) {
    const pending = car.documents.filter((x) => x.status !== "missing").length;
    return `<h3>Tu unidad · ${esc(car.plate)} <span class="badge ${car.approved ? "ok" : "warn"}">${car.approved ? "Aprobada" : "Por aprobar"}</span></h3>
      <p class="muted">${esc(car.model)} · ${CATEGORY[car.category] || "Básico"}${car.mine ? "" : ` · propietario: ${esc(car.owner?.name || "")}`}</p>
      ${car.mine ? docRows(car.documents, { vehicle: car.id }) : `${docRows(car.documents, { readOnly: true })}<p class="muted">Los documentos de la unidad los sube el propietario (${pending} de ${car.documents.length}).</p><button class="link full" data-ui="leave-unit">Dejar esta unidad</button>`}`;
  }
  return `<h3>Tu unidad</h3>
    ${
      v.request
        ? `<div class="notice">Esperando que <strong>${esc(v.request.owner)}</strong> acepte tu solicitud para manejar la unidad <strong>${esc(v.request.plate)}</strong>.</div>`
        : '<p class="muted">Para recibir viajes necesitas una unidad. Liga la unidad de tu propietario o registra la tuya.</p>'
    }
    <form id="link" class="inline"><input name="plate" maxlength="15" required placeholder="Placas de la unidad" aria-label="Placas de la unidad" autocapitalize="characters"><button class="secondary">${v.request ? "Cambiar" : "Solicitar"}</button></form>
    <details class="add-unit"><summary>Soy dueño: registrar mi unidad</summary><form id="vehicle-add">${vehicleFields()}<button class="primary full">Registrar unidad</button></form></details>`;
}

function documentsCard(c) {
  const v = c.state.verification,
    car = v.vehicle,
    personal = v.documents.filter((x) => x.status !== "missing").length,
    approved = c.state.user.approved,
    title = !approved
      ? v.missing.length
        ? "Completa tu registro"
        : "Estamos revisando tus documentos"
      : !car
        ? "Necesitas una unidad"
        : "Tu unidad está en revisión";
  return `<section class="card sheet">
    <span class="badge ${v.missing.length || v.rejected.length || !car ? "warn" : ""}">${approved ? "Chofer aprobado" : v.rejected.length ? "Corrige tus documentos" : v.missing.length ? "Registro incompleto" : "En revisión"}</span>
    <h2>${title}</h2>
    <p>${!approved && v.missing.length ? "Sube estos documentos para que la central apruebe tu cuenta. Usa fotos nítidas, con buena luz y sin reflejos." : "La central te avisará aquí mismo cuando todo esté aprobado. Normalmente toma menos de un día hábil."}</p>
    ${
      approved
        ? ""
        : `<div class="progress"><span style="width:${Math.round((personal / v.documents.length) * 100)}%"></span></div>
    <p class="muted">Tus documentos: ${personal} de ${v.documents.length}</p>
    ${docRows(v.documents)}`
    }
    ${unitSection(c)}
    ${c.config.supportPhone ? `<a class="button full" href="tel:${esc(c.config.supportPhone)}">${icon("phone")} Llamar a la central</a>` : ""}
  </section>`;
}

function shiftCard(c) {
  const u = c.state.user;
  const ver = c.state.verification;
  if (
    ver &&
    ((!u.approved && c.config.documents) || !ver.vehicle || !ver.vehicle.approved)
  )
    return documentsCard(c);
  if (!u.approved)
    return `<section class="card sheet"><span class="badge warn">Cuenta en revisión</span><h2>Estamos revisando tus datos</h2><p>La central validará tu información y la de tu unidad (${esc(u.plate)}). Te avisaremos aquí mismo cuando puedas empezar a recibir viajes.</p>${c.config.supportPhone ? `<a class="button full" href="tel:${esc(c.config.supportPhone)}">${icon("phone")} Llamar a la central</a>` : ""}</section>`;
  const gps = !c.latest
    ? "Esperando señal de GPS…"
    : c.latest.accuracy > 100
      ? `Señal de GPS débil (±${Math.round(c.latest.accuracy)} m)`
      : "GPS activo";
  return `<section class="card sheet">
    <div class="shift ${u.online ? "on" : ""}"><div><span class="badge ${u.online ? "ok" : ""}">${u.online ? "En línea" : "Desconectado"}</span><h2>${u.online ? "Buscando viajes cerca de ti" : `Hola, ${first(u.name)}`}</h2><p data-gps-label>${u.online ? gps : "Conéctate para empezar a recibir viajes."}</p></div></div>
    <button class="${u.online ? "secondary" : "primary"} full big" data-ui="online">${u.online ? "Terminar jornada" : "Conectarme"}</button>
    ${u.online ? '<p class="muted">Mantén la app abierta y la pantalla encendida para recibir ofertas.</p>' : ""}
    ${earningsCard(c)}
  </section>`;
}

function offerCard(c, t) {
  return `<section class="card sheet offer">
    <div class="status"><h2>Nuevo viaje</h2><span class="countdown" data-until="${t.offerExpires}" data-format="s"></span></div>
    <div class="quote"><div><small>Tarifa · ${payText(t)}</small><div class="price">${money(t.estimate)}</div></div><div class="quote-meta">${t.pickupDistance != null ? `Recogida a ${km(t.pickupDistance)}<br>` : ""}${t.quote ? `Viaje de ${t.quote.km} km` : ""}</div></div>
    ${tripline(t)}
    <p class="muted">${t.passenger.count} pasajero${t.passenger.count === 1 ? "" : "s"}${t.passenger.rating ? ` · ${ratingText(t.passenger)}` : ""}${t.accessible ? ' · <span class="badge">Requiere unidad accesible</span>' : ""}</p>
    <div class="actions two"><button data-action="reject">Rechazar</button><button class="primary big" data-action="accept">Aceptar viaje</button></div>
  </section>`;
}

function driverTrip(c, t) {
  const p = t.passenger,
    target = t.status === "active" ? t.destination : t.pickup;
  return `<section class="card sheet">
    <div class="status"><h2>${label(c, t.status)}</h2>${stepper(t.status)}</div>
    ${personCard(p, `${p.count} pasajero${p.count === 1 ? "" : "s"}${p.reference ? ` · ${esc(p.reference)}` : ""}`)}
    ${tripline(t)}
    <div class="fare-row"><span>${t.payment === "card" ? "Paga con tarjeta en la app al llegar" : "Cobrar al llegar · efectivo"}</span><strong>${money(t.estimate)}</strong></div>
    <div class="actions"><a class="button" target="_blank" rel="noopener" href="${mapsLink(target)}">${icon("nav")} Navegar</a>${p.phone ? `<a class="button" href="tel:${esc(p.phone)}">${icon("phone")} Llamar</a>` : ""}<button class="danger" data-ui="sos">${icon("shield")} SOS</button></div>
    ${t.status === "accepted" ? '<button class="primary full big" data-action="arrive">Ya llegué al punto</button>' : ""}
    ${
      t.status === "arrived"
        ? `<form id="pin"><label>PIN del pasajero<input name="pin" class="pin-input" pattern="[0-9]{4}" inputmode="numeric" maxlength="4" required autocomplete="off" placeholder="••••"></label><button class="primary full big">Iniciar viaje</button></form>
           <button class="link full" data-ui="no-show" data-at="${t.noShowAt}">El pasajero no llegó <span data-until="${t.noShowAt}" data-done=""></span></button>`
        : ""
    }
    ${t.status === "active" ? `<p class="muted">En viaje desde hace <strong data-since="${t.started}"></strong></p><button class="primary full big" data-ui="finish">Finalizar viaje</button>` : ""}
    ${chat(c, t)}
    ${t.status !== "active" ? '<button class="link full" data-ui="withdraw">No puedo realizar este viaje</button>' : ""}
  </section>`;
}

function driverCollect(c, t) {
  const card = t.payment === "card",
    rate = `<h3>Califica a ${first(t.passenger.name)}</h3>${starPicker(c.ui.stars)}`,
    cash = (title) => `<form id="cash">
      <label>${title}<input name="amount" type="number" inputmode="decimal" min="${t.estimate}" step="0.5" placeholder="${t.estimate}"></label>
      <p class="muted" id="change"></p>
      <button class="${card ? "secondary" : "primary"} full big">${card ? "Me pagó en efectivo · cerrar viaje" : "Cobrado · cerrar viaje"}</button>
    </form>`;
  return `<section class="card sheet receipt">
    <span class="eyebrow">Viaje finalizado</span>
    <h2>${!card ? "Cobra al pasajero" : t.paid ? "Pago con tarjeta recibido" : "Esperando el pago con tarjeta"}</h2>
    <div class="price">${money(t.estimate)}</div>
    ${
      !card
        ? `<p class="muted">Pago en efectivo${t.commission ? ` · comisión de la plataforma ${money(t.commission)}` : ""}</p>`
        : t.paid
          ? `<p class="paid">${icon("check")} Pagado. Recibirás ${money(t.estimate - (t.commission || 0))} en tu liquidación.</p>`
          : '<div class="searching"><div class="pulse"></div><p>El pasajero está pagando desde su app. No lo dejes ir hasta ver aquí «Pagado».</p></div>'
    }
    ${tripline(t)}
    ${rate}
    ${card && t.paid ? '<button class="primary full big" data-ui="close-trip">Listo · cerrar viaje</button>' : cash(card ? "Si prefiere pagar en efectivo, registra lo recibido" : "Efectivo recibido (para calcular el cambio)")}
  </section>`;
}

function driverHome(c) {
  const t = c.state.trip;
  if (!t) return mapSlot() + shiftCard(c);
  if (t.status === "requested") return mapSlot() + offerCard(c, t);
  if (t.status === "completed") return driverCollect(c, t);
  return mapSlot() + driverTrip(c, t);
}

/* ───────── Propietario ───────── */

export function ownerPanel(c, embedded = false) {
  const o = c.state.owned || { vehicles: [], requests: [] };
  return `${embedded ? '<h2 class="section-title">Mis unidades y choferes</h2>' : '<h1 class="page-title">Mis unidades</h1>'}
  ${
    o.requests.length
      ? `<section class="card"><h2>Solicitudes de choferes</h2>${o.requests
          .map(
            (r) =>
              `<div class="list-item"><strong>${esc(r.name)}</strong> <span class="rating">${ratingText(r)}</span><p class="muted">Quiere manejar la unidad <strong>${esc(r.plate)}</strong> · ${r.phone ? `<a href="tel:${esc(r.phone)}">${esc(phoneText(r.phone))}</a> · ` : ""}${when(r.created)}</p><div class="actions two"><button class="small" data-link="${r.id}" data-accept="0">Rechazar</button><button class="small primary" data-link="${r.id}" data-accept="1">Aceptar chofer</button></div></div>`,
          )
          .join("")}<p class="muted">Al aceptar, el chofer queda a cargo de la unidad. La central revisa sus documentos personales antes de que pueda trabajar.</p></section>`
      : ""
  }
  ${o.vehicles
    .map((v) => {
      const done = v.documents.filter((x) => x.status !== "missing").length;
      return `<section class="card"><div class="topline"><h2>${esc(v.plate)}</h2><span class="badge ${v.approved ? "ok" : "warn"}">${v.approved ? "Aprobada" : v.missing.length ? "Faltan documentos" : "En revisión"}</span></div>
        <p class="muted">${esc(v.model)} · ${CATEGORY[v.category] || "Básico"}${v.concession ? ` · concesión ${esc(v.concession)}` : ""}</p>
        <div class="stats two"><div><small>Hoy</small><strong>${money(v.earnings.today.fares)}</strong><span>${v.earnings.today.trips} viaje${v.earnings.today.trips === 1 ? "" : "s"}</span></div><div><small>Últimos 7 días</small><strong>${money(v.earnings.week.fares)}</strong><span>${v.earnings.week.trips} viaje${v.earnings.week.trips === 1 ? "" : "s"}</span></div></div>
        <h3>Choferes</h3>
        ${
          v.drivers
            .map(
              (d) =>
                `<div class="fare-row plain driver-row"><span><strong>${esc(d.name)}</strong>${d.self ? " (tú)" : ""} <span class="rating">${ratingText(d)}</span><br><small>${d.approved ? (d.online ? "En línea" : "Desconectado") : "En revisión por la central"}${d.phone ? ` · <a href="tel:${esc(d.phone)}">${esc(phoneText(d.phone))}</a>` : ""}</small></span>${d.self ? "" : `<button class="small danger" data-unassign="${d.id}" data-name="${esc(d.name)}">Quitar</button>`}</div>`,
            )
            .join("") || `<p class="muted">Sin chofer. Comparte las placas <strong>${esc(v.plate)}</strong> con tu chofer para que solicite manejarla.</p>`
        }
        <h3>Documentos de la unidad (${done} de ${v.documents.length})</h3>
        ${docRows(v.documents, { vehicle: v.id })}
      </section>`;
    })
    .join("")}
  <section class="card"><details class="add-unit" ${o.vehicles.length ? "" : "open"}><summary>${icon("car")} Registrar una unidad</summary><form id="vehicle-add">${vehicleFields()}<button class="primary full">Registrar unidad</button></form></details></section>`;
}

/* ───────── Actividad ───────── */

function historyItem(c, t) {
  const role = c.state.user.role,
    cancelled = t.status === "cancelled",
    fee = t.cancellation?.fee;
  return `<div class="list-item history"><div class="topline"><small>${when(t.created)}</small><span class="badge ${cancelled ? "muted-badge" : "ok"}">${cancelled ? "Cancelado" : "Finalizado"}</span></div>${tripline(t)}<div class="fare-row"><span>${
    cancelled
      ? esc(
          t.cancellation?.reason ||
            (t.cancellation?.by === "pasajero"
              ? "Cancelado por el pasajero"
              : "Cancelado"),
        ) + (fee ? ` · cargo ${money(fee)}` : "")
      : role === "pasajero"
        ? esc(t.driver ? `${t.driver.name} · ${t.driver.plate}` : "")
        : role === "conductor"
          ? `Neto ${money(t.estimate - (t.commission || 0))} · ${payText(t)}`
          : esc(`${t.passenger.name} · ${t.driver?.name || "sin conductor"}`)
  }</span><strong>${cancelled ? "" : money(t.estimate)}</strong></div>${t.rating?.stars ? `<div class="rated">${stars(t.rating.stars)}${t.rating.comment ? ` <span>${esc(t.rating.comment)}</span>` : ""}</div>` : ""}</div>`;
}

function activity(c) {
  const driver = c.state.user.role === "conductor";
  return `<h1 class="page-title">${driver ? "Tus ganancias" : "Tus viajes"}</h1>${driver ? `<section class="card">${earningsCard(c)}<p class="muted">Importes netos después de comisiones. El efectivo lo cobras tú; los viajes con tarjeta se te pagan en la liquidación.</p></section>` : ""}<section class="card">${
    !c.history
      ? '<p class="muted">Cargando…</p>'
      : c.history.map((t) => historyItem(c, t)).join("") ||
        `<div class="empty">${icon("clock")}<p>Aquí aparecerán tus viajes.</p></div>`
  }</section>`;
}

/* ───────── Seguridad ───────── */

function security(c) {
  const driver = c.state.user.role === "conductor";
  return `<h1 class="page-title">Seguridad</h1>
  <section class="card"><h2>¿Necesitas ayuda?</h2><p>En una emergencia llama primero al 911. El botón SOS avisa a la central con tu ubicación y los datos del viaje; no sustituye a los servicios de emergencia.</p><div class="actions two"><a class="button danger-solid" href="tel:911">${icon("phone")} Llamar al 911</a><button class="danger" data-ui="sos">${icon("shield")} SOS a la central</button></div>${c.config.supportPhone ? `<a class="button full" href="tel:${esc(c.config.supportPhone)}">${icon("phone")} Central: ${esc(phoneText(c.config.supportPhone))}</a>` : ""}</section>
  <section class="card"><h2>Cada viaje, protegido</h2><ul class="tips">${(driver
    ? [
        "Inicia el viaje solo con el PIN que te da el pasajero: confirma que subió la persona correcta.",
        "Tu teléfono solo se muestra al pasajero mientras el viaje está en curso.",
        "Usa el chat o la llamada para coordinar el punto de encuentro.",
        "Si algo no está bien, libera el viaje y repórtalo a la central.",
      ]
    : [
        "Antes de subir, compara las placas y el vehículo con los que muestra la app.",
        "Da tu PIN solo al conductor y solo al abordar: sin PIN el viaje no inicia.",
        "Comparte tu viaje con alguien de confianza desde la pantalla del viaje.",
        "El precio es fijo y se muestra antes de pedir: no pagues más de lo indicado.",
      ]
  )
    .map((x) => `<li>${icon("check")}<span>${x}</span></li>`)
    .join("")}</ul></section>
  ${
    c.state.events.length
      ? `<section class="card"><h2>Tus reportes</h2>${c.state.events.map((e) => `<div class="list-item"><span class="badge ${e.resolved ? "ok" : "warn"}">${e.kind === "SOS" ? "SOS" : "Zona"} · ${e.resolved ? "Atendido" : "En revisión"}</span><p class="muted">${when(e.created)}${e.payload.zone ? ` · ${esc(e.payload.zone)}` : ""}</p></div>`).join("")}</section>`
      : ""
  }`;
}

/* ───────── Cuenta ───────── */

function account(c) {
  const u = c.state.user,
    roleName = { pasajero: "Pasajero", conductor: "Conductor", admin: "Central" }[u.role];
  return `<h1 class="page-title">Tu cuenta</h1>
  <section class="card">${personCard(u, `${esc(u.email)} · ${roleName}`)}${u.role === "conductor" ? `<p class="muted">${esc(u.vehicle)} · placas ${esc(u.plate)}. Para cambiar los datos de la unidad, comunícate con la central.</p>` : ""}
    <form id="profile">
      ${field("name", "Nombre", 'minlength="2" maxlength="60" required autocomplete="name"', u.name)}
      ${field("phone", "Teléfono celular", `type="tel" inputmode="tel" maxlength="18" autocomplete="tel" ${u.role === "admin" ? "" : 'required minlength="10"'}`, u.phone || "")}
      <button class="secondary full">Guardar cambios</button>
    </form>
  </section>
  <section class="card"><h2>Contraseña</h2>
    <form id="password">
      ${field("current", "Contraseña actual", 'type="password" required maxlength="128" autocomplete="current-password"')}
      ${field("next", "Nueva contraseña", 'type="password" required minlength="10" maxlength="128" autocomplete="new-password" placeholder="Mínimo 10 caracteres"')}
      <button class="secondary full">Cambiar contraseña</button>
    </form>
  </section>
  <section class="card"><h2>Ayuda y legal</h2>
    ${c.config.supportPhone ? `<a class="row-link" href="tel:${esc(c.config.supportPhone)}">${icon("phone")} Llamar a la central · ${esc(phoneText(c.config.supportPhone))}</a>` : ""}
    ${c.config.supportEmail ? `<a class="row-link" href="mailto:${esc(c.config.supportEmail)}">${icon("chat")} ${esc(c.config.supportEmail)}</a>` : ""}
    <a class="row-link" href="/terminos" target="_blank" rel="noopener">Términos y condiciones</a>
    <a class="row-link" href="/privacidad" target="_blank" rel="noopener">Aviso de privacidad</a>
    ${c.canNotify ? `<button class="row-link" data-ui="notify">${icon("bell")} Activar avisos en este dispositivo</button>` : ""}
    <button class="secondary full" data-ui="logout">Cerrar sesión</button>
    ${u.role === "admin" ? "" : '<button class="link danger-text full" data-ui="delete-account">Eliminar mi cuenta</button>'}
    <p class="muted center">Cerca ${esc(c.config.version)}</p>
  </section>`;
}

/* ───────── Central ───────── */

function adminTrip(c, t, open) {
  return `<div class="list-item"><div class="topline"><span class="badge ${t.status === "cancelled" ? "muted-badge" : open ? "warn" : "ok"}">${label(c, t.status)}</span><small>${when(t.created)}</small></div><p><strong>${esc(t.origin)}</strong> → ${esc(t.destinationName)}</p><p class="muted">${esc(t.passenger.name)}${t.passenger.phone ? ` · <a href="tel:${esc(t.passenger.phone)}">${esc(phoneText(t.passenger.phone))}</a>` : ""} · ${t.driver ? `${esc(t.driver.name)} (${esc(t.driver.plate)})${t.driver.phone ? ` · <a href="tel:${esc(t.driver.phone)}">${esc(phoneText(t.driver.phone))}</a>` : ""}` : "sin conductor"} · ${money(t.estimate)}${t.cancellation ? ` · ${esc(t.cancellation.reason || "cancelado por " + t.cancellation.by)}` : ""}</p>${open ? `<button class="small danger" data-admin-cancel="${t.id}">Cancelar viaje</button>` : ""}</div>`;
}

function adminHome(c) {
  const s = c.state,
    online = s.online.length,
    pending = s.stats.pending,
    alerts = s.events.filter((e) => !e.resolved).length;
  return `<h1 class="page-title">Operación</h1>
  <div class="stats"><div><small>Viajes hoy</small><strong>${s.stats.today.trips}</strong><span>${s.stats.cancelledToday} cancelados</span></div><div><small>Ventas hoy</small><strong>${money(s.stats.today.fares)}</strong><span>Comisión ${money(s.stats.today.commission)}</span></div><div><small>Reparto de comisión hoy</small><strong>${money(s.stats.today.platform)}</strong><span>Plataforma · gremio ${money(s.stats.today.gremio)}</span></div><div><small>Últimos 7 días</small><strong>${money(s.stats.week.fares)}</strong><span>${s.stats.week.trips} viajes</span></div><div><small>Conductores en línea</small><strong>${online}</strong><span>de ${s.stats.drivers} · ${s.trips.length} viaje${s.trips.length === 1 ? "" : "s"} en curso</span></div></div>
  ${pending ? `<button class="banner" data-tab="flota">${icon("users")} ${pending} conductor${pending === 1 ? "" : "es"} por aprobar</button>` : ""}
  ${s.stats.vehiclesPending ? `<button class="banner" data-tab="flota">${icon("car")} ${s.stats.vehiclesPending} unidad${s.stats.vehiclesPending === 1 ? "" : "es"} por aprobar</button>` : ""}
  ${s.stats.unpaid ? `<div class="banner alert">${icon("card")} ${s.stats.unpaid} viaje${s.stats.unpaid === 1 ? "" : "s"} con tarjeta sin pagar</div>` : ""}
  ${alerts ? `<button class="banner alert" data-tab="alertas">${icon("bell")} ${alerts} alerta${alerts === 1 ? "" : "s"} sin atender</button>` : ""}
  <div class="grid"><div>${mapSlot()}</div><div>
  <section class="card"><h2>Viajes en curso</h2>${s.trips.map((t) => adminTrip(c, t, true)).join("") || '<p class="muted">No hay viajes en curso.</p>'}</section>
  <section class="card"><h2>Viajes recientes</h2>${s.recent.slice(0, 15).map((t) => adminTrip(c, t, false)).join("") || '<p class="muted">Aún no hay viajes terminados.</p>'}
    <form id="export" class="inline"><select name="range" aria-label="Periodo del reporte"><option value="1">Hoy</option><option value="7" selected>Últimos 7 días</option><option value="30">Últimos 30 días</option><option value="0">Todo</option></select><button class="secondary">${icon("download")} Reporte CSV</button></form>
  </section></div></div>`;
}

function fleetUser(u) {
  const driver = u.role === "conductor";
  return `<div class="list-item">${personCard(u, driver ? `${esc(u.vehicle)} · ${esc(u.plate)} · ${CATEGORY[u.category] || "Básico"}` : esc(u.email))}<p class="muted">${u.phone ? `<a href="tel:${esc(u.phone)}">${esc(phoneText(u.phone))}</a>` : "Sin teléfono"}${driver ? ` · ${esc(u.email)}` : ""}</p><div class="badges">${u.blocked ? '<span class="badge warn">Suspendido</span>' : !driver ? "" : u.approved ? `<span class="badge ok">Aprobado</span>${u.online && u.location ? '<span class="badge ok">En línea</span>' : ""}` : '<span class="badge warn">Por aprobar</span>'}</div><div class="actions">${!driver || u.blocked ? "" : `<button class="small ${u.approved ? "" : "primary"}" data-approve="${u.id}" data-value="${!u.approved}">${u.approved ? "Retirar aprobación" : "Aprobar"}</button>`}<button class="small" data-block="${u.id}" data-value="${!u.blocked}">${u.blocked ? "Reactivar cuenta" : "Suspender"}</button><button class="small" data-reset="${u.id}">Código de acceso</button>${driver ? `<button class="small ${u.docs?.rejected ? "danger" : ""}" data-docs="${u.id}">Documentos ${u.docs ? `${u.docs.uploaded}/${u.docs.required}` : ""}</button>` : ""}${u.unit && u.approved && !u.unit.approved ? `<button class="small primary" data-unit="${u.unit.id}">Revisar unidad ${esc(u.unit.plate)}</button>` : ""}</div>${
    driver && !u.unit
      ? `<p class="muted">${u.request ? `Sin unidad · solicitó la ${esc(u.request.plate)} a ${esc(u.request.owner)}` : "Sin unidad asignada"}</p>`
      : driver && !u.unit.mine
        ? `<p class="muted">Maneja la unidad de ${esc(u.unit.owner || "")}</p>`
        : ""
  }${
    u.role === "propietario"
      ? `<div class="badges">${(u.vehicles || []).map((v) => `<button class="small ${v.approved ? "" : "primary"}" data-unit="${v.id}">${esc(v.plate)} · ${v.approved ? "aprobada" : "por aprobar"}</button>`).join("") || '<span class="muted">Sin unidades registradas</span>'}</div>`
      : ""
  }</div>`;
}

/** Contenido del diálogo de revisión de documentos (central). */
/** Revisión de una unidad (central). */
export function unitReview(v) {
  return `<p class="muted">${esc(v.model)} · ${CATEGORY[v.category] || "Básico"}${v.concession ? ` · concesión ${esc(v.concession)}` : ""} · propietario: ${esc(v.owner?.name || "")}${v.owner?.phone ? ` (${esc(phoneText(v.owner.phone))})` : ""}</p>
  ${docFigures(v.documents)}
  <p class="muted">Choferes: ${v.drivers.map((d) => esc(d.name)).join(", ") || "ninguno"}. Verifica que la tarjeta de circulación y la concesión correspondan a las placas, y la vigencia de la póliza.</p>`;
}

function docFigures(list) {
  return `<div class="review">${list
    .map((d) => {
      const [title] = DOC_LABEL[d.kind],
        [state, tone] = DOC_STATUS[d.status];
      return `<figure><figcaption><strong>${title}</strong> <span class="badge ${tone}">${state}</span></figcaption>${
        d.id
          ? `${d.mime === "application/pdf" ? `<button class="small" data-doc-open="${d.id}">Abrir PDF</button>` : `<img data-doc-src="${d.id}" alt="${title}">`}${d.note ? `<p class="danger-text">${esc(d.note)}</p>` : ""}${d.status !== "rejected" ? `<button class="small danger" data-doc-reject="${d.id}">Rechazar</button>` : ""}`
          : '<p class="muted">Sin subir</p>'
      }</figure>`;
    })
    .join("")}</div>`;
}

export function reviewView(r) {
  return `<p class="muted">${esc(r.user.name)} · ${esc(phoneText(r.user.phone))}</p>
  <h3>Documentos personales</h3>
  ${docFigures(r.documents)}
  ${r.shifts.length ? `<h3>Selfies de inicio de jornada</h3><div class="review shifts">${r.shifts.map((x) => `<figure><img data-doc-src="${x.id}" alt="Selfie de jornada"><figcaption class="muted">${when(x.created)}</figcaption></figure>`).join("")}</div>` : ""}
  ${r.vehicle ? `<h3>Unidad ${esc(r.vehicle.plate)} <span class="badge ${r.vehicle.approved ? "ok" : "warn"}">${r.vehicle.approved ? "Aprobada" : "Por aprobar"}</span></h3>${r.vehicle.mine ? "" : `<p class="muted">Propietario: ${esc(r.vehicle.owner?.name || "")}</p>`}${docFigures(r.vehicle.documents)}` : `<p class="notice">Sin unidad asignada${r.request ? `: solicitó la ${esc(r.request.plate)}` : ""}. Puedes aprobar sus documentos; podrá trabajar cuando tenga una unidad aprobada.</p>`}
  <p class="muted">Compara la selfie con la foto de la INE y verifica la vigencia de la licencia, el tarjetón y los documentos de la unidad antes de aprobar.</p>`;
}

function fleet(c) {
  const f = c.fleet,
    s = c.state,
    tab = (id, text) =>
      `<button type="button" data-fleet="${id}" class="${f.view === id ? "active" : ""}">${text}</button>`;
  let body;
  if (f.view === "saldos")
    body = !f.balances
      ? '<p class="muted">Cargando…</p>'
      : `<p class="muted">Saldo a favor: la plataforma debe al conductor sus viajes cobrados con tarjeta. Saldo en contra: el conductor debe comisión de viajes en efectivo. Al liquidar se registra el pago y el saldo queda en cero.</p>${
          f.balances
            .map(
              (b) =>
                `<div class="list-item"><div class="fare-row plain"><span><strong>${esc(b.name)}</strong> · ${esc(b.plate)}${b.phone ? ` · <a href="tel:${esc(b.phone)}">${esc(phoneText(b.phone))}</a>` : ""}</span><strong class="${b.balance > 0 ? "" : "danger-text"}">${b.balance > 0 ? "A pagarle " : "Debe "}${money(Math.abs(b.balance))}</strong></div><button class="small" data-settle="${b.id}" data-amount="${b.balance}" data-name="${esc(b.name)}">Registrar liquidación</button></div>`,
            )
            .join("") || '<p class="muted">No hay saldos pendientes.</p>'
        }`;
  else {
    const d = f.data,
      driver = f.view === "conductor";
    body = `<form id="fleet-search" class="inline"><input name="q" value="${esc(f.q)}" placeholder="${driver ? "Nombre, placas, teléfono o correo" : "Nombre, teléfono o correo"}" aria-label="Buscar" maxlength="60" autocomplete="off"><button class="primary" aria-label="Buscar">${icon("search")}</button></form>
    ${driver ? `<div class="chips">${[["", "Todos"], ["pending", `Por aprobar (${s.stats.pending})`], ["online", "En línea"], ["blocked", "Suspendidos"]].map(([id, text]) => `<button type="button" data-fleet-filter="${id}" class="small ${f.filter === id ? "primary" : ""}">${text}</button>`).join("")}</div>` : ""}
    ${
      !d
        ? '<p class="muted">Cargando…</p>'
        : `<p class="muted">${d.total} resultado${d.total === 1 ? "" : "s"}${d.total > 30 ? ` · mostrando ${d.offset + 1}–${d.offset + d.items.length}` : ""}</p>${d.items.map(fleetUser).join("") || '<p class="muted">Sin resultados.</p>'}
           <div class="actions two">${d.offset > 0 ? `<button data-fleet-page="${d.offset - 30}">Anteriores</button>` : ""}${d.offset + 30 < d.total ? `<button data-fleet-page="${d.offset + 30}">Siguientes</button>` : ""}</div>`
    }`;
  }
  return `<h1 class="page-title">Flota y usuarios</h1>
  <div class="segmented" role="group" aria-label="Sección">${tab("conductor", `Choferes (${s.stats.drivers})`)}${tab("propietario", `Propietarios (${s.stats.owners})`)}${tab("pasajero", `Pasajeros (${s.stats.passengers})`)}${s.user.operator ? "" : tab("saldos", "Saldos")}</div>
  <section class="card narrow-card">${body}</section>`;
}

const TARIFF_FIELDS = [
  ["base", "Banderazo ($)", "0.5"],
  ["includedKm", "Kilómetros incluidos", "0.1"],
  ["perKm", "Por km adicional ($)", "0.5"],
  ["perMinute", "Por minuto de viaje ($)", "0.1"],
  ["minimum", "Tarifa mínima ($)", "0.5"],
  ["nightPct", "Recargo nocturno (%)", "1"],
  ["nightStart", "Noche: desde (hora 0–23)", "1"],
  ["nightEnd", "Noche: hasta (hora 0–23)", "1"],
  ["cancelFee", "Cargo por cancelación tardía ($)", "0.5"],
  ["cancelGraceSeconds", "Cancelación gratis tras asignar (s)", "1"],
  ["noShowSeconds", "Espera antes de «no llegó» (s)", "1"],
  ["commissionPct", "Comisión de la plataforma (% por viaje)", "0.5"],
  ["commissionFixed", "Comisión de la plataforma ($ fijos por viaje)", "0.5"],
  ["gremioSharePct", "Parte de la comisión para el gremio (%)", "1"],
  ["cardFeePct", "Pasarela con tarjeta (% con IVA)", "0.01"],
  ["cardFeeFixed", "Pasarela con tarjeta ($ fijos con IVA)", "0.01"],
  ["searchRadiusKm", "Radio de búsqueda de conductores (km)", "0.5"],
  ["requestTimeoutSeconds", "Búsqueda máxima de conductor (s)", "1"],
  ["offerSeconds", "Vigencia de cada oferta (s)", "1"],
  ["shiftSelfieHours", "Selfie para iniciar jornada cada (horas, 0 = no)", "1"],
  ["roadFactor", "Factor de calles sobre línea recta", "0.05"],
];

function faresSection(c) {
  const list = c.fares,
    located = list ? list.filter((p) => p.lat != null) : [],
    missing = list ? list.filter((p) => p.lat == null) : [];
  return `<section class="card"><h2>Tabulador oficial</h2>
    <p class="muted">Pega la matriz del tabulador vigente (Anexo Único de Movilidad): primera fila con «ORIGEN» y los destinos; después una fila por origen con sus tarifas. Puedes copiarla de Excel. Cuando la recogida y el destino caen en puntos del tabulador se cobra esa tarifa (con el recargo nocturno); fuera de ellos se usa la fórmula de banderazo y km.</p>
    <form id="fares-import"><label>Matriz del tabulador<textarea name="text" rows="5" placeholder="ORIGEN,CENTRO (RELOJ MONUMENTAL),CENTRAL DE AUTOBUSES,…&#10;20 DE NOVIEMBRE,49,53,…"></textarea></label><button class="secondary full">Importar tabulador</button></form>
    ${
      !list
        ? '<p class="muted">Cargando puntos…</p>'
        : list.length
          ? `<p class="muted"><strong>${list.length}</strong> puntos · ${located.length} ubicados en el mapa · ${missing.length} sin ubicar</p>
    ${missing.length ? `<button class="primary full" data-ui="fares-geocode">Ubicar automáticamente los ${missing.length} puntos faltantes</button><p class="muted">Se buscan por nombre; revisa en el mapa los que queden mal ubicados.</p>` : ""}
    <form id="fares-locate"><label>Ubicaciones exactas (nombre,latitud,longitud,radio en m)<textarea name="text" rows="3" placeholder="20 DE NOVIEMBRE,20.1234,-98.7456,600"></textarea></label><button class="secondary full">Guardar ubicaciones</button></form>
    <details class="add-unit"><summary>Ver puntos (${list.length})</summary><div class="places-list">${list
      .map(
        (p) =>
          `<div class="fare-row plain"><span>${esc(p.name)}<br><small>${p.lat == null ? "Sin ubicar" : `${p.lat.toFixed(4)}, ${p.lng.toFixed(4)} · ${p.radius} m${p.source === "auto" ? " · automático, revisar" : ""}`}</small></span><button class="small ${c.ui.placePick === p.id ? "primary" : ""}" data-place-pick="${p.id}">${c.ui.placePick === p.id ? "Toca el mapa" : "Ubicar en mapa"}</button></div>`,
      )
      .join("")}</div></details>
    <button class="link danger-text full" data-ui="fares-clear">Borrar tabulador</button>`
          : '<p class="muted">Aún no hay tabulador cargado: se cobra con la fórmula de banderazo y km.</p>'
    }
  </section>`;
}

function settings(c) {
  const s = c.state;
  return `<h1 class="page-title">Ajustes</h1>
  ${faresSection(c)}
  <section class="card"><h2>Operadores de la central</h2><p class="muted">Cuentas para el personal que atiende la operación: monitorean viajes, aprueban conductores, revisan documentos y atienden alertas. No pueden cambiar tarifas, reglas ni liquidaciones.</p>
    <form id="staff" class="form-grid">${field("name", "Nombre", 'required minlength="2" maxlength="60"')}${field("email", "Correo", 'type="email" required')}${field("phone", "Teléfono", 'type="tel" maxlength="18"')}${field("password", "Contraseña inicial", 'type="password" required minlength="10" maxlength="128" autocomplete="new-password"')}<button class="secondary full">Crear operador</button></form>
  </section>
  <div class="grid"><section class="card"><h2>Tarifas y reglas del servicio</h2><p class="muted">Se aplican a los viajes que se pidan a partir de ahora. Verifica que coincidan con la tarifa autorizada.</p>
    <form id="tariff" class="form-grid">${TARIFF_FIELDS.map(([name, text, step]) => field(name, text, `type="number" step="${step}" inputmode="decimal" required`, s.tariff[name])).join("")}<button class="primary full">Guardar tarifas</button></form>
  </section>
  <div><section class="card"><h2>Zonas de servicio</h2><p class="muted">Una zona de cobertura permite recogidas; una restringida las bloquea. No afectan viajes ya iniciados.</p>
    ${s.zones.map((z) => `<div class="list-item"><strong>${esc(z.name)}</strong><p class="muted">${z.purpose === "coverage" ? "Cobertura" : "Restringida"} · ${z.shape === "circle" ? `círculo de ${z.radius} m` : `polígono de ${z.vertices.length} puntos`}</p><button class="small danger" data-zone-delete="${esc(z.id)}">Eliminar</button></div>`).join("")}
    ${mapSlot()}
    <form id="zone">
      ${field("name", "Nombre de la zona", 'required maxlength="80"')}
      <div class="row"><label>Uso<select name="purpose"><option value="coverage">Cobertura</option><option value="restricted">Restringida</option></select></label><label>Forma<select name="shape" data-ui-change="zone-shape"><option value="circle" ${c.ui.zoneShape === "circle" ? "selected" : ""}>Círculo</option><option value="polygon" ${c.ui.zoneShape === "polygon" ? "selected" : ""}>Polígono</option></select></label></div>
      ${
        c.ui.zoneShape === "circle"
          ? `<label>Radio (metros)<input name="radius" type="number" min="100" max="50000" value="3000" required></label><p class="muted" id="draw-hint">${c.draw.length ? "Centro marcado en el mapa." : "Toca el mapa para marcar el centro."}</p>`
          : `<p class="muted" id="draw-hint">${c.draw.length} puntos marcados. Toca el mapa para agregar vértices (mínimo 3).</p>`
      }
      <div class="actions two"><button type="button" data-ui="draw-clear">Borrar puntos</button><button class="primary">Guardar zona</button></div>
    </form></section>
  <section class="card"><h2>Reglas de GPS</h2>
    <form id="policy"><label class="check"><input name="enforcePickup" type="checkbox" ${s.policy.enforcePickup ? "checked" : ""}><span>Bloquear recogidas fuera de cobertura o en zona restringida</span></label>
      ${field("graceSeconds", "Confirmar salida de zona después de (s)", 'type="number" min="10" max="120" required', s.policy.graceSeconds)}
      ${field("maxAccuracy", "Precisión máxima aceptada (m)", 'type="number" min="5" max="100" required', s.policy.maxAccuracy)}
      ${field("margin", "Margen del borde (m)", 'type="number" min="5" max="100" required', s.policy.margin)}
      <button class="secondary full">Guardar reglas</button></form></section></div></div>`;
}

function alerts(c) {
  return `<h1 class="page-title">Alertas</h1><section class="card">${
    c.state.events
      .map((e) => {
        const p = e.payload,
          sos = e.kind === "SOS";
        return `<div class="list-item ${sos && !e.resolved ? "sos" : ""}"><div class="topline"><span class="badge ${e.resolved ? "ok" : "warn"}">${sos ? "SOS" : "Zona"} · ${e.resolved ? "Atendida" : "Pendiente"}</span><small>${when(e.created)}</small></div><p><strong>${esc(e.ownerName || "Usuario")}</strong> · ${esc(e.ownerRole || "")}${e.ownerPhone ? ` · <a href="tel:${esc(e.ownerPhone)}">${esc(phoneText(e.ownerPhone))}</a>` : ""}</p><p class="muted">${sos ? (p.tripId ? "Durante un viaje" : "Sin viaje en curso") : `${p.inside ? "Entró a" : "Salió de"} ${esc(p.zone)}`}${p.location ? ` · <a target="_blank" rel="noopener" href="https://www.google.com/maps?q=${p.location.lat},${p.location.lng}">ver ubicación</a>` : " · sin ubicación"}</p>${e.resolved ? "" : `<button class="small" data-resolve="${e.id}">Marcar atendida</button>`}</div>`;
      })
      .join("") ||
    `<div class="empty">${icon("bell")}<p>Sin alertas.</p></div>`
  }</section>`;
}

/* ───────── Composición ───────── */

export function mainView(c) {
  const role = c.state.user.role;
  if (role === "propietario" && c.state.user.phoneVerified && c.tab === "inicio")
    return ownerPanel(c);
  if (!c.state.user.phoneVerified && c.tab !== "cuenta") return verifyPhone(c);
  if (c.tab === "actividad") return activity(c);
  if (c.tab === "seguridad") return security(c);
  if (c.tab === "cuenta")
    return (
      account(c) +
      (role === "conductor" && c.state.owned?.vehicles.length > 0
        ? ownerPanel(c, true)
        : "")
    );
  if (role === "admin") {
    if (c.tab === "flota") return fleet(c);
    if (c.tab === "ajustes" && !c.state.user.operator) return settings(c);
    if (c.tab === "alertas") return alerts(c);
    return adminHome(c);
  }
  return role === "conductor" ? driverHome(c) : passengerHome(c);
}

export function navigation(c) {
  const alertsPending =
    c.state.user.role === "admin" &&
    c.state.events.some((e) => !e.resolved);
  return TABS[c.state.user.role]
    .filter((t) => !(t[3] === "owner" && c.state.user.operator))
    .map(
      ([id, text, name]) =>
        `<button data-tab="${id}" class="${c.tab === id ? "active" : ""}" ${c.tab === id ? 'aria-current="page"' : ""}>${icon(name)}<span>${text}</span>${id === "alertas" && alertsPending ? '<i class="dot-alert"></i>' : ""}</button>`,
    )
    .join("");
}
