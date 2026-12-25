#!/usr/bin/env node
/**
 * Who may open the operator console (/admin) of this installation.
 *
 *   pnpm operator list                 show the operators
 *   pnpm operator add <email>          let an existing account in
 *   pnpm operator remove <email>       take the right away again
 *
 * Works on the local copy. To change a deployed installation, `--print` shows the
 * SQL to run on its control database instead.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const print = args.includes("--print");
const [command = "list", email] = args.filter((a) => !a.startsWith("--"));
const fail = (text) => {
  console.error(text);
  process.exit(1);
};
if (!["list", "add", "remove"].includes(command)) fail(`Unknown command "${command}". Use list, add <email> or remove <email>.`);
if (command !== "list" && !/^[^\s@'"]+@[^\s@'"]+\.[^\s@'"]+$/.test(email ?? "")) fail("Pass the email address of an existing account.");

if (print) {
  console.log(
    command === "list"
      ? "SELECT name, email FROM users WHERE is_superadmin = 1;"
      : `UPDATE users SET is_superadmin = ${command === "add" ? 1 : 0} WHERE email = '${email}';`,
  );
  process.exit(0);
}

/** The local control database is the one with a `tenants` table. */
function controlDatabase() {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const folder = join(root, ".cloudflare/state/v3/d1/miniflare-D1DatabaseObject");
  const files = existsSync(folder) ? readdirSync(folder).filter((f) => f.endsWith(".sqlite")).map((f) => join(folder, f)) : [];
  for (const file of files) {
    const db = new DatabaseSync(file);
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tenants'").get()) return db;
    db.close();
  }
  return fail("No local database yet. Start Batzio once with `pnpm dev`, then try again.");
}

const db = controlDatabase();
if (command !== "list") {
  const { changes } = db.prepare("UPDATE users SET is_superadmin = ? WHERE email = ?").run(command === "add" ? 1 : 0, email);
  if (!changes) fail(`There is no account for ${email} on the local copy.`);
}
const operators = db.prepare("SELECT name, email FROM users WHERE is_superadmin = 1 ORDER BY email").all();
console.log(operators.length ? operators.map((o) => `${o.email}  (${o.name})`).join("\n") : "No operators yet.");
