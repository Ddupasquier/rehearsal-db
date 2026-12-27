import { spawnSync } from "node:child_process";
import config from "./rehearsal.config.mjs";

for (const name of [
  "DATABASE_URL",
  "MYSQL_HOST",
  "MYSQL_PORT",
  "MYSQL_DATABASE",
  "MYSQL_USER",
  "MYSQL_PASSWORD",
]) {
  if (!process.env[name]) throw new Error(`The proof is missing ${name}.`);
}
if (!process.env.DATABASE_URL.startsWith("mysql://"))
  throw new Error("DATABASE_URL is not a MySQL address.");
if (process.env.MYSQL_HOST !== "127.0.0.1")
  throw new Error("The proof database is not on the loopback address.");

const container = spawnSync(
  "docker",
  [
    "ps",
    "--filter",
    `label=com.rehearsal-db.project=${config.runtime.projectId}`,
    "--format",
    "{{.Names}}",
  ],
  { encoding: "utf8" },
).stdout.trim();
// The password reaches the client through its environment, never argv.
const result = spawnSync(
  "docker",
  [
    "exec",
    "--env",
    "MYSQL_PWD",
    container,
    "mysql",
    "--protocol=TCP",
    "--host=127.0.0.1",
    `--user=${process.env.MYSQL_USER}`,
    "--batch",
    "--skip-column-names",
    process.env.MYSQL_DATABASE,
    "--execute",
    "SELECT COUNT(*) = 3 AND SUM(active) = 3 AND (SELECT COUNT(*) FROM audit_log) = 0 FROM accounts;",
  ],
  {
    encoding: "utf8",
    env: { ...process.env, MYSQL_PWD: process.env.MYSQL_PASSWORD },
  },
);
if (result.status !== 0 || result.stdout.trim() !== "1") {
  throw new Error(result.stderr || "The MySQL fixture proof failed.");
}
console.log("MySQL fixture proof passed.");
