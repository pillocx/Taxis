// Tarifa configurable por la central. Importes en pesos mexicanos.
// Los valores iniciales siguen el tabulador de la Zona Metropolitana de
// Pachuca: banderazo de $45 hasta 4 km, $4 por km adicional y 20 % más de
// 00:01 a 04:59. La central debe confirmar que siguen vigentes.
import { fail } from "./geo.mjs";

export const defaultTariff = {
  base: 45, // banderazo
  includedKm: 4, // kilómetros cubiertos por el banderazo
  perKm: 4, // por kilómetro adicional
  perMinute: 0, // por minuto estimado de viaje
  minimum: 45, // tarifa mínima
  nightStart: 0, // hora local de inicio del recargo nocturno
  nightEnd: 5, // hora local de fin (tabulador: 00:01 a 04:59)
  nightPct: 20, // recargo nocturno en %
  cancelFee: 45, // cargo por cancelación tardía o pasajero ausente
  cancelGraceSeconds: 120, // cancelación gratis tras la asignación
  noShowSeconds: 300, // espera antes de reportar pasajero ausente
  roadFactor: 1.3, // distancia recta → calles, sin servicio de rutas
  commissionPct: 0, // comisión de la plataforma: porcentaje de cada viaje
  commissionFixed: 0, // comisión de la plataforma: pesos fijos por viaje
  gremioSharePct: 0, // parte de la comisión que corresponde al gremio
  // Costo de Mercado Pago con acreditación inmediata: 3.49 % + $4, más IVA.
  cardFeePct: 4.05,
  cardFeeFixed: 4.64,
  searchRadiusKm: 6, // radio para ofrecer viajes a conductores
  requestTimeoutSeconds: 300, // búsqueda máxima de conductor
  offerSeconds: 45, // vigencia de cada oferta
  shiftSelfieHours: 12, // selfie para iniciar jornada (0 = no se pide)
};

const ranges = {
  base: [0, 1000],
  includedKm: [0, 50],
  perKm: [0, 500],
  perMinute: [0, 100],
  minimum: [0, 1000],
  nightStart: [0, 23],
  nightEnd: [0, 23],
  nightPct: [0, 200],
  cancelFee: [0, 1000],
  cancelGraceSeconds: [0, 900],
  noShowSeconds: [60, 1800],
  roadFactor: [1, 2.5],
  commissionPct: [0, 50],
  commissionFixed: [0, 100],
  gremioSharePct: [0, 100],
  cardFeePct: [0, 15],
  cardFeeFixed: [0, 20],
  searchRadiusKm: [0.5, 50],
  requestTimeoutSeconds: [60, 1800],
  offerSeconds: [15, 120],
  shiftSelfieHours: [0, 72],
};

export function validateTariff(d) {
  const t = {};
  for (const [key, [min, max]] of Object.entries(ranges)) {
    const value = Number(d?.[key]);
    if (!Number.isFinite(value) || value < min || value > max)
      throw fail(400, `Tarifa: «${key}» debe estar entre ${min} y ${max}`);
    t[key] = value;
  }
  t.nightStart = Math.floor(t.nightStart);
  t.nightEnd = Math.floor(t.nightEnd);
  return t;
}

export function localHour(at, timeZone) {
  return Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "numeric",
      hourCycle: "h23",
    }).format(new Date(at)),
  );
}

/** Inicio del día local en milisegundos. */
export function dayStart(at, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    })
      .formatToParts(new Date(at))
      .map((p) => [p.type, Number(p.value)]),
  );
  return (
    at -
    (parts.hour * 3600 + parts.minute * 60 + parts.second) * 1000 -
    (at % 1000)
  );
}

export function isNight(tariff, hour) {
  const { nightStart: a, nightEnd: b } = tariff;
  if (a === b) return false;
  return a < b ? hour >= a && hour < b : hour >= a || hour < b;
}

/** Precio fijo que se muestra al pasajero antes de pedir. */
export function quote(tariff, meters, seconds, at, timeZone) {
  const km = meters / 1000,
    minutes = seconds / 60,
    night = tariff.nightPct > 0 && isNight(tariff, localHour(at, timeZone));
  let amount =
    tariff.base +
    // Kilómetros adicionales enteros, como en el tabulador ($45, $49, $53…).
    Math.round(Math.max(0, km - tariff.includedKm)) * tariff.perKm +
    minutes * tariff.perMinute;
  if (night) amount *= 1 + tariff.nightPct / 100;
  amount = Math.max(tariff.minimum, Math.round(amount));
  return {
    amount,
    km: Math.round(km * 10) / 10,
    minutes: Math.max(1, Math.round(minutes)),
    night,
  };
}
