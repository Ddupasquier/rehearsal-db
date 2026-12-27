import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { existsSync, readdirSync } from "node:fs";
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
import { executeSqliteRuntime } from "../../../../dist/src/targets/sqlite/sqlite_manager.mjs";
import {
  DBMATE_SQLITE_HISTORY_TABLE_SQL,
  formatMigration,
  readToolHistory,
} from "../../../../dist/src/targets/sqlite/sqlite_worker_formats.mjs";
import { qualifiedSqlite as qualified } from "../../../helpers/qualified_sqlite_runtime.mjs";

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

const CREATE_ITEMS = `-- migrate:up
create table items (id integer primary key, value text not null);
insert into items (id, value) values (1, 'seeded');

-- migrate:down
drop table items;
`;
const ADD_NOTE = `-- migrate:up
alter table items add column note text;

-- migrate:down
drop table items;
`;
// dbmate's SQLite table text, as sqlite_schema stores it.
const DBMATE_TABLE =
  'CREATE TABLE "schema_migrations" (version varchar(128) primary key)';

const POLICY = {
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
    {
      name: "schema_migrations",
      columns: [{ name: "version", action: "KEEP" }],
    },
  ],
};

/**
 * A dbmate project whose source database dbmate built: the first migration is
 * applied and recorded in schema_migrations, as `dbmate up` leaves it.
 */
const project = async ({
  appliedVersions = ["20260101000000"],
  policy = POLICY,
  source = true,
} = {}) => {
  const root = await mkdtemp(join(tmpdir(), "sqlite-dbmate-"));
  roots.push(root);
  await mkdir(join(root, "db/migrations"), { recursive: true });
  await writeFile(
    join(root, "db/migrations/20260101000000_create_items.sql"),
    CREATE_ITEMS,
  );
  await writeFile(
    join(root, "rehearsal.config.mjs"),
    `export default {schemaVersion:1,project:{name:'sqlite-dbmate'},sqlite:{sourceDatabase:'source.sqlite',migrationDirectory:'db/migrations',migrationFormat:{kind:'dbmate'}},baseline:{sanitizationPolicy:'privacy.json'},application:{startCommand:'node app.mjs',proofCommand:'node proof.mjs'},runtime:{target:'sqlite',projectId:'sqlite-dbmate-rehearsal'}};`,
  );
  if (source) {
    const db = new DatabaseSync(join(root, "source.sqlite"));
    db.exec(DBMATE_SQLITE_HISTORY_TABLE_SQL);
    db.exec(
      "create table items (id integer primary key, value text not null); insert into items values (1, 'seeded');",
    );
    for (const version of appliedVersions)
      db.prepare("insert into schema_migrations (version) values (?)").run(
        version,
      );
    db.close();
  }
  if (policy)
    await writeFile(join(root, "privacy.json"), JSON.stringify(policy));
  return { root, loaded: await loadRehearsalConfig({ projectRoot: root }) };
};

/** The ledger as `baseline create` reads it: the first files' names and checksums. */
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

describe("SQLite dbmate configuration", () => {
  it("accepts dbmate, Flyway, D1, Drizzle and Prisma and names the SQLite formats otherwise", async () => {
    const root = await mkdtemp(join(tmpdir(), "sqlite-dbmate-config-"));
    roots.push(root);
    const write = (format) =>
      writeFile(
        join(root, "rehearsal.config.mjs"),
        `export default {schemaVersion:1,project:{name:'sqlite-dbmate'},sqlite:{sourceDatabase:'source.sqlite',migrationDirectory:'db/migrations',migrationFormat:${format}},baseline:{sanitizationPolicy:'privacy.json'},application:{startCommand:'node app.mjs',proofCommand:'node proof.mjs'},runtime:{target:'sqlite'}};`,
      );
    await write("{kind:'dbmate'}");
    const loaded = await loadRehearsalConfig({ projectRoot: root });
    expect(loaded.config.sqlite.migrationFormat).toEqual({ kind: "dbmate" });
    await write("{kind:'flyway'}");
    expect(
      (await loadRehearsalConfig({ projectRoot: root })).config.sqlite
        .migrationFormat,
    ).toEqual({ kind: "flyway" });
    await write("{kind:'liquibase'}");
    await expect(loadRehearsalConfig({ projectRoot: root })).rejects.toThrow(
      'config.sqlite.migrationFormat.kind must be "dbmate", "flyway", "d1", "drizzle" or "prisma", the formats Rehearsal reads for SQLite so far.',
    );
    await write("{kind:'golang-migrate'}");
    await expect(loadRehearsalConfig({ projectRoot: root })).rejects.toThrow(
      'config.sqlite.migrationFormat.kind "golang-migrate" is for PostgreSQL only: golang-migrate\'s official image has no SQLite driver. SQLite projects can use "dbmate", "flyway", "d1", "drizzle" or "prisma".',
    );
    // Flyway's transactional lock is a PostgreSQL setting.
    for (const format of [
      "{kind:'dbmate',transactionalLock:false}",
      "{kind:'flyway',transactionalLock:false}",
    ]) {
      await write(format);
      await expect(loadRehearsalConfig({ projectRoot: root })).rejects.toThrow(
        /config\.sqlite\.migrationFormat/u,
      );
    }
  });
});

describe("SQLite worker dbmate rows", () => {
  it("reads versions only, and reports anything else as an empty version", () => {
    const db = new DatabaseSync(":memory:");
    try {
      expect(readToolHistory(db, undefined)).toBeUndefined();
      expect(readToolHistory(db, "dbmate")).toEqual([]);
      db.exec('create table "Schema_Migrations" (version, applied_at)');
      db.exec(
        `insert into schema_migrations values ('20260101000000', 'x'), (20260102000000, 'x'), ('${"9".repeat(129)}', 'x')`,
      );
      // Ordered as SQLite orders the column: numbers before text.
      expect(readToolHistory(db, "dbmate")).toEqual(["", "20260101000000", ""]);
      db.exec(
        "drop table schema_migrations; create table schema_migrations (id)",
      );
      expect(readToolHistory(db, "dbmate")).toEqual([""]);
    } finally {
      db.close();
    }
  });

  it("runs only up blocks, each line where the file has it", () => {
    const migration = {
      filename: "20260102000000_add_note.sql",
      sql: ADD_NOTE,
      sha256: "a".repeat(64),
    };
    expect(formatMigration(migration, undefined)).toBe(migration);
    const formatted = formatMigration(migration, "dbmate");
    expect(formatted.sql.split("\n")).toHaveLength(ADD_NOTE.split("\n").length);
    expect(formatted.sql).toContain("alter table items add column note text;");
    expect(formatted.sql).not.toContain("drop table");
    expect(formatted.sql.split("\n")[1]).toBe(
      "alter table items add column note text;",
    );
  });
});

describe.skipIf(!qualified)("SQLite dbmate rehearsals", () => {
  it("runs only up blocks and writes dbmate's schema_migrations rows", async () => {
    const { root, loaded } = await project();
    await writeLedger(root, loaded, 1);
    await createSqliteBaseline(loaded, {
      recordsPath: "source.sqlite",
      ledgerPath: "ledger.json",
    });
    await writeFile(
      join(root, "db/migrations/20260102000000_add_note.sql"),
      ADD_NOTE,
    );
    const { database, invoke } = runtime(loaded);
    await invoke("reset");
    await invoke("migrate");
    await invoke("verify");
    expect(
      rows(database, "select version from schema_migrations order by version"),
    ).toEqual([{ version: "20260101000000" }, { version: "20260102000000" }]);
    // The down block drops items; it never ran.
    expect(rows(database, "select id, value, note from items")).toEqual([
      { id: 1, value: "seeded", note: null },
    ]);
    expect(
      rows(
        database,
        "select sql from sqlite_schema where name = 'schema_migrations'",
      ),
    ).toEqual([{ sql: DBMATE_TABLE }]);
  });

  it("refuses a sandbox whose dbmate history no longer matches", async () => {
    const { root, loaded } = await project();
    await writeLedger(root, loaded, 1);
    await createSqliteBaseline(loaded, {
      recordsPath: "source.sqlite",
      ledgerPath: "ledger.json",
    });
    const { database, invoke } = runtime(loaded);
    await invoke("reset");
    const db = new DatabaseSync(database);
    db.exec("delete from schema_migrations");
    db.close();
    await expect(invoke("verify")).rejects.toMatchObject({
      code: "SQLITE_TOOL_HISTORY_MISMATCH",
      message:
        "dbmate's schema_migrations table differs from the migrations Rehearsal applied.",
    });
    await invoke("reset");
    expect((await invoke("verify")).state).toBe("running");
  });

  it("refuses a baseline whose dbmate history differs from the ledger", async () => {
    for (const appliedVersions of [[], ["20260101000000", "20260102000000"]]) {
      const { root, loaded } = await project({ appliedVersions });
      await writeLedger(root, loaded, 1);
      await expect(
        createSqliteBaseline(loaded, {
          recordsPath: "source.sqlite",
          ledgerPath: "ledger.json",
        }),
      ).rejects.toMatchObject({
        code: "SQLITE_TOOL_HISTORY_MISMATCH",
        category: "baseline_invalid",
      });
      expect(() => readSqliteBaseline(loaded)).toThrow();
      // The refused attempt leaves no generation behind.
      const generations = join(
        loaded.paths.artifactDirectory,
        "sqlite/generations",
      );
      expect(existsSync(generations) ? readdirSync(generations) : []).toEqual(
        [],
      );
    }
  });

  it("creates dbmate's table for an empty ledger, as dbmate up would", async () => {
    const { root, loaded } = await project({
      policy: { ...POLICY, tables: [] },
    });
    // A database dbmate never touched: no tables at all.
    const source = new DatabaseSync(join(root, "source.sqlite"));
    source.exec("drop table items; drop table schema_migrations; vacuum;");
    source.close();
    await writeLedger(root, loaded, 0);
    await createSqliteBaseline(loaded, {
      recordsPath: "source.sqlite",
      ledgerPath: "ledger.json",
    });
    const { database, invoke } = runtime(loaded);
    await invoke("reset");
    await invoke("migrate");
    await invoke("verify");
    expect(
      rows(
        database,
        "select sql from sqlite_schema where name = 'schema_migrations'",
      ),
    ).toEqual([{ sql: DBMATE_TABLE }]);
    expect(rows(database, "select version from schema_migrations")).toEqual([
      { version: "20260101000000" },
    ]);
    expect(rows(database, "select id, value from items")).toEqual([
      { id: 1, value: "seeded" },
    ]);
  });

  it("reports a failing statement on the file's own line", async () => {
    const { root, loaded } = await project();
    await writeLedger(root, loaded, 1);
    await createSqliteBaseline(loaded, {
      recordsPath: "source.sqlite",
      ledgerPath: "ledger.json",
    });
    await writeFile(
      join(root, "db/migrations/20260102000000_bad.sql"),
      "-- a note\n\n-- migrate:up transaction:false\nalter table items add column note text;\nalter table missing add column x text;\n\n-- migrate:down\nselect 1;\n",
    );
    const { database, invoke } = runtime(loaded);
    await invoke("reset");
    await expect(invoke("migrate")).rejects.toMatchObject({
      code: "SQLITE_MIGRATION_FAILED",
      refusal: {
        filename: "20260102000000_bad.sql",
        statement: 2,
        line: 5,
        reason: "missing-table",
      },
    });
    // The whole candidate rolled back, history row included.
    await invoke("reset");
    expect(
      rows(database, "select version from schema_migrations order by version"),
    ).toEqual([{ version: "20260101000000" }]);
  });

  it("refuses a file dbmate would refuse, by name, before any database work", async () => {
    const { root, loaded } = await project();
    await writeFile(
      join(root, "db/migrations/20260102000000_no_down.sql"),
      "-- migrate:up\nalter table items add column note text;\n",
    );
    expect(() => readSqliteMigrations(loaded)).toThrow(
      expect.objectContaining({
        code: "DBMATE_MIGRATION_UNREADABLE",
        message:
          "The dbmate migration 20260102000000_no_down.sql has a `-- migrate:up` block without a `-- migrate:down` block after it.",
      }),
    );
  });

  it("drafts dbmate's history with the records and keeps it in the drafted policy", async () => {
    const { root, loaded } = await project({ source: false, policy: null });
    await writeFile(
      join(root, "db/migrations/20260102000000_add_note.sql"),
      ADD_NOTE,
    );
    const draft = await draftSqliteBaseline(loaded, {
      through: "20260101000000_create_items.sql",
      write: true,
    });
    const history = draft.tables.find(
      (table) => table.name === "schema_migrations",
    );
    expect(history).toMatchObject({
      seeded: true,
      rowCount: 1,
      rows: [["20260101000000"]],
    });
    expect(
      rows(
        join(root, "rehearsal/synthetic.sqlite"),
        "select version from schema_migrations",
      ),
    ).toEqual([{ version: "20260101000000" }]);
    const policy = JSON.parse(
      await readFile(join(root, "privacy.json"), "utf8"),
    );
    expect(
      policy.tables.find((table) => table.name === "schema_migrations"),
    ).toEqual({
      name: "schema_migrations",
      columns: [{ name: "version", action: "KEEP" }],
    });
    await createSqliteBaseline(loaded, {
      recordsPath: "rehearsal/synthetic.sqlite",
      ledgerPath: "rehearsal/sqlite-ledger.json",
    });
    const { database, invoke } = runtime(loaded);
    await invoke("reset");
    await invoke("migrate");
    expect(
      rows(database, "select version from schema_migrations order by version"),
    ).toEqual([{ version: "20260101000000" }, { version: "20260102000000" }]);
  });
});
