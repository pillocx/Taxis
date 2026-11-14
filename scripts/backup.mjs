// Copia de seguridad coherente de la base SQLite y de los documentos
// (INE, licencias, selfies), con el servidor en marcha.
// Uso: node --env-file=.env scripts/backup.mjs [carpeta-destino]
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, chmodSync, existsSync, cpSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const source = process.env.DATABASE_PATH || ".data/cerca.sqlite";
const documents = process.env.DOCUMENTS_PATH || join(dirname(source), "documentos");
const folder = resolve(process.argv[2] || ".data/respaldos");
if (!existsSync(source)) throw new Error("No existe la base: " + source);
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const target = join(folder, "cerca-" + stamp);
mkdirSync(target, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(source);
try {
  db.exec("PRAGMA busy_timeout=5000");
  db.prepare("VACUUM INTO ?").run(join(target, "cerca.sqlite"));
} finally {
  db.close();
}
chmodSync(join(target, "cerca.sqlite"), 0o600);
// Los documentos no cambian una vez subidos: se copian tal cual.
if (existsSync(documents)) cpSync(documents, join(target, "documentos"), { recursive: true });
console.log("Respaldo creado: " + target);
