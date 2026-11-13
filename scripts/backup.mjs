// Copia de seguridad coherente de la base SQLite, con el servidor en marcha.
// Uso: node --env-file=.env scripts/backup.mjs [carpeta-destino]
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, chmodSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

const source = process.env.DATABASE_PATH || ".data/cerca.sqlite";
const folder = resolve(process.argv[2] || ".data/respaldos");
if (!existsSync(source)) throw new Error("No existe la base: " + source);
mkdirSync(folder, { recursive: true, mode: 0o700 });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const target = join(folder, `cerca-${stamp}.sqlite`);
const db = new DatabaseSync(source);
try {
  db.exec("PRAGMA busy_timeout=5000");
  db.prepare("VACUUM INTO ?").run(target);
} finally {
  db.close();
}
chmodSync(target, 0o600);
console.log("Respaldo creado: " + target);
