import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadRehearsalConfig } from "../../../../dist/src/project/configuration.mjs";
import {
  createSqliteBaseline,
  readSqliteBaseline,
  readSqliteMigrations,
  sqliteCandidatePlan,
} from "../../../../dist/src/baseline/producers/sqlite_baseline.mjs";
import { draftSqliteBaseline } from "../../../../dist/src/baseline/producers/sqlite_draft.mjs";
import {
  normalizeMigrationFormat,
  normalizeSqliteMigrationFormat,
} from "../../../../dist/src/project/configuration/configuration_migration_format.mjs";
import { D1_HISTORY_TABLE_SQL } from "../../../../dist/src/runtime/migrations/formats/d1_format.mjs";
import { executeSqliteRuntime } from "../../../../dist/src/targets/sqlite/sqlite_manager.mjs";
import {
  createToolHistory,
  readToolHistory,
} from "../../../../dist/src/targets/sqlite/sqlite_worker_formats.mjs";
import { qualifiedSqlite as qualified } from "../../../helpers/qualified_sqlite_runtime.mjs";

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

const CREATE_BOOKS = `CREATE TABLE books (id INTEGER PRIMARY KEY, title TEXT NOT NULL);
INSERT INTO books (id, title) VALUES (1, 'Dune');
`;
const ADD_ISBN = "ALTER TABLE books ADD COLUMN isbn TEXT;\n";
const FIRST = "0001_create_books.sql";
const SECOND = "0002_add_isbn.sql";
// wrangler 4.177.0's table, as sqlite_schema stores it in a wrangler-built file.
const D1_TABLE = `CREATE TABLE "d1_migrations"(
\t\tid         INTEGER PRIMARY KEY AUTOINCREMENT,
\t\tname       TEXT UNIQUE,
\t\tapplied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
)`;

const POLICY = {
  policyVersion: 1,
  engine: "sqlite",
  tables: [
    {
      name: "books",
      columns: [
        { name: "id", action: "KEEP" },
        { name: "title", action: "KEEP" },
      ],
    },
    {
      name: "d1_migrations",
      columns: ["id", "name", "applied_at"].map((name) => ({
        name,
        action: "KEEP",
      })),
    },
  ],
};

/**
 * A D1 project whose local database wrangler built: the first migration is
 * applied and recorded in d1_migrations, in WAL mode, as
 * `wrangler d1 migrations apply --local` leaves it.
 */
const project = async ({
  names = [FIRST],
  source = true,
  policy = POLICY,
} = {}) => {
  const root = await mkdtemp(join(tmpdir(), "sqlite-d1-"));
  roots.push(root);
  await mkdir(join(root, "migrations"), { recursive: true });
  await writeFile(join(root, "migrations", FIRST), CREATE_BOOKS);
  await writeFile(
    join(root, "rehearsal.config.mjs"),
    `export default {schemaVersion:1,project:{name:'sqlite-d1'},sqlite:{sourceDatabase:'local.sqlite',migrationDirectory:'migrations',migrationFormat:{kind:'d1'}},baseline:{sanitizationPolicy:'privacy.json'},application:{startCommand:'node app.mjs',proofCommand:'node proof.mjs'},runtime:{target:'sqlite',projectId:'sqlite-d1-rehearsal'}};`,
  );
  if (source) {
    const db = new DatabaseSync(join(root, "local.sqlite"));
    db.exec("PRAGMA journal_mode=WAL;");
    db.exec(D1_HISTORY_TABLE_SQL);
    db.exec(CREATE_BOOKS);
    for (const name of names)
      db.prepare('INSERT INTO "d1_migrations" (name) values (?)').run(name);
    db.close();
  }
  if (policy)
    await writeFile(join(root, "privacy.json"), JSON.stringify(policy));
  return { root, loaded: await loadRehearsalConfig({ projectRoot: root }) };
};

const writeLedger = async (root, loaded, count) => {
  await writeFile(
    join(root, "ledger.json"),
    JSON.stringify(
      readSqliteMigrations(loaded)
        .slice(0, count)
        .map(({ filename, sha256 }) => ({ filename, sha256 })),
    ),
  );
};

const runtime = (loaded) => {
  const database = join(loaded.paths.runtimeWorkdir, "sqlite/database.sqlite");
  const invoke = (action) =>
    executeSqliteRuntime(
      loaded,
      {
        action,
        configPath: undefined,
        confirmation: sqliteCandidatePlan(loaded).candidateSha256,
        structuredResult: true,
      },
      { assertOperationOwner: async () => {} },
    );
  return { database, invoke };
};

const rows = (path, sql) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
};

const HISTORY = "select id, name from d1_migrations order by id";

describe("D1 migration format configuration", () => {
  it("is a SQLite format, refused for PostgreSQL", () => {
    expect(normalizeSqliteMigrationFormat({ kind: "d1" })).toEqual({
      kind: "d1",
    });
    expect(() =>
      normalizeSqliteMigrationFormat({ kind: "d1", table: "x" }),
    ).toThrow(/table/u);
    expect(() => normalizeMigrationFormat({ kind: "d1" })).toThrow(
      /"d1" is for SQLite only/u,
    );
  });
});

describe("SQLite worker D1 rows", () => {
  it("creates wrangler's table once and reads the names in the order they were applied", () => {
    const db = new DatabaseSync(":memory:");
    try {
      expect(readToolHistory(db, "d1")).toEqual([]);
      createToolHistory(db, "d1");
      createToolHistory(db, "d1");
      expect(
        db
          .prepare(
            "select sql from sqlite_schema where tbl_name = 'd1_migrations' and sql is not null",
          )
          .all(),
      ).toEqual([{ sql: D1_TABLE }]);
      for (const name of [SECOND, FIRST])
        db.prepare('INSERT INTO "d1_migrations" (name) values (?)').run(name);
      expect(readToolHistory(db, "d1")).toEqual([SECOND, FIRST]);
      // A value of a type wrangler never writes is an empty entry.
      db.exec("update d1_migrations set name = x'00' where id = 2");
      expect(readToolHistory(db, "d1")[1]).toBe("");
      db.exec("drop table d1_migrations; create table d1_migrations (other)");
      expect(readToolHistory(db, "d1")).toEqual([""]);
    } finally {
      db.close();
    }
  });
});

describe("SQLite D1 files", () => {
  it("reads numbered files in order with padded versions, as wrangler lists them", async () => {
    const { root, loaded } = await project({ source: false });
    await writeFile(join(root, "migrations", SECOND), ADD_ISBN);
    await writeFile(join(root, "migrations/README.md"), "not a migration");
    // wrangler's default pattern never reads a subfolder.
    await mkdir(join(root, "migrations/0003_drizzle"));
    await writeFile(
      join(root, "migrations/0003_drizzle/migration.sql"),
      "select 1;\n",
    );
    expect(
      readSqliteMigrations(loaded).map(({ filename, version, name }) => ({
        filename,
        version,
        name,
      })),
    ).toEqual([
      { filename: FIRST, version: "00000000000001", name: "create_books" },
      { filename: SECOND, version: "00000000000002", name: "add_isbn" },
    ]);
  });

  it("refuses, by name, the files it can't order or name as wrangler does", async () => {
    const cases = [
      ["init.sql", /no leading number/u],
      ["0003_add.note.sql", /characters other than letters/u],
      ["000000000000001_too_long.sql", /longer than 14 digits/u],
      ["0001_other_books.sql", /same number as "0001_create_books\.sql"/u],
      ["12_short.sql", /different number of digits/u],
    ];
    for (const [filename, message] of cases) {
      const { root, loaded } = await project({ source: false });
      await writeFile(join(root, "migrations", filename), "select 1;\n");
      expect(() => readSqliteMigrations(loaded), filename).toThrow(
        expect.objectContaining({
          code: "D1_MIGRATION_UNREADABLE",
          message: expect.stringMatching(message),
        }),
      );
    }
  });
});

describe.skipIf(!qualified)("SQLite D1 rehearsals", () => {
  it("writes wrangler's d1_migrations row after each file, from a WAL source", async () => {
    const { root, loaded } = await project();
    await writeLedger(root, loaded, 1);
    await createSqliteBaseline(loaded, {
      recordsPath: "local.sqlite",
      ledgerPath: "ledger.json",
    });
    await writeFile(join(root, "migrations", SECOND), ADD_ISBN);
    const { database, invoke } = runtime(loaded);
    await invoke("reset");
    await invoke("migrate");
    await invoke("verify");
    expect(rows(database, HISTORY)).toEqual([
      { id: 1, name: FIRST },
      { id: 2, name: SECOND },
    ]);
    const [added] = rows(
      database,
      "select applied_at from d1_migrations where id = 2",
    );
    expect(added.applied_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/u);
    expect(
      rows(
        database,
        "select seq from sqlite_sequence where name = 'd1_migrations'",
      ),
    ).toEqual([{ seq: 2 }]);
    expect(rows(database, "select id, title, isbn from books")).toEqual([
      { id: 1, title: "Dune", isbn: null },
    ]);
  });

  it("creates wrangler's table for an empty ledger, as the first apply would", async () => {
    const { root, loaded } = await project({
      policy: { ...POLICY, tables: [] },
    });
    const source = new DatabaseSync(join(root, "local.sqlite"));
    source.exec(
      "drop table books; drop table d1_migrations; delete from sqlite_sequence; vacuum;",
    );
    source.close();
    await writeLedger(root, loaded, 0);
    await createSqliteBaseline(loaded, {
      recordsPath: "local.sqlite",
      ledgerPath: "ledger.json",
    });
    const { database, invoke } = runtime(loaded);
    await invoke("reset");
    await invoke("migrate");
    await invoke("verify");
    expect(
      rows(
        database,
        "select sql from sqlite_schema where tbl_name = 'd1_migrations' and sql is not null",
      ),
    ).toEqual([{ sql: D1_TABLE }]);
    expect(rows(database, HISTORY)).toEqual([{ id: 1, name: FIRST }]);
  });

  it("refuses a baseline whose D1 rows differ from the ledger", async () => {
    for (const names of [[], [SECOND], [FIRST, SECOND]]) {
      const { root, loaded } = await project({ names });
      await writeLedger(root, loaded, 1);
      await expect(
        createSqliteBaseline(loaded, {
          recordsPath: "local.sqlite",
          ledgerPath: "ledger.json",
        }),
      ).rejects.toMatchObject({
        code: "SQLITE_TOOL_HISTORY_MISMATCH",
        category: "baseline_invalid",
        message:
          "The D1 d1_migrations table in the baseline records does not match the migration ledger, which lists 1 migration, so D1 would treat a different set as applied.",
      });
      expect(() => readSqliteBaseline(loaded)).toThrow();
    }
  });

  it("refuses a sandbox whose D1 rows no longer match, and resets clean", async () => {
    const { root, loaded } = await project();
    await writeLedger(root, loaded, 1);
    await createSqliteBaseline(loaded, {
      recordsPath: "local.sqlite",
      ledgerPath: "ledger.json",
    });
    const { database, invoke } = runtime(loaded);
    await invoke("reset");
    const db = new DatabaseSync(database);
    db.exec("update d1_migrations set name = '0001_renamed.sql'");
    db.close();
    await expect(invoke("verify")).rejects.toMatchObject({
      code: "SQLITE_TOOL_HISTORY_MISMATCH",
      message:
        "D1's d1_migrations table differs from the migrations Rehearsal applied.",
    });
    await invoke("reset");
    expect((await invoke("verify")).state).toBe("running");
  });

  it("reports a failing statement on the file's own line and keeps no row", async () => {
    const { root, loaded } = await project();
    await writeLedger(root, loaded, 1);
    await createSqliteBaseline(loaded, {
      recordsPath: "local.sqlite",
      ledgerPath: "ledger.json",
    });
    await writeFile(
      join(root, "migrations/0002_bad.sql"),
      "-- a note\n\nALTER TABLE books ADD COLUMN isbn TEXT;\nALTER TABLE missing ADD COLUMN x TEXT;\n",
    );
    const { database, invoke } = runtime(loaded);
    await invoke("reset");
    await expect(invoke("migrate")).rejects.toMatchObject({
      code: "SQLITE_MIGRATION_FAILED",
      refusal: {
        filename: "0002_bad.sql",
        statement: 2,
        line: 4,
        reason: "missing-table",
      },
    });
    await invoke("reset");
    expect(rows(database, HISTORY)).toEqual([{ id: 1, name: FIRST }]);
  });

  it("drafts D1's history with the records and keeps it in the drafted policy", async () => {
    const { root, loaded } = await project({ source: false, policy: null });
    await writeFile(join(root, "migrations", SECOND), ADD_ISBN);
    const draft = await draftSqliteBaseline(loaded, {
      through: FIRST,
      write: true,
    });
    expect(
      draft.tables.find((table) => table.name === "d1_migrations"),
    ).toMatchObject({ seeded: true, rowCount: 1 });
    expect(rows(join(root, "rehearsal/synthetic.sqlite"), HISTORY)).toEqual([
      { id: 1, name: FIRST },
    ]);
    const policy = JSON.parse(
      await readFile(join(root, "privacy.json"), "utf8"),
    );
    expect(
      policy.tables.find((table) => table.name === "d1_migrations"),
    ).toEqual({
      name: "d1_migrations",
      columns: ["id", "name", "applied_at"].map((name) => ({
        name,
        action: "KEEP",
      })),
    });
    await createSqliteBaseline(loaded, {
      recordsPath: "rehearsal/synthetic.sqlite",
      ledgerPath: "rehearsal/sqlite-ledger.json",
    });
    const { database, invoke } = runtime(loaded);
    await invoke("reset");
    await invoke("migrate");
    expect(rows(database, HISTORY)).toEqual([
      { id: 1, name: FIRST },
      { id: 2, name: SECOND },
    ]);
  });
});
