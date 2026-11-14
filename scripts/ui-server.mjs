// Servidor efímero para la prueba de interfaz: base en memoria, cuenta de
// central de prueba y un geocodificador simulado (sin llamadas externas).
import http from "node:http";
import { createApp } from "../server.mjs";

const geocoder = http.createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");
  res.end(
    JSON.stringify(
      req.url.startsWith("/search")
        ? [
            {
              lat: "20.1267",
              lon: "-98.7325",
              name: "Reloj Monumental",
              display_name: "Reloj Monumental, Centro, Pachuca",
              address: { road: "Plaza Independencia", suburb: "Centro" },
            },
          ]
        : {
            display_name: "Av. Juárez 10, Centro",
            address: { road: "Av. Juárez", house_number: "10" },
          },
    ),
  );
});
await new Promise((r) => geocoder.listen(0, "127.0.0.1", r));

const app = createApp({
  env: {
    GEOCODER_URL: `http://127.0.0.1:${geocoder.address().port}`,
    MAP_TILE_URL: process.env.MAP_TILE_URL ?? "",
    SUPPORT_PHONE: "7710000000",
    PAYMENTS_DEMO: "1", // pagos con tarjeta simulados
    VERIFY_DEMO: "1", // código de WhatsApp mostrado en pantalla
  },
});
app.store.register(
  {
    role: "admin",
    email: "central@example.test",
    name: "Central piloto",
    password: "fixture-password-123",
  },
  true,
);
// Sin recargo nocturno, para que el precio no dependa de la hora de la prueba.
const central = app.store.login({
  email: "central@example.test",
  password: "fixture-password-123",
}).user;
app.store.command(central.id, "tariff", {
  ...app.store.snapshot(central.id).tariff,
  nightPct: 0,
  commissionPct: 10,
});
console.log((await app.listen()).port);
process.on("SIGTERM", async () => {
  geocoder.close();
  await app.close();
  process.exit();
});
