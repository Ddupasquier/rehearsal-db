import { afterEach, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadRehearsalConfig } from "../../../../dist/src/project/configuration.mjs";
import {
  createSqliteBaseline,
  sqliteCandidatePlan,
} from "../../../../dist/src/baseline/producers/sqlite_baseline.mjs";
import { draftSqliteBaseline } from "../../../../dist/src/baseline/producers/sqlite_draft.mjs";
import { renderBaselineDraft } from "../../../../dist/src/cli/presentation/baseline_draft_rendering.mjs";
import { qualifiedSqlite as qualified } from "../../../helpers/qualified_sqlite_runtime.mjs";

const cli = join(process.cwd(), "dist/src/cli/rehearsal.mjs");
const runCli = (root, args) =>
  promisify(execFile)(process.execPath, [cli, ...args, "--json"], {
    cwd: root,
    env: { ...process.env, REHEARSAL_UPDATE_CHECK: "off" },
  }).then(
    ({ stdout }) => ({ exitCode: 0, body: JSON.parse(stdout) }),
    (error) => ({ exitCode: error.code, body: JSON.parse(error.stdout) }),
  );
const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

const MIGRATIONS = {
  "20260101000000_create_accounts.sql": `CREATE TABLE accounts (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('active', 'closed')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE roles (code TEXT PRIMARY KEY, label TEXT NOT NULL);
INSERT INTO roles (code, label) VALUES ('admin', 'Administrator'), ('member', 'Member');`,
  "20260102000000_add_loans.sql": `CREATE TABLE loans (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  role_code TEXT NOT NULL REFERENCES roles(code),
  amount REAL NOT NULL CHECK (amount > 0),
  parent_id INTEGER REFERENCES loans(id)
);
CREATE TABLE impossible (id INTEGER PRIMARY KEY, n INTEGER NOT NULL CHECK (n < 0 AND n > 0));`,
  "20260103000000_add_notes.sql": "ALTER TABLE accounts ADD COLUMN notes TEXT;",
};

const project = async ({
  target = "sqlite",
  migrations = MIGRATIONS,
  policy,
} = {}) => {
  const root = await mkdtemp(join(tmpdir(), "sqlite-draft-"));
  roots.push(root);
  await mkdir(join(root, "migrations"));
  for (const [name, sql] of Object.entries(migrations))
    await writeFile(join(root, "migrations", name), sql);
  await writeFile(
    join(root, "rehearsal.config.mjs"),
    target === "sqlite"
      ? `export default {schemaVersion:1,project:{name:'sqlite-draft'},sqlite:{sourceDatabase:'data/development.sqlite',migrationDirectory:'migrations'},baseline:{sanitizationPolicy:'rehearsal/sqlite-policy.json'},application:{startCommand:'node app.mjs',proofCommand:'node proof.mjs'},runtime:{target:'sqlite',projectId:'sqlite-draft-rehearsal'}};`
      : `export default {schemaVersion:1,project:{name:'pg-draft'},runtime:{target:'postgresql',projectId:'pg-draft-rehearsal'},application:{startCommand:'node app.mjs',proofCommand:'node proof.mjs'}};`,
  );
  if (policy) {
    await mkdir(join(root, "rehearsal"));
    await writeFile(
      join(root, "rehearsal/sqlite-policy.json"),
      JSON.stringify(policy),
    );
  }
  return { root, loaded: await loadRehearsalConfig({ projectRoot: root }) };
};
const refusal = (promise) =>
  promise.then(
    () => {
      throw new Error("expected a refusal");
    },
    (error) => error,
  );
const rehearsalFiles = (root) =>
  existsSync(join(root, "rehearsal"))
    ? readdirSync(join(root, "rehearsal")).sort()
    : [];

describe.skipIf(!qualified)("SQLite baseline draft", () => {
  it("previews the ledger through the named migration and synthetic rows without writing", async () => {
    const { root, loaded } = await project();
    const draft = await draftSqliteBaseline(loaded, {
      through: "20260102000000",
      write: false,
    });
    expect(draft.mode).toBe("preview");
    expect(draft.ledger.map((entry) => entry.filename)).toEqual([
      "20260101000000_create_accounts.sql",
      "20260102000000_add_loans.sql",
    ]);
    expect(draft.laterMigrations).toEqual(["20260103000000_add_notes.sql"]);
    const table = (name) => draft.tables.find((entry) => entry.name === name);
    // The later migration's column is not in the drafted schema.
    expect(table("accounts").columns).not.toContain("notes");
    expect(table("accounts")).toMatchObject({ rowCount: 3, seeded: false });
    expect(table("accounts").rows.map((row) => row[1])).toEqual([
      "user1@example.test",
      "user2@example.test",
      "user3@example.test",
    ]);
    expect(table("accounts").rows.map((row) => row[2])).toEqual([
      "active",
      "closed",
      "active",
    ]);
    // Seeded reference data is left alone, and references point at it.
    expect(table("roles")).toMatchObject({ rowCount: 2, seeded: true });
    expect(table("loans").rowCount).toBe(3);
    const roleColumn = table("loans").columns.indexOf("role_code");
    expect(
      table("loans").rows.every((row) =>
        ["admin", "member"].includes(row[roleColumn]),
      ),
    ).toBe(true);
    // A constraint no generated value can meet leaves the table empty, not the draft failed.
    expect(table("impossible").rowCount).toBe(0);
    expect(draft.policy).toMatchObject({
      path: "rehearsal/sqlite-policy.json",
      action: "create",
    });
    expect(rehearsalFiles(root)).toEqual([]);
    expect(existsSync(join(root, "data/development.sqlite"))).toBe(false);
    // A preview leaves the project exactly as it was.
    expect(existsSync(join(root, ".rehearsal"))).toBe(false);
    const text = renderBaselineDraft(draft);
    expect(text).toContain("(preview)");
    expect(text).toContain("roles (2 rows from your migrations)");
    expect(text).toContain("every column KEEP");
    expect(text).toContain("Nothing was written. Rerun with --write");
  });

  it("writes the files once, and baseline create and candidates use them", async () => {
    const { root, loaded } = await project();
    const written = await draftSqliteBaseline(loaded, {
      through: "20260102000000_add_loans.sql",
      write: true,
    });
    expect(written.mode).toBe("written");
    expect(rehearsalFiles(root)).toEqual([
      "sqlite-ledger.json",
      "sqlite-policy.json",
      "synthetic.sqlite",
    ]);
    const policy = JSON.parse(
      await readFile(join(root, "rehearsal/sqlite-policy.json"), "utf8"),
    );
    expect(
      policy.tables.flatMap((table) =>
        table.columns.map((column) => column.action),
      ),
    ).toEqual(expect.arrayContaining(["KEEP"]));
    expect(
      policy.tables.every((table) =>
        table.columns.every((column) => column.action === "KEEP"),
      ),
    ).toBe(true);
    const ledgerBefore = await readFile(
      join(root, "rehearsal/sqlite-ledger.json"),
      "utf8",
    );

    const again = await refusal(
      draftSqliteBaseline(loaded, { through: "20260102000000", write: true }),
    );
    expect(again.code).toBe("BASELINE_DRAFT_FILE_EXISTS");
    expect(again.message).toContain("rehearsal/synthetic.sqlite");
    const preview = await draftSqliteBaseline(loaded, {
      through: "20260102000000",
      write: false,
    });
    expect(preview.records.action).toBe("exists");
    expect(preview.ledgerFile.action).toBe("unchanged");
    expect(preview.policy).toMatchObject({ action: "unchanged", missing: [] });
    expect(
      await readFile(join(root, "rehearsal/sqlite-ledger.json"), "utf8"),
    ).toBe(ledgerBefore);

    // The configured source does not exist; the drafted records stand in for it.
    const manifest = await createSqliteBaseline(loaded, {
      recordsPath: "rehearsal/synthetic.sqlite",
      ledgerPath: "rehearsal/sqlite-ledger.json",
    });
    expect(manifest.history).toHaveLength(2);
    expect(manifest.rowCount).toBe(written.rowCount);
    const plan = sqliteCandidatePlan(loaded);
    expect(plan.candidates.map((entry) => entry.filename)).toEqual([
      "20260103000000_add_notes.sql",
    ]);
  });

  it("keeps hyphenated and capitalized names, skips other files and names a misnamed migration", async () => {
    const { root, loaded } = await project({
      migrations: {
        "20260101000000_create-accounts.sql":
          "CREATE TABLE accounts (id INTEGER PRIMARY KEY, email TEXT NOT NULL);",
        "20260102000000_Add_Notes.sql":
          "ALTER TABLE accounts ADD COLUMN notes TEXT;",
        ".DS_Store": "Finder metadata",
        "README.md": "Migration notes",
      },
    });
    await draftSqliteBaseline(loaded, {
      through: "20260101000000",
      write: true,
    });
    const manifest = await createSqliteBaseline(loaded, {
      recordsPath: "rehearsal/synthetic.sqlite",
      ledgerPath: "rehearsal/sqlite-ledger.json",
    });
    expect(manifest.history.map((entry) => entry.filename)).toEqual([
      "20260101000000_create-accounts.sql",
    ]);
    expect(
      sqliteCandidatePlan(loaded).candidates.map((entry) => entry.filename),
    ).toEqual(["20260102000000_Add_Notes.sql"]);

    await writeFile(
      join(root, "migrations", "20260103000000_add.notes.sql"),
      "SELECT 1;",
    );
    let refused;
    try {
      sqliteCandidatePlan(loaded);
    } catch (error) {
      refused = error;
    }
    expect(refused).toMatchObject({
      name: "RehearsalError",
      category: "migration_verification_failure",
      code: "MIGRATION_NAME_UNSUPPORTED",
      expected: "YYYYMMDDHHMMSS_name.sql",
      actual: "20260103000000_add.notes.sql",
    });
    expect(refused.message).toContain(
      'contains "20260103000000_add.notes.sql": a SQLite migration is named YYYYMMDDHHMMSS_name.sql',
    );
  });

  it("drafts a second config into a folder of its own, and its printed baseline create runs as printed", async () => {
    const { root, loaded } = await project();
    await writeFile(
      join(root, "rehearsal.notes.config.mjs"),
      `export default {schemaVersion:1,project:{name:'sqlite-notes'},sqlite:{sourceDatabase:'data/notes.sqlite',migrationDirectory:'migrations',runtimeWorkdir:'notes/.rehearsal/runtime'},baseline:{artifactDirectory:'notes/.rehearsal',sanitizationPolicy:'rehearsal/notes/sqlite-policy.json'},application:{startCommand:'node app.mjs',proofCommand:'node proof.mjs',environmentFile:'notes/.rehearsal/runtime.env'},runtime:{target:'sqlite',projectId:'sqlite-notes-rehearsal'}};`,
    );
    const notes = await loadRehearsalConfig({
      projectRoot: root,
      configPath: "rehearsal.notes.config.mjs",
    });
    const first = await draftSqliteBaseline(loaded, {
      through: "20260102000000",
      write: true,
    });
    expect(first.nextCommand).toBe(
      "rehearsal baseline create --records=rehearsal/synthetic.sqlite --ledger=rehearsal/sqlite-ledger.json",
    );
    const firstLedger = await readFile(
      join(root, "rehearsal/sqlite-ledger.json"),
      "utf8",
    );

    const second = await draftSqliteBaseline(notes, {
      through: "20260101000000",
      write: true,
    });
    expect(second).toMatchObject({
      records: { path: "rehearsal/notes/synthetic.sqlite", action: "create" },
      ledgerFile: {
        path: "rehearsal/notes/sqlite-ledger.json",
        action: "create",
      },
      nextCommand:
        "rehearsal baseline create --config=rehearsal.notes.config.mjs --records=rehearsal/notes/synthetic.sqlite --ledger=rehearsal/notes/sqlite-ledger.json",
    });
    expect(
      await readFile(join(root, "rehearsal/sqlite-ledger.json"), "utf8"),
    ).toBe(firstLedger);
    expect(readdirSync(join(root, "rehearsal/notes")).sort()).toEqual([
      "sqlite-ledger.json",
      "sqlite-policy.json",
      "synthetic.sqlite",
    ]);

    // Each config accepts only its own drafted records as a source.
    expect(
      await refusal(
        createSqliteBaseline(notes, {
          recordsPath: "rehearsal/synthetic.sqlite",
          ledgerPath: "rehearsal/notes/sqlite-ledger.json",
        }),
      ),
    ).toMatchObject({
      code: "SQLITE_INPUT_INVALID",
      message:
        "The reviewed source must be config.sqlite.sourceDatabase or the drafted rehearsal/notes/synthetic.sqlite.",
    });
    const created = await runCli(root, second.nextCommand.split(" ").slice(1));
    expect(created.exitCode).toBe(0);
    expect(created.body.status).toBe("success");
    expect(
      sqliteCandidatePlan(notes).candidates.map((entry) => entry.filename),
    ).toEqual(["20260102000000_add_loans.sql", "20260103000000_add_notes.sql"]);
  });

  it("names a missing records or ledger path and the draft that creates them", async () => {
    const { loaded } = await project();
    const records = await refusal(
      createSqliteBaseline(loaded, {
        recordsPath: "missing/data.sqlite",
        ledgerPath: "rehearsal/sqlite-ledger.json",
      }),
    );
    expect(records).toMatchObject({
      name: "RehearsalError",
      category: "configuration_invalid",
      code: "BASELINE_INPUT_INVALID",
      message: 'Records path "missing/data.sqlite" does not exist.',
      refused: "No baseline was created and the active baseline is unchanged.",
    });
    expect(records.suggestions[1]).toContain("rehearsal baseline draft");

    await draftSqliteBaseline(loaded, {
      through: "20260101000000",
      write: true,
    });
    expect(
      await refusal(
        createSqliteBaseline(loaded, {
          recordsPath: "rehearsal/synthetic.sqlite",
          ledgerPath: "missing/ledger.json",
        }),
      ),
    ).toMatchObject({
      code: "BASELINE_INPUT_INVALID",
      message: 'Migration ledger path "missing/ledger.json" does not exist.',
    });
  });

  it("reports columns an existing policy is missing and never changes it", async () => {
    const policy = {
      policyVersion: 1,
      engine: "sqlite",
      tables: [
        {
          name: "accounts",
          columns: [
            { name: "id", action: "KEEP" },
            { name: "retired", action: "KEEP" },
          ],
        },
        { name: "gone", columns: [{ name: "id", action: "KEEP" }] },
      ],
    };
    const { root, loaded } = await project({ policy });
    const before = await readFile(
      join(root, "rehearsal/sqlite-policy.json"),
      "utf8",
    );
    const draft = await draftSqliteBaseline(loaded, {
      through: "20260101000000",
      write: true,
    });
    expect(draft.policy.action).toBe("unchanged");
    expect(draft.policy.missing).toEqual(
      expect.arrayContaining(["accounts.email", "roles.code"]),
    );
    expect(draft.policy.extra).toEqual(["accounts.retired", "gone"]);
    expect(
      await readFile(join(root, "rehearsal/sqlite-policy.json"), "utf8"),
    ).toBe(before);
    expect(renderBaselineDraft(draft)).toContain(
      "Missing columns, which baseline create refuses: accounts.email",
    );
  });

  it("runs from the CLI and names a refused migration without its SQL", async () => {
    const { root } = await project({
      migrations: {
        "20260101000000_create_accounts.sql":
          "CREATE TABLE accounts (id INTEGER PRIMARY KEY);",
        "20260102000000_read_elsewhere.sql":
          "CREATE TABLE notes (id INTEGER PRIMARY KEY);\nATTACH DATABASE 'secret-name.sqlite' AS real;",
      },
    });
    const usage = await runCli(root, ["baseline", "draft"]);
    expect(usage.exitCode).toBe(2);
    expect(usage.body.error.message).toContain("--through=<migration>");

    const preview = await runCli(root, [
      "baseline",
      "draft",
      "--through=20260101000000",
    ]);
    expect(preview.exitCode).toBe(0);
    expect(preview.body.data).toMatchObject({
      mode: "preview",
      through: "20260101000000_create_accounts.sql",
      laterMigrations: ["20260102000000_read_elsewhere.sql"],
    });

    const refused = await runCli(root, [
      "baseline",
      "draft",
      "--through=20260102000000",
      "--write",
    ]);
    expect(refused.exitCode).not.toBe(0);
    expect(refused.body.error).toMatchObject({
      code: "SQLITE_MIGRATION_FAILED",
      message: expect.stringContaining(
        "Migration 20260102000000_read_elsewhere.sql failed at statement 2 (line 2)",
      ),
    });
    expect(JSON.stringify(refused.body)).not.toContain("secret-name");
    expect(rehearsalFiles(root)).toEqual([]);
  });

  it("refuses an unknown migration, another database target and an attaching migration", async () => {
    const { root, loaded } = await project();
    const unknown = await refusal(
      draftSqliteBaseline(loaded, { through: "20990101000000", write: true }),
    );
    expect(unknown.code).toBe("BASELINE_DRAFT_MIGRATION_UNKNOWN");
    expect(unknown.suggestions.join(" ")).toContain(
      "20260101000000_create_accounts.sql to 20260103000000_add_notes.sql",
    );
    expect(rehearsalFiles(root)).toEqual([]);

    // Only the target matters: the draft refuses before reading anything else.
    const unsupported = await refusal(
      draftSqliteBaseline(
        {
          ...loaded,
          config: { ...loaded.config, runtime: { target: "postgresql" } },
        },
        { through: "20260101000000", write: false },
      ),
    );
    expect(unsupported.code).toBe("BASELINE_DRAFT_TARGET_UNSUPPORTED");

    const attaching = await project({
      migrations: {
        "20260101000000_create_accounts.sql":
          "CREATE TABLE accounts (id INTEGER PRIMARY KEY);",
        "20260102000000_read_elsewhere.sql":
          "ATTACH DATABASE 'data/development.sqlite' AS real;",
      },
    });
    const attached = await refusal(
      draftSqliteBaseline(attaching.loaded, {
        through: "20260102000000",
        write: true,
      }),
    );
    expect(attached.code).toBe("SQLITE_MIGRATION_FAILED");
    expect(rehearsalFiles(attaching.root)).toEqual([]);
    expect(existsSync(join(attaching.root, ".rehearsal"))).toBe(false);
  });
});
