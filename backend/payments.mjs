// Cobro con tarjeta mediante Mercado Pago (Checkout Pro).
// El pasajero paga en la página segura de la pasarela: la app nunca ve ni
// guarda datos de tarjetas. Un pago solo se da por bueno después de
// consultarlo directamente a la pasarela, nunca por lo que diga el aviso.
const TIMEOUT_MS = 10000;

export function payments({
  accessToken = "",
  apiUrl = "https://api.mercadopago.com",
  publicOrigin = "",
  demo = false,
  fetchImpl = fetch,
} = {}) {
  const mode = accessToken ? "live" : demo ? "demo" : "";
  const origin = publicOrigin.startsWith("https://")
    ? publicOrigin.replace(/\/+$/, "")
    : "";

  async function call(path, { method = "GET", body, key } = {}) {
    const r = await fetchImpl(apiUrl + path, {
      method,
      headers: {
        Authorization: "Bearer " + accessToken,
        "Content-Type": "application/json",
        ...(key ? { "X-Idempotency-Key": key } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!r.ok) throw new Error("Pasarela de pago: HTTP " + r.status);
    return r.json();
  }
  const normalize = (p) =>
    p
      ? {
          id: String(p.id),
          approved: p.status === "approved" && p.currency_id === "MXN",
          tripId: String(p.external_reference || ""),
          amount: Number(p.transaction_amount),
        }
      : null;

  return {
    mode,
    /** Crea la página de pago de un viaje y devuelve su URL. */
    async createCheckout({ tripId, amount, title }) {
      const r = await call("/checkout/preferences", {
        method: "POST",
        key: "viaje-" + tripId,
        body: {
          items: [
            {
              id: tripId,
              title,
              quantity: 1,
              unit_price: amount,
              currency_id: "MXN",
            },
          ],
          external_reference: tripId,
          statement_descriptor: "CERCA TAXI",
          ...(origin
            ? {
                back_urls: {
                  success: origin + "/pago",
                  pending: origin + "/pago",
                  failure: origin + "/pago",
                },
                auto_return: "approved",
                notification_url: origin + "/api/payments/webhook",
              }
            : {}),
        },
      });
      if (!r.id || !r.init_point)
        throw new Error("Pasarela de pago: respuesta incompleta");
      return { id: String(r.id), url: r.init_point, created: Date.now() };
    },
    /** Consulta un pago por su identificador. */
    async payment(id) {
      if (!/^\d{1,30}$/.test(String(id))) return null;
      return normalize(await call("/v1/payments/" + id));
    },
    /** Busca un pago aprobado de un viaje (por si el aviso no llegó). */
    async findApproved(tripId) {
      const r = await call(
        "/v1/payments/search?status=approved&external_reference=" +
          encodeURIComponent(tripId),
      );
      return (r.results || []).map(normalize).find((p) => p.approved) || null;
    },
  };
}
