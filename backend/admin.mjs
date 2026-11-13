import { service } from "./service.mjs";
if (!process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD)
  throw new Error("Define ADMIN_EMAIL y ADMIN_PASSWORD en entorno privado");
const s = service(process.env.DATABASE_PATH || ".data/cerca.sqlite");
try {
  s.register(
    {
      role: "admin",
      email: process.env.ADMIN_EMAIL,
      password: process.env.ADMIN_PASSWORD,
      name: process.env.ADMIN_NAME || "Central Cerca",
    },
    true,
  );
  console.log("Central creada");
} finally {
  s.close();
}
