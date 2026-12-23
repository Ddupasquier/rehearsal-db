// The tutorial's proof: after the migrations, the sample widget is still there
// and the widgets table has a description column. It asks the sandbox's own
// PostgreSQL container through Docker, so it needs no database driver.
import { spawnSync } from "node:child_process";
import config from "./rehearsal.config.mjs";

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
if (!container) {
  throw new Error("The tutorial proof could not find the running sandbox.");
}
const result = spawnSync(
  "docker",
  [
    "exec",
    container,
    "psql",
    "--quiet",
    "--no-align",
    "--tuples-only",
    "--username",
    config.postgresql.user,
    "--dbname",
    config.postgresql.database,
    "--command",
    "select count(*) = 1 and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'widgets' and column_name = 'description') from public.widgets;",
  ],
  { encoding: "utf8" },
);
if (result.status !== 0 || result.stdout.trim() !== "t") {
  throw new Error(result.stderr || "The tutorial proof failed.");
}
console.log(
  "Tutorial proof passed: the sample widget has a description column.",
);
