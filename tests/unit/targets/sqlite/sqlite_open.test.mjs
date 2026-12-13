import { afterEach, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadRehearsalConfig } from "../../../../dist/src/project/configuration.mjs";
import {
  createSqliteBaseline,
  sqliteCandidatePlan,
} from "../../../../dist/src/baseline/producers/sqlite_baseline.mjs";
import { qualifiedSqlite as qualified } from "../../../helpers/qualified_sqlite_runtime.mjs";

const cli = join(process.cwd(), "dist/src/cli/rehearsal.mjs");
const runCli = (root, args) =>
  promisify(execFile)(process.execPath, [cli, ...args, "--json"], {
    cwd: root,
    env: { ...process.env, REHEARSAL_UPDATE_CHECK: "off" },
  }).then(
    ({ stdout }) => ({ exitCode: 0, stdout, body: JSON.parse(stdout) }),
    (error) => ({
      exitCode: error.code,
      stdout: error.stdout,
      body: JSON.parse(error.stdout),
    }),
  );
const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

// open needs a readiness check; these tests never get far enough to use it.
const config = (timeoutSeconds) =>
  `export default {schemaVersion:1,project:{name:'sqlite-open'},sqlite:{sourceDatabase:'source.sqlite',migrationDirectory:'migrations'},baseline:{sanitizationPolicy:'privacy.json'},application:{startCommand:'node app.mjs',proofCommand:'node proof.mjs',readiness:{url:'http://127.0.0.1:9/health',expectedStatus:200,timeoutSeconds:${timeoutSeconds}}},runtime:{target:'sqlite',projectId:'sqlite-open-rehearsal'}};`;

/** A SQLite project with a baseline and no sandbox yet. */
const project = async () => {
  const root = await mkdtemp(join(tmpdir(), "sqlite-open-"));
  roots.push(root);
  await mkdir(join(root, "migrations"));
  await writeFile(join(root, "rehearsal.config.mjs"), config(5));
  const db = new DatabaseSync(join(root, "source.sqlite"));
  db.exec(
    "CREATE TABLE items(id INTEGER PRIMARY KEY,value TEXT);INSERT INTO items VALUES(1,'safe');",
  );
  db.close();
  await writeFile(
    join(root, "privacy.json"),
    JSON.stringify({
      policyVersion: 1,
      engine: "sqlite",
      tables: [
        {
          name: "items",
          columns: [
            { name: "id", action: "KEEP" },
            { name: "value", action: "KEEP" },
          ],
        },
      ],
    }),
  );
  await writeFile(join(root, "ledger.json"), "[]");
  const loaded = await loadRehearsalConfig({ projectRoot: root });
  await createSqliteBaseline(loaded, {
    recordsPath: "source.sqlite",
    ledgerPath: "ledger.json",
  });
  return { root, loaded };
};

/** Every path under the project, with file sizes. */
const tree = async (root) =>
  Promise.all(
    (await readdir(root, { recursive: true })).sort().map(async (entry) => {
      const info = await stat(join(root, entry));
      return info.isDirectory() ? entry : `${entry} ${info.size}`;
    }),
  );

describe.skipIf(!qualified)("open on a SQLite project", () => {
  it("names a missing sandbox and the command that creates it, as start does", async () => {
    const { root } = await project();
    const before = await tree(root);
    const open = await runCli(root, ["open"]);
    const start = await runCli(root, ["start"]);
    for (const result of [open, start]) {
      expect(result.exitCode).toBe(9);
      expect(result.body.error).toMatchObject({
        category: "runtime_dependency_failure",
        code: "SQLITE_SANDBOX_MISSING",
        message:
          "No SQLite sandbox exists yet. Rehearsal creates it from the baseline the first time you run or reset.",
        refused: "Nothing was changed.",
      });
      expect(result.stdout).not.toContain(root);
    }
    expect(open.body.error.suggestions).toEqual(start.body.error.suggestions);
    expect(open.body.error.suggestions[0]).toContain(
      "`npx @rehearsal-db/core run`",
    );
    expect(await tree(root)).toEqual(before);
  });

  it("names a sandbox built from an earlier configuration, as start does", async () => {
    const { root, loaded } = await project();
    const digest = sqliteCandidatePlan(loaded).candidateSha256;
    expect(
      (await runCli(root, ["reset", `--confirm-candidates=${digest}`]))
        .exitCode,
    ).toBe(0);
    await writeFile(join(root, "rehearsal.config.mjs"), config(6));
    for (const command of ["open", "start"]) {
      const result = await runCli(root, [command]);
      expect(result.exitCode).toBe(7);
      expect(result.body.error).toMatchObject({
        category: "migration_verification_failure",
        code: "SQLITE_SANDBOX_STALE",
      });
      expect(result.stdout).not.toContain(root);
    }
  });
});
