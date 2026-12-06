/** One gate for the qualified SQLite suites; a skip is reported, never silent. */
import { writeSync } from "node:fs";
import * as sqlite from "node:sqlite";
import { QUALIFIED_SQLITE_VERSIONS } from "../../dist/src/targets/sqlite/sqlite_qualification.mjs";

const probe = new sqlite.DatabaseSync(":memory:");
export const runtimeSqliteVersion = probe
  .prepare("SELECT sqlite_version() AS v")
  .get().v;
const bindingComplete =
  typeof sqlite.backup === "function" &&
  typeof probe.setAuthorizer === "function" &&
  typeof probe.enableDefensive === "function";
probe.close();
export const qualifiedSqlite =
  QUALIFIED_SQLITE_VERSIONS.includes(runtimeSqliteVersion) && bindingComplete;
if (!qualifiedSqlite) {
  const message = `Qualified SQLite suites skipped: Node.js ${process.version} bundles SQLite ${runtimeSqliteVersion}${
    bindingComplete
      ? ""
      : " without the backup, authorizer or defensive-mode API"
  }. Qualified versions: ${QUALIFIED_SQLITE_VERSIONS.join(", ")}.`;
  // Write to the stdout descriptor: Vitest captures console output and may style or
  // drop it, and GitHub Actions reads a workflow command only at the start of a line.
  writeSync(
    1,
    process.env.GITHUB_ACTIONS === "true"
      ? `\n::warning title=SQLite suites skipped::${message}\n`
      : `\n${message}\n`,
  );
}
