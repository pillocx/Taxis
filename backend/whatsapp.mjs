// Envío de códigos de verificación por WhatsApp (API de WhatsApp Cloud, Meta).
// Requiere una plantilla de categoría «Autenticación» aprobada en el
// administrador de WhatsApp, con el código como parámetro y botón de copiar.
const TIMEOUT_MS = 10000;

export function whatsapp({
  token = "",
  phoneNumberId = "",
  template = "codigo_verificacion",
  language = "es_MX",
  apiUrl = "https://graph.facebook.com/v21.0",
  countryCode = "52",
  demo = false,
  fetchImpl = fetch,
} = {}) {
  const mode = token && phoneNumberId ? "live" : demo ? "demo" : "";
  return {
    mode,
    /** Envía el código; lanza un error si WhatsApp lo rechaza. */
    async sendCode(phone, code) {
      if (mode !== "live") return;
      const to = phone.length === 10 ? countryCode + phone : phone;
      const r = await fetchImpl(`${apiUrl}/${phoneNumberId}/messages`, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to,
          type: "template",
          template: {
            name: template,
            language: { code: language },
            components: [
              { type: "body", parameters: [{ type: "text", text: code }] },
              {
                type: "button",
                sub_type: "url",
                index: "0",
                parameters: [{ type: "text", text: code }],
              },
            ],
          },
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!r.ok) throw new Error("WhatsApp: HTTP " + r.status);
    },
  };
}
