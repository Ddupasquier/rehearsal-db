import { afterEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadRehearsalConfig } from "../../../../dist/src/project/configuration.mjs";
import { runSqliteDoctor } from "../../../../dist/src/targets/sqlite/sqlite_inspection.mjs";
import {
  sqliteOpenHandleInspector,
  sqliteOpenHandleInspectorRemedy,
  sqliteOpenHandleInspectorResponds,
} from "../../../../dist/src/targets/sqlite/sqlite_open_handles.mjs";
import { qualifiedSqlite as qualified } from "../../../helpers/qualified_sqlite_runtime.mjs";

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

const project = async ({ scripts, migrations }) => {
  const root = await mkdtemp(join(tmpdir(), "sqlite-doctor-"));
  roots.push(root);
  await mkdir(join(root, "migrations"));
  for (const [name, sql] of Object.entries(migrations))
    await writeFile(join(root, "migrations", name), sql);
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ name: "sqlite-doctor", private: true, scripts }),
  );
  await writeFile(
    join(root, "rehearsal.config.mjs"),
    `export default {schemaVersion:1,project:{name:'sqlite-doctor'},sqlite:{sourceDatabase:'data/development.sqlite',migrationDirectory:'migrations'},baseline:{sanitizationPolicy:'rehearsal/sqlite-policy.json'},application:{startCommand:'npm run dev',proofCommand:'npm test'},runtime:{target:'sqlite',projectId:'sqlite-doctor-rehearsal'}};`,
  );
  return loadRehearsalConfig({ projectRoot: root });
};
const check = (report, id) => report.checks.find((entry) => entry.id === id);

describe.skipIf(!qualified)("SQLite doctor", () => {
  it("names a configured start command whose package script does not exist", async () => {
    const report = await runSqliteDoctor(
      await project({
        scripts: { test: "node proof.mjs" },
        migrations: { "20260101000000_create_notes.sql": "SELECT 1;" },
      }),
    );
    expect(report.state).toBe("NOT READY");
    expect(check(report, "application-command")).toEqual({
      id: "application-command",
      label: "Application commands",
      status: "fail",
      detail: "package.json has no dev script.",
      remediation:
        "Declare existing project commands for application launch and proof.",
    });
  });

  it("passes the application commands when both package scripts exist", async () => {
    const report = await runSqliteDoctor(
      await project({
        scripts: { dev: "node server.mjs", test: "node proof.mjs" },
        migrations: { "20260101000000_create_notes.sql": "SELECT 1;" },
      }),
    );
    expect(check(report, "application-command")).toMatchObject({
      status: "pass",
      detail: "package script dev exists; package script test exists",
    });
    const inspector = sqliteOpenHandleInspector();
    expect(check(report, "sqlite-open-handles")).toMatchObject(
      sqliteOpenHandleInspectorResponds()
        ? {
            status: "pass",
            detail: `Bounded inspection with ${inspector} is available.`,
          }
        : {
            status: "fail",
            detail: `${inspector} did not run, so file-handle ownership cannot be established for reset/discard.`,
            remediation: `${sqliteOpenHandleInspectorRemedy()}, then run rehearsal doctor again.`,
          },
    );
  });

  it("names why the baseline check fails instead of a generic message", async () => {
    const scripts = { dev: "node server.mjs", test: "node proof.mjs" };
    const missing = await runSqliteDoctor(
      await project({
        scripts,
        migrations: { "20260101000000_create_notes.sql": "SELECT 1;" },
      }),
    );
    expect(check(missing, "baseline")).toMatchObject({
      status: "fail",
      detail: "No SQLite baseline exists yet.",
      remediation:
        "Review the source, exhaustive SQLite privacy policy and current-file ledger, then create the SQLite baseline.",
    });

    const misnamed = await runSqliteDoctor(
      await project({
        scripts,
        migrations: { "20260101000000_add.notes.sql": "SELECT 1;" },
      }),
    );
    expect(check(misnamed, "baseline").detail).toContain(
      'contains "20260101000000_add.notes.sql": a SQLite migration is named YYYYMMDDHHMMSS_name.sql',
    );
    expect(check(misnamed, "baseline").remediation).toBe(
      "Rename the migration, for example to 20260101000000_create_widgets.sql.",
    );
  });
});
