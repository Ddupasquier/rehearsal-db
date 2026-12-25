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
import { flywayChecksum } from "../../../../dist/src/runtime/migrations/formats/flyway_checksum.mjs";
import { executeSqliteRuntime } from "../../../../dist/src/targets/sqlite/sqlite_manager.mjs";
import {
  FLYWAY_SQLITE_HISTORY_TABLE_SQL,
  createToolHistory,
  flywaySqliteHistoryEntry,
  readToolHistory,
} from "../../../../dist/src/targets/sqlite/sqlite_worker_formats.mjs";
import { qualifiedSqlite as qualified } from "../../../helpers/qualified_sqlite_runtime.mjs";

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

const CREATE_ITEMS = `create table items (id integer primary key, value text not null);
insert into items (id, value) values (1, 'seeded');
`;
const ADD_NOTE = "alter table items add column note text;\n";
const FIRST = "V20260101000000__create_items.sql";
const SECOND = "V20260102000000__add_note.sql";
// Flyway 13.15.0's SQLite table and index text, as sqlite_schema stores them.
const FLYWAY_TABLE = `CREATE TABLE "flyway_schema_history" (
    "installed_rank" INT NOT NULL PRIMARY KEY,
    "version" VARCHAR(50),
    "description" VARCHAR(200) NOT NULL,
    "type" VARCHAR(20) NOT NULL,
    "script" VARCHAR(1000) NOT NULL,
    "checksum" INT,
    "installed_by" VARCHAR(100) NOT NULL,
    "installed_on" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%d %H:%M:%f','now')),
    "execution_time" INT NOT NULL,
    "success" BOOLEAN NOT NULL
)`;
const FLYWAY_INDEX =
  'CREATE INDEX "flyway_schema_history_s_idx" ON "flyway_schema_history" ("success")';
const HISTORY_COLUMNS = [
  "installed_rank",
  "version",
  "description",
  "type",
  "script",
  "checksum",
  "installed_by",
  "installed_on",
  "execution_time",
  "success",
];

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
      name: "flyway_schema_history",
      columns: HISTORY_COLUMNS.map((name) => ({ name, action: "KEEP" })),
    },
  ],
};

/** A Flyway success row for one file, as `flyway migrate` writes it on SQLite. */
const insertRow = (db, rank, filename, text, { success = 1 } = {}) => {
  const [, version, name] = /^V(\d{14})__(.+)\.sql$/u.exec(filename);
  db.prepare(
    `insert into flyway_schema_history (installed_rank, version, description, type, script, checksum, installed_by, execution_time, success) values (?, ?, ?, 'SQL', ?, ?, '', 3, ?)`,
  ).run(
    rank,
    version,
    name.replaceAll("_", " "),
    filename,
    flywayChecksum(text),
    success,
  );
};

/**
 * A Flyway project whose source database Flyway built: the first migration is
 * applied and recorded in flyway_schema_history, as `flyway migrate` leaves it.
 */
const project = async ({
  rows = [[FIRST, CREATE_ITEMS]],
  source = true,
  policy = POLICY,
} = {}) => {
  const root = await mkdtemp(join(tmpdir(), "sqlite-flyway-"));
  roots.push(root);
  await mkdir(join(root, "db/migration"), { recursive: true });
  await writeFile(join(root, "db/migration", FIRST), CREATE_ITEMS);
  await writeFile(
    join(root, "rehearsal.config.mjs"),
    `export default {schemaVersion:1,project:{name:'sqlite-flyway'},sqlite:{sourceDatabase:'source.sqlite',migrationDirectory:'db/migration',migrationFormat:{kind:'flyway'}},baseline:{sanitizationPolicy:'privacy.json'},application:{startCommand:'node app.mjs',proofCommand:'node proof.mjs'},runtime:{target:'sqlite',projectId:'sqlite-flyway-rehearsal'}};`,
  );
  if (source) {
    const db = new DatabaseSync(join(root, "source.sqlite"));
    db.exec(FLYWAY_SQLITE_HISTORY_TABLE_SQL);
    db.exec(CREATE_ITEMS);
    rows.forEach(([filename, text, options], index) =>
      insertRow(db, index + 1, filename, text, options),
    );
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

const HISTORY = `select installed_rank, version, description, type, script, checksum, installed_by, success from flyway_schema_history order by installed_rank`;
const expectedRow = (rank, filename, text) => {
  const [, version, name] = /^V(\d{14})__(.+)\.sql$/u.exec(filename);
  return {
    installed_rank: rank,
    version,
    description: name.replaceAll("_", " "),
    type: "SQL",
    script: filename,
    checksum: flywayChecksum(text),
    installed_by: "",
    success: 1,
  };
};

describe("SQLite worker Flyway rows", () => {
  it("creates Flyway's table only when it is missing and reads each row's digest", () => {
    const db = new DatabaseSync(":memory:");
    try {
      expect(readToolHistory(db, "flyway")).toEqual([]);
      createToolHistory(db, "flyway");
      createToolHistory(db, "flyway");
      expect(
        db
          .prepare(
            "select type, sql from sqlite_schema where tbl_name = 'flyway_schema_history' and sql is not null order by type desc",
          )
          .all(),
      ).toEqual([
        { type: "table", sql: FLYWAY_TABLE },
        { type: "index", sql: FLYWAY_INDEX },
      ]);
      insertRow(db, 1, FIRST, CREATE_ITEMS);
      insertRow(db, 2, SECOND, ADD_NOTE, { success: 0 });
      expect(readToolHistory(db, "flyway")).toEqual([
        flywaySqliteHistoryEntry({
          version: "20260101000000",
          script: FIRST,
          checksum: flywayChecksum(CREATE_ITEMS),
          success: 1,
        }),
        flywaySqliteHistoryEntry({
          version: "20260102000000",
          script: SECOND,
          checksum: flywayChecksum(ADD_NOTE),
          success: 0,
        }),
      ]);
      // A value of a type Flyway never writes is an empty entry.
      db.exec(
        "update flyway_schema_history set success = 'yes' where installed_rank = 2",
      );
      expect(readToolHistory(db, "flyway")[1]).toBe("");
      db.exec(
        "drop table flyway_schema_history; create table flyway_schema_history (id)",
      );
      expect(readToolHistory(db, "flyway")).toEqual([""]);
    } finally {
      db.close();
    }
  });
});

describe("SQLite Flyway files", () => {
  it("reads versioned files in version order and skips scripts Flyway never runs", async () => {
    const { root, loaded } = await project({ source: false });
    await writeFile(join(root, "db/migration", SECOND), ADD_NOTE);
    await writeFile(join(root, "db/migration/notes.md"), "not a migration");
    await writeFile(join(root, "db/migration/setup.sh"), "echo not run");
    expect(
      readSqliteMigrations(loaded).map(({ filename, version, name }) => ({
        filename,
        version,
        name,
      })),
    ).toEqual([
      { filename: FIRST, version: "20260101000000", name: "create_items" },
      { filename: SECOND, version: "20260102000000", name: "add_note" },
    ]);
  });

  it("refuses, by name, the files Flyway would read differently", async () => {
    const cases = [
      ["R__views.sql", /repeatable migration/u],
      ["U20260101000000__create_items.sql", /undo migration/u],
      ["B20260101000000__base.sql", /baseline migration/u],
      ["afterMigrate.sql", /afterMigrate callback/u],
      [`${FIRST}.conf`, /script configuration file/u],
      ["V20260102000000__add_note.sh", /script migration/u],
      ["V1__short.sql", /not 14 digits/u],
      ["V20260101000000__duplicate.sql", /same version/u],
      ["notes.sql", /not named V<version>__<description>\.sql/u],
    ];
    for (const [filename, message] of cases) {
      const { root, loaded } = await project({ source: false });
      await writeFile(join(root, "db/migration", filename), "select 1;\n");
      expect(() => readSqliteMigrations(loaded), filename).toThrow(
        expect.objectContaining({
          code: "FLYWAY_MIGRATION_UNREADABLE",
          message: expect.stringMatching(message),
        }),
      );
    }
    const { root, loaded } = await project({ source: false });
    await mkdir(join(root, "db/migration/nested"));
    expect(() => readSqliteMigrations(loaded)).toThrow(
      expect.objectContaining({
        code: "FLYWAY_MIGRATION_UNREADABLE",
        message: expect.stringMatching(/"nested", which is a subfolder/u),
      }),
    );
  });

  it("refuses a description SQLite history can't name, and a placeholder", async () => {
    const { root, loaded } = await project({ source: false });
    await writeFile(
      join(root, "db/migration/V20260102000000__add.note.sql"),
      ADD_NOTE,
    );
    expect(() => readSqliteMigrations(loaded)).toThrow(
      expect.objectContaining({
        code: "MIGRATION_NAME_UNSUPPORTED",
        expected: "VYYYYMMDDHHMMSS__description.sql",
      }),
    );
    const second = await project({ source: false });
    await writeFile(
      join(second.root, "db/migration", SECOND),
      "-- note\nalter table ${table} add column note text;\n",
    );
    expect(() => readSqliteMigrations(second.loaded)).toThrow(
      expect.objectContaining({
        code: "FLYWAY_MIGRATION_UNREADABLE",
        message: `The Flyway migration ${SECOND} uses a \${...} placeholder, which Flyway replaces before running; Rehearsal does not replace placeholders yet (line 2).`,
      }),
    );
  });
});

describe.skipIf(!qualified)("SQLite Flyway rehearsals", () => {
  it("writes Flyway's flyway_schema_history rows after each file", async () => {
    const { root, loaded } = await project();
    await writeLedger(root, loaded, 1);
    await createSqliteBaseline(loaded, {
      recordsPath: "source.sqlite",
      ledgerPath: "ledger.json",
    });
    await writeFile(join(root, "db/migration", SECOND), ADD_NOTE);
    const { database, invoke } = runtime(loaded);
    await invoke("reset");
    await invoke("migrate");
    await invoke("verify");
    expect(rows(database, HISTORY)).toEqual([
      expectedRow(1, FIRST, CREATE_ITEMS),
      expectedRow(2, SECOND, ADD_NOTE),
    ]);
    const [added] = rows(
      database,
      "select execution_time, typeof(execution_time) as kind, installed_on from flyway_schema_history where installed_rank = 2",
    );
    expect(added.kind).toBe("integer");
    expect(added.execution_time).toBeGreaterThanOrEqual(0);
    expect(added.installed_on).toMatch(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/u,
    );
    expect(rows(database, "select id, value, note from items")).toEqual([
      { id: 1, value: "seeded", note: null },
    ]);
  });

  it("creates Flyway's table and index for an empty ledger, as flyway migrate would", async () => {
    const { root, loaded } = await project({
      policy: { ...POLICY, tables: [] },
    });
    // A database Flyway never touched: no tables at all.
    const source = new DatabaseSync(join(root, "source.sqlite"));
    source.exec("drop table items; drop table flyway_schema_history; vacuum;");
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
        "select sql from sqlite_schema where tbl_name = 'flyway_schema_history' and sql is not null order by type desc",
      ),
    ).toEqual([{ sql: FLYWAY_TABLE }, { sql: FLYWAY_INDEX }]);
    expect(rows(database, HISTORY)).toEqual([
      expectedRow(1, FIRST, CREATE_ITEMS),
    ]);
  });

  it("refuses a baseline whose Flyway rows differ from the ledger or its files", async () => {
    const changed =
      "create table items (id integer primary key, value text);\n";
    for (const historyRows of [
      [],
      [[FIRST, changed]],
      [[FIRST, CREATE_ITEMS, { success: 0 }]],
      [
        [FIRST, CREATE_ITEMS],
        [SECOND, ADD_NOTE],
      ],
    ]) {
      const { root, loaded } = await project({ rows: historyRows });
      await writeLedger(root, loaded, 1);
      await expect(
        createSqliteBaseline(loaded, {
          recordsPath: "source.sqlite",
          ledgerPath: "ledger.json",
        }),
      ).rejects.toMatchObject({
        code: "SQLITE_TOOL_HISTORY_MISMATCH",
        category: "baseline_invalid",
        message:
          "The Flyway flyway_schema_history table in the baseline records does not match the migration ledger, which lists 1 migration, so Flyway would treat a different set as applied or refuse a changed file.",
      });
      expect(() => readSqliteBaseline(loaded)).toThrow();
    }
  });

  it("refuses a sandbox whose Flyway rows no longer match, and resets clean", async () => {
    const { root, loaded } = await project();
    await writeLedger(root, loaded, 1);
    await createSqliteBaseline(loaded, {
      recordsPath: "source.sqlite",
      ledgerPath: "ledger.json",
    });
    const { database, invoke } = runtime(loaded);
    await invoke("reset");
    const db = new DatabaseSync(database);
    db.exec("update flyway_schema_history set checksum = checksum + 1");
    db.close();
    await expect(invoke("verify")).rejects.toMatchObject({
      code: "SQLITE_TOOL_HISTORY_MISMATCH",
      message:
        "Flyway's flyway_schema_history table differs from the migrations Rehearsal applied.",
    });
    await invoke("reset");
    expect((await invoke("verify")).state).toBe("running");
  });

  it("reports a failing statement on the file's own line and keeps no row", async () => {
    const { root, loaded } = await project();
    await writeLedger(root, loaded, 1);
    await createSqliteBaseline(loaded, {
      recordsPath: "source.sqlite",
      ledgerPath: "ledger.json",
    });
    await writeFile(
      join(root, "db/migration/V20260102000000__bad.sql"),
      "-- a note\n\nalter table items add column note text;\nalter table missing add column x text;\n",
    );
    const { database, invoke } = runtime(loaded);
    await invoke("reset");
    await expect(invoke("migrate")).rejects.toMatchObject({
      code: "SQLITE_MIGRATION_FAILED",
      refusal: {
        filename: "V20260102000000__bad.sql",
        statement: 2,
        line: 4,
        reason: "missing-table",
      },
    });
    await invoke("reset");
    expect(rows(database, HISTORY)).toEqual([
      expectedRow(1, FIRST, CREATE_ITEMS),
    ]);
  });

  it("drafts Flyway's history with the records and keeps it in the drafted policy", async () => {
    const { root, loaded } = await project({ source: false, policy: null });
    await writeFile(join(root, "db/migration", SECOND), ADD_NOTE);
    const draft = await draftSqliteBaseline(loaded, {
      through: FIRST,
      write: true,
    });
    expect(
      draft.tables.find((table) => table.name === "flyway_schema_history"),
    ).toMatchObject({ seeded: true, rowCount: 1 });
    expect(rows(join(root, "rehearsal/synthetic.sqlite"), HISTORY)).toEqual([
      expectedRow(1, FIRST, CREATE_ITEMS),
    ]);
    const policy = JSON.parse(
      await readFile(join(root, "privacy.json"), "utf8"),
    );
    expect(
      policy.tables.find((table) => table.name === "flyway_schema_history"),
    ).toEqual({
      name: "flyway_schema_history",
      columns: HISTORY_COLUMNS.map((name) => ({ name, action: "KEEP" })),
    });
    await createSqliteBaseline(loaded, {
      recordsPath: "rehearsal/synthetic.sqlite",
      ledgerPath: "rehearsal/sqlite-ledger.json",
    });
    const { database, invoke } = runtime(loaded);
    await invoke("reset");
    await invoke("migrate");
    expect(rows(database, HISTORY)).toEqual([
      expectedRow(1, FIRST, CREATE_ITEMS),
      expectedRow(2, SECOND, ADD_NOTE),
    ]);
  });
});
