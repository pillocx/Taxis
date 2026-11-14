// Utilidades de interfaz sin estado de negocio.
export const $ = (s, root = document) => root.querySelector(s);
export const esc = (x) =>
  String(x ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export const money = (x) =>
  new Intl.NumberFormat("es-MX", {
    style: "currency",
    currency: "MXN",
    maximumFractionDigits: Number.isInteger(x || 0) ? 0 : 2,
  }).format(x || 0);
export const when = (ms) =>
  ms
    ? new Date(ms).toLocaleString("es-MX", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";
export const clockTime = (ms) =>
  new Date(ms).toLocaleTimeString("es-MX", {
    hour: "2-digit",
    minute: "2-digit",
  });
export const km = (meters) =>
  meters < 950
    ? Math.max(50, Math.round(meters / 50) * 50) + " m"
    : (meters / 1000).toFixed(1) + " km";
export const phoneText = (p) =>
  p && p.length === 10 ? p.replace(/(\d{3})(\d{3})(\d{4})/, "$1 $2 $3") : p || "";

const PATHS = {
  home: '<path d="M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>',
  pin: '<path d="M12 21s7-6.2 7-11.5a7 7 0 0 0-14 0C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
  phone:
    '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a1 1 0 0 1-1 1A16 16 0 0 1 4 5a1 1 0 0 1 1-1z"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  share:
    '<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.3 10.8l7.4-3.6M8.3 13.2l7.4 3.6"/>',
  nav: '<path d="M3 11l18-8-8 18-2-8z"/>',
  star: '<path d="M12 3l2.7 5.6 6.1.8-4.5 4.3 1.1 6.1L12 16.9 6.6 19.8l1.1-6.1L3.2 9.4l6.1-.8z"/>',
  car: '<path d="M5 11l1.5-4.5A2 2 0 0 1 8.4 5h7.2a2 2 0 0 1 1.9 1.5L19 11M4 17v-5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v5h-2M6 17H4M9 17h6"/><circle cx="7.5" cy="17" r="1.5"/><circle cx="16.5" cy="17" r="1.5"/>',
  gear: '<path d="M4 6h8M18 6h2M4 12h2M12 12h8M4 18h10M20 18h0"/><circle cx="15" cy="6" r="2.5"/><circle cx="9" cy="12" r="2.5"/><circle cx="17" cy="18" r="2.5"/>',
  bell: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 21a2 2 0 0 0 4 0"/>',
  users:
    '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.5 3-5.5 6.5-5.5s6.5 2 6.5 5.5M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.8c2 .7 3.5 2.3 3.5 5.2"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M16 16l4 4"/>',
  gps: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="8"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2"/>',
  cash: '<path d="M3 7h18v10H3z"/><circle cx="12" cy="12" r="2.5"/><path d="M6 10v4M18 10v4"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  card: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M3 10h18M7 15h3"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
};
export const icon = (name, filled = false) =>
  `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="${filled ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${PATHS[name] || ""}</svg>`;
export const stars = (n) =>
  `<span class="stars" aria-label="${n} de 5 estrellas">${icon("star", true).repeat(n)}</span>`;

export function toast(text) {
  const node = $("#toast");
  node.textContent = text;
  node.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.classList.remove("show"), 4500);
}

/**
 * Diálogo propio en lugar de confirm()/prompt().
 * Devuelve false al cancelar; true, o el texto capturado, al confirmar.
 */
export function ask({
  title,
  body = "",
  html = "",
  confirm = "Confirmar",
  cancel = "Volver",
  danger = false,
  input = null,
}) {
  const dialog = $("#dialog");
  dialog.innerHTML = `<h2>${esc(title)}</h2>${body ? `<p>${esc(body)}</p>` : ""}${html}${
    input
      ? `<label>${esc(input.label)}<input id="dialog-input" type="${input.type || "text"}" autocomplete="${input.autocomplete || "off"}" maxlength="128"></label>`
      : ""
  }<div class="dialog-actions">${cancel ? `<button type="button" data-dialog="cancel">${esc(cancel)}</button>` : ""}<button type="button" class="${danger ? "danger-solid" : "primary"}" data-dialog="ok">${esc(confirm)}</button></div>`;
  return new Promise((resolve) => {
    const done = (value) => {
      dialog.onclick = dialog.oncancel = dialog.onkeydown = null;
      if (dialog.open) dialog.close();
      resolve(value);
    };
    const accept = () => done(input ? $("#dialog-input").value || false : true);
    dialog.onclick = (e) => {
      const b = e.target.closest("[data-dialog]");
      if (b) b.dataset.dialog === "ok" ? accept() : done(false);
      else if (e.target === dialog) done(false);
    };
    dialog.onkeydown = (e) => {
      if (e.key === "Enter" && e.target.id === "dialog-input") accept();
    };
    dialog.oncancel = (e) => {
      e.preventDefault();
      done(false);
    };
    dialog.showModal();
    (input ? $("#dialog-input") : $("[data-dialog=ok]", dialog)).focus();
  });
}

let audio;
/** Aviso sonoro y vibración; requiere un gesto previo del usuario. */
export function alertUser(strong = false) {
  try {
    navigator.vibrate?.(strong ? [250, 120, 250, 120, 250] : 200);
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    const beeps = strong ? 3 : 1;
    for (let i = 0; i < beeps; i++) {
      const osc = audio.createOscillator(),
        gain = audio.createGain(),
        at = audio.currentTime + i * 0.28;
      osc.frequency.value = strong ? 880 : 660;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.25, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.22);
      osc.connect(gain).connect(audio.destination);
      osc.start(at);
      osc.stop(at + 0.24);
    }
  } catch {}
}

/** Notificación del sistema cuando la app no está a la vista. */
export function systemNotice(title, body) {
  try {
    if (document.hidden && window.Notification?.permission === "granted")
      new Notification(title, { body, icon: "/icon-192.png", tag: "cerca" });
  } catch {}
}

/** Reduce una foto a máximo 1600 px en JPEG; los PDF pasan sin cambios. */
export async function shrink(file, max = 1600) {
  if (file.type === "application/pdf") return file;
  if (!file.type.startsWith("image/")) throw Error("Elige una foto o un PDF");
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw Error("No pudimos leer la imagen. Intenta con otra foto.");
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height)),
    canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.85));
}

/**
 * Toma una selfie con la cámara frontal en vivo (no desde la galería).
 * Devuelve un Blob JPEG o null si la persona cancela.
 */
export function captureSelfie(title = "Tómate una selfie") {
  const dialog = $("#dialog");
  dialog.innerHTML = `<h2>${esc(title)}</h2><p class="muted">Mira de frente a la cámara, con buena luz y sin lentes oscuros ni gorra.</p><div class="camera"><video playsinline autoplay muted></video><div class="face-guide"></div></div><p class="form-error" id="camera-error"></p><div class="dialog-actions"><button type="button" data-cam="cancel">Cancelar</button><button type="button" class="primary" data-cam="shot" disabled>Tomar foto</button></div>`;
  const video = $("video", dialog),
    shot = $("[data-cam=shot]", dialog);
  let stream = null;
  return new Promise((resolve) => {
    const done = (value) => {
      stream?.getTracks().forEach((t) => t.stop());
      dialog.onclick = dialog.oncancel = null;
      if (dialog.open) dialog.close();
      resolve(value);
    };
    dialog.oncancel = (e) => {
      e.preventDefault();
      done(null);
    };
    dialog.onclick = (e) => {
      const b = e.target.closest("[data-cam]");
      if (!b) return;
      if (b.dataset.cam === "cancel") return done(null);
      const canvas = document.createElement("canvas"),
        side = Math.min(video.videoWidth, video.videoHeight, 1080);
      canvas.width = canvas.height = side;
      canvas
        .getContext("2d")
        .drawImage(
          video,
          (video.videoWidth - side) / 2,
          (video.videoHeight - side) / 2,
          side,
          side,
          0,
          0,
          side,
          side,
        );
      canvas.toBlob((blob) => done(blob), "image/jpeg", 0.88);
    };
    dialog.showModal();
    if (!navigator.mediaDevices?.getUserMedia) {
      $("#camera-error").textContent =
        "Tu dispositivo no permite usar la cámara desde la app.";
      return;
    }
    navigator.mediaDevices
      .getUserMedia({
        video: { facingMode: "user", width: { ideal: 1280 } },
        audio: false,
      })
      .then((s) => {
        stream = s;
        video.srcObject = s;
        video.onloadedmetadata = () => (shot.disabled = false);
      })
      .catch(() => {
        $("#camera-error").textContent =
          "Activa el permiso de cámara para tomar la selfie.";
      });
  });
}
