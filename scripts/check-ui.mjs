// Prueba de interfaz de punta a punta en tres navegadores móviles
// (pasajero, conductor y central) contra un servidor real en memoria.
// Requiere Playwright con Chromium:  node scripts/check-ui.mjs [carpeta-capturas]
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { once } from "node:events";
import assert from "node:assert/strict";

const { chromium } = createRequire(import.meta.url)("playwright");
const shots = process.argv[2];
const server = spawn("node", ["scripts/ui-server.mjs"], {
  cwd: new URL("..", import.meta.url),
  stdio: ["ignore", "pipe", "inherit"],
});
const [line] = await once(server.stdout, "data");
const base = "http://127.0.0.1:" + String(line).trim();
const browser = await chromium.launch();
const errors = [];
const password = "fixture-password-123";

async function open(path, width = 390) {
  const context = await browser.newContext({
    viewport: { width, height: 844 },
    geolocation: { latitude: 20.12, longitude: -98.74, accuracy: 8 },
    permissions: ["geolocation"],
    serviceWorkers: "block",
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(`${path}: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource/.test(m.text()))
      errors.push(`${path}: ${m.text()}`);
  });
  await page.goto(base + path);
  return page;
}
async function register(page, role) {
  await page.click("[data-auth=register]");
  await page.fill("[name=name]", role === "conductor" ? "Daniel Ortiz" : "Ana López");
  await page.fill("[name=phone]", role === "conductor" ? "7711112222" : "7713334444");
  if (role === "conductor") {
    await page.fill("[name=plate]", "a-123-bcd");
    await page.fill("[name=vehicle]", "Nissan Versa blanco 2022");
  }
  await page.fill("[name=email]", role + "@example.test");
  await page.fill("[name=password]", password);
  await page.check("[name=accept]");
  await page.click("#auth button.primary");
  await page.waitForSelector("#tabs button");
}
const shot = async (page, name) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
};
const noOverflow = async (page, name) =>
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    "desbordamiento horizontal en " + name,
  );

try {
  const guest = await open("/pasajero");
  await shot(guest, "01-acceso");
  await guest.click("[data-auth=register]");
  await shot(guest, "02-registro");
  await guest.context().close();

  const driver = await open("/conductor");
  await register(driver, "conductor");
  await driver.waitForSelector("text=Estamos revisando tus datos");
  await shot(driver, "03-conductor-en-revision");

  const passenger = await open("/pasajero");
  await register(passenger, "pasajero");
  await passenger.waitForSelector("[data-search=pickup]");
  await passenger.waitForSelector(".leaflet-container");

  const admin = await open("/central", 1200);
  await admin.fill("[name=email]", "central@example.test");
  await admin.fill("[name=password]", password);
  await admin.click("#auth button.primary");
  await admin.waitForSelector("#tabs button");
  await admin.click("[data-tab=flota]");
  await admin.click("[data-approve]");
  await admin.waitForSelector("text=Retirar aprobación");
  await shot(admin, "04-central-flota");

  // Conductor aprobado: se conecta y comparte GPS.
  await driver.waitForSelector("[data-ui=online]");
  await driver.click("[data-ui=online]");
  await driver.waitForSelector("text=Buscando viajes cerca de ti");
  await driver.waitForSelector("text=GPS activo");
  await shot(driver, "05-conductor-en-linea");

  // Pasajero: GPS para la recogida, búsqueda para el destino, precio fijo.
  await passenger.click("[data-ui=gps-pickup]");
  await passenger.waitForFunction(
    () => document.querySelector("[data-search=pickup] input").value === "Av. Juárez 10",
  );
  await passenger.fill("[data-search=destination] input", "reloj");
  await passenger.press("[data-search=destination] input", "Enter");
  await passenger.click("[data-result]");
  await passenger.waitForSelector("#quote .price");
  assert.equal((await passenger.textContent("#quote .price")).trim(), "$45");
  await passenger.fill("[name=reference]", "Frente a la farmacia");
  await shot(passenger, "06-pasajero-cotizacion");
  await passenger.click("#request-button");
  await passenger.waitForSelector("text=Buscando tu taxi");
  await shot(passenger, "07-pasajero-buscando");

  await driver.waitForSelector("[data-action=accept]");
  await shot(driver, "08-conductor-oferta");
  await driver.click("[data-action=accept]");
  await driver.waitForSelector("[data-action=arrive]");
  await passenger.waitForSelector(".pin-box .pin");
  const pin = (await passenger.textContent(".pin-box .pin")).trim();
  assert.match(pin, /^\d{4}$/);
  assert.equal((await passenger.textContent(".plate")).trim(), "A-123-BCD");
  await shot(passenger, "09-pasajero-conductor-en-camino");

  // Chat: no se pierde lo que el otro está escribiendo.
  await passenger.fill("#message input", "Estoy en la puer");
  await driver.fill("#message input", "Voy llegando");
  await driver.press("#message input", "Enter");
  await passenger.waitForSelector(".message:has-text('Voy llegando')");
  assert.equal(await passenger.inputValue("#message input"), "Estoy en la puer");

  await driver.click("[data-action=arrive]");
  await driver.waitForSelector("#pin");
  await driver.fill("#pin input", "0000" === pin ? "1111" : "0000");
  await driver.click("#pin button");
  await driver.waitForSelector("#toast.show:has-text('PIN incorrecto')");
  await driver.fill("#pin input", pin);
  await shot(driver, "10-conductor-pin");
  await driver.click("#pin button");
  await driver.waitForSelector("[data-ui=finish]");
  await passenger.waitForSelector("text=En viaje");
  await shot(passenger, "11-pasajero-en-viaje");

  await admin.click("[data-tab=inicio]");
  await admin.waitForSelector("[data-admin-cancel]");
  await shot(admin, "12-central-operacion");

  await driver.click("[data-ui=finish]");
  await driver.click("[data-dialog=ok]");
  await driver.waitForSelector("#cash");
  await driver.fill("#cash input", "100");
  assert.match(await driver.textContent("#change"), /\$55/);
  await shot(driver, "13-conductor-cobro");
  await driver.click("#cash button");
  await driver.waitForSelector("[data-ui=online]");
  assert.match(await driver.textContent(".stats"), /\$40\.50/); // neto tras 10 % de comisión

  await passenger.waitForSelector("#rating");
  await passenger.click("[data-stars='4']");
  await passenger.fill("#rating textarea", "Unidad limpia");
  await shot(passenger, "14-pasajero-calificacion");
  await passenger.click("#rating button.primary");
  await passenger.waitForSelector("[data-search=pickup]");
  await passenger.click("[data-tab=actividad]");
  await passenger.waitForSelector(".history");
  await shot(passenger, "15-pasajero-actividad");

  // Cancelación sin costo y aviso al conductor.
  await passenger.click("[data-tab=inicio]");
  await passenger.click("[data-ui=gps-pickup]");
  await passenger.fill("[data-search=destination] input", "reloj");
  await passenger.press("[data-search=destination] input", "Enter");
  await passenger.click("[data-result]");
  await passenger.waitForSelector("#quote .price");
  await passenger.click("#request-button");
  await driver.waitForSelector("[data-action=accept]");
  await driver.click("[data-action=accept]");
  await passenger.waitForSelector("[data-ui=cancel]:has-text('sin costo')");
  await passenger.click("[data-ui=cancel]");
  await passenger.click("[data-dialog=ok]");
  await passenger.waitForSelector("[data-search=pickup]");
  await driver.waitForSelector("#toast.show:has-text('cancelado')");
  await driver.waitForSelector("[data-ui=online]");

  // Pago con tarjeta (pasarela simulada): el conductor espera a ver «Pagado».
  await passenger.click("[data-ui=gps-pickup]");
  await passenger.fill("[data-search=destination] input", "reloj");
  await passenger.press("[data-search=destination] input", "Enter");
  await passenger.click("[data-result]");
  await passenger.click("[data-payment=card]");
  await passenger.waitForSelector("#quote .price");
  await shot(passenger, "20-pasajero-tarjeta");
  await passenger.click("#request-button");
  await driver.waitForSelector("[data-action=accept]:not([disabled])");
  assert.match(await driver.textContent(".offer"), /tarjeta/);
  await driver.click("[data-action=accept]");
  await driver.click("[data-action=arrive]");
  await driver.fill("#pin input", (await passenger.textContent(".pin-box .pin")).trim());
  await driver.click("#pin button");
  await driver.click("[data-ui=finish]");
  await driver.click("[data-dialog=ok]");
  await driver.waitForSelector("text=Esperando el pago con tarjeta");
  await shot(driver, "21-conductor-espera-pago");
  await passenger.waitForSelector("[data-ui=pay]");
  await shot(passenger, "22-pasajero-pagar");
  await passenger.click("[data-ui=pay]");
  await passenger.click("[data-dialog=ok]");
  await passenger.waitForSelector("text=Pagado con tarjeta");
  await driver.waitForSelector("text=Pago con tarjeta recibido");
  await driver.click("[data-ui=close-trip]");
  await driver.waitForSelector("[data-ui=online]");
  await driver.click("[data-tab=actividad]");
  await driver.waitForSelector(".balance.plus");
  await shot(driver, "23-conductor-ganancias");
  await driver.click("[data-tab=inicio]");
  await passenger.click("[data-action=skip-rating]");
  await passenger.waitForSelector("[data-search=pickup]");
  await admin.click("[data-tab=flota]");
  await admin.click("[data-fleet=saldos]");
  await admin.waitForSelector("[data-settle]");
  await shot(admin, "24-central-saldos");
  await admin.click("[data-settle]");
  await admin.click("[data-dialog=ok]");
  await admin.waitForSelector("text=No hay saldos pendientes");
  await admin.click("[data-fleet=conductor]");
  await admin.fill("#fleet-search input", "a-123");
  await admin.press("#fleet-search input", "Enter");
  await admin.waitForSelector("text=1 resultado");

  // Central: tarifas, alertas y cuenta.
  await admin.click("[data-tab=ajustes]");
  await admin.fill("#tariff [name=base]", "50");
  await admin.fill("#tariff [name=minimum]", "50");
  await admin.click("#tariff button");
  await admin.waitForSelector("#toast.show:has-text('Tarifas guardadas')");
  await shot(admin, "16-central-ajustes");
  await passenger.click("[data-tab=seguridad]");
  await passenger.click("[data-ui=sos]");
  await passenger.click("[data-dialog=ok]");
  await passenger.waitForSelector("#toast.show:has-text('Alerta enviada')");
  await shot(passenger, "17-pasajero-seguridad");
  await admin.click("[data-tab=alertas]");
  await admin.waitForSelector(".list-item.sos");
  await shot(admin, "18-central-alertas");
  await passenger.click("[data-tab=cuenta]");
  await shot(passenger, "19-pasajero-cuenta");

  for (const [page, name] of [
    [passenger, "pasajero"],
    [driver, "conductor"],
    [admin, "central"],
  ])
    await noOverflow(page, name);
  assert.deepEqual(errors, []);
  console.log(
    "OK: registro, aprobación, GPS, búsqueda, cotización, oferta, PIN, chat, cobro en efectivo y con tarjeta, saldos, calificación, cancelación, tarifas y SOS. Sin errores de JavaScript.",
  );
} finally {
  await browser.close();
  server.kill("SIGTERM");
}
