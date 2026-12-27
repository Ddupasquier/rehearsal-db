import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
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
import { DRIZZLE_SQLITE_HISTORY_TABLE_SQL } from "../../../../dist/src/runtime/migrations/formats/drizzle_sqlite_format.mjs";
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

// The files drizzle-kit 0.31.11 generates for this schema, byte for byte.
const CREATE_BOOKS =
  "CREATE TABLE `books` (\n\t`id` integer PRIMARY KEY NOT NULL,\n\t`title` text NOT NULL\n);\n";
const ADD_ISBN =
  "CREATE TABLE `authors` (\n\t`id` integer PRIMARY KEY NOT NULL,\n\t`name` text NOT NULL\n);\n--> statement-breakpoint\nALTER TABLE `books` ADD `isbn` text;";
const FIRST = { tag: "0000_create_books", when: 1798326992204 };
const SECOND = { tag: "0001_add_isbn", when: 1798327000969 };
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
// drizzle-orm 0.45.4's table, as sqlite_schema stores it in a Drizzle-built file.
const DRIZZLE_TABLE = `CREATE TABLE "__drizzle_migrations" (
\t\t\t\tid SERIAL PRIMARY KEY,
\t\t\t\thash text NOT NULL,
\t\t\t\tcreated_at numeric
\t\t\t)`;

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
      name: "__drizzle_migrations",
      columns: ["id", "hash", "created_at"].map((name) => ({
        name,
        action: "KEEP",
      })),
    },
  ],
};

/** The journal drizzle-kit generate writes for these entries. */
const journal = (entries, dialect = "sqlite") =>
  JSON.stringify(
    {
      version: "7",
      dialect,
      entries: entries.map(({ tag, when }, idx) => ({
        idx,
        version: "6",
        when,
        tag,
        breakpoints: true,
      })),
    },
    null,
    2,
  );

const writeJournal = (root, entries, dialect) =>
  writeFile(
    join(root, "drizzle/meta/_journal.json"),
    journal(entries, dialect),
  );

/** Add a migration file and its journal entry, as drizzle-kit generate does. */
const addMigration = async (root, entries, entry, sql) => {
  await writeFile(join(root, "drizzle", `${entry.tag}.sql`), sql);
  await writeJournal(root, [...entries, entry]);
};

/**
 * A Drizzle project whose local database drizzle-orm's migrator built: the first
 * migration is applied and recorded in __drizzle_migrations, with one book the
 * application wrote.
 */
const project = async ({
  first = CREATE_BOOKS,
  seed = "INSERT INTO books (id, title) VALUES (1, 'Dune')",
  rows = [[sha256(first), FIRST.when]],
  source = true,
  policy = POLICY,
} = {}) => {
  const root = await mkdtemp(join(tmpdir(), "sqlite-drizzle-"));
  roots.push(root);
  await mkdir(join(root, "drizzle/meta"), { recursive: true });
  await writeFile(join(root, "drizzle", `${FIRST.tag}.sql`), first);
  await writeJournal(root, [FIRST]);
  await writeFile(
    join(root, "rehearsal.config.mjs"),
    `export default {schemaVersion:1,project:{name:'sqlite-drizzle'},sqlite:{sourceDatabase:'local.sqlite',migrationDirectory:'drizzle',migrationFormat:{kind:'drizzle'}},baseline:{sanitizationPolicy:'privacy.json'},application:{startCommand:'node app.mjs',proofCommand:'node proof.mjs'},runtime:{target:'sqlite',projectId:'sqlite-drizzle-rehearsal'}};`,
  );
  if (source) {
    const db = new DatabaseSync(join(root, "local.sqlite"));
    db.exec(DRIZZLE_SQLITE_HISTORY_TABLE_SQL);
    db.exec(first.replaceAll("--> statement-breakpoint", ""));
    db.exec(seed);
    for (const [hash, when] of rows)
      db.prepare(
        'INSERT INTO "__drizzle_migrations" ("hash", "created_at") VALUES(?, ?)',
      ).run(hash, when);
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

const HISTORY =
  "select id, hash, created_at, typeof(created_at) as type from __drizzle_migrations order by created_at";
const row = (sql, { when }) => ({
  id: null,
  hash: sha256(sql),
  created_at: when,
  type: "integer",
});

describe("Drizzle migration format configuration", () => {
  it("is a SQLite format, refused for PostgreSQL with the migrationTool to use instead", () => {
    expect(normalizeSqliteMigrationFormat({ kind: "drizzle" })).toEqual({
      kind: "drizzle",
    });
    expect(() =>
      normalizeSqliteMigrationFormat({ kind: "drizzle", table: "x" }),
    ).toThrow(/table/u);
    expect(() => normalizeMigrationFormat({ kind: "drizzle" })).toThrow(
      /"drizzle" is for SQLite only\. On PostgreSQL, Rehearsal runs Drizzle Kit itself: set config\.postgresql\.migrationTool/u,
    );
  });
});

describe("SQLite worker Drizzle rows", () => {
  it("creates drizzle-orm's table once and reads each row's hash and time in created_at order", () => {
    const db = new DatabaseSync(":memory:");
    try {
      expect(readToolHistory(db, "drizzle")).toEqual([]);
      createToolHistory(db, "drizzle");
      createToolHistory(db, "drizzle");
      expect(
        db
          .prepare(
            "select sql from sqlite_schema where tbl_name = '__drizzle_migrations' and sql is not null",
          )
          .all(),
      ).toEqual([{ sql: DRIZZLE_TABLE }]);
      const insert = db.prepare(
        'INSERT INTO "__drizzle_migrations" ("hash", "created_at") VALUES(?, ?)',
      );
      insert.run(sha256(ADD_ISBN), SECOND.when);
      insert.run(sha256(CREATE_BOOKS), FIRST.when);
      expect(readToolHistory(db, "drizzle")).toEqual([
        `${sha256(CREATE_BOOKS)}:${FIRST.when}`,
        `${sha256(ADD_ISBN)}:${SECOND.when}`,
      ]);
      // A value of a type or shape drizzle-orm never writes is an empty entry.
      for (const change of [
        "set hash = 'abc'",
        "set hash = x'00'",
        "set created_at = 'soon'",
      ]) {
        db.exec("savepoint s");
        db.exec(
          `update __drizzle_migrations ${change} where created_at = ${SECOND.when}`,
        );
        expect(readToolHistory(db, "drizzle"), change).toContain("");
        db.exec("rollback to s; release s");
      }
      db.exec(
        "drop table __drizzle_migrations; create table __drizzle_migrations (other)",
      );
      expect(readToolHistory(db, "drizzle")).toEqual([""]);
    } finally {
      db.close();
    }
  });
});

describe("SQLite Drizzle folders", () => {
  it("reads the journal's migrations in its order, with each when as the version", async () => {
    const { root, loaded } = await project({ source: false });
    await addMigration(root, [FIRST], SECOND, ADD_ISBN);
    await writeFile(join(root, "drizzle/README.md"), "not a migration");
    // drizzle-orm reads only <tag>.sql at the top of the folder.
    await mkdir(join(root, "drizzle/0002_notes"));
    await writeFile(
      join(root, "drizzle/0002_notes/migration.sql"),
      "select 1;",
    );
    expect(
      readSqliteMigrations(loaded).map(({ filename, version, name }) => ({
        filename,
        version,
        name,
      })),
    ).toEqual([
      {
        filename: `${FIRST.tag}.sql`,
        version: `0${FIRST.when}`,
        name: FIRST.tag,
      },
      {
        filename: `${SECOND.tag}.sql`,
        version: `0${SECOND.when}`,
        name: SECOND.tag,
      },
    ]);
  });

  it("refuses, by name, a journal or folder that drizzle-orm would apply differently", async () => {
    const cases = [
      [
        async (root) => rm(join(root, "drizzle/meta/_journal.json")),
        /has no meta\/_journal\.json/u,
      ],
      [
        async (root) =>
          writeFile(join(root, "drizzle/meta/_journal.json"), "{not json"),
        /needs the sqlite or turso dialect/u,
      ],
      [
        async (root) => writeJournal(root, [FIRST], "postgresql"),
        /needs the sqlite or turso dialect/u,
      ],
      [async (root) => writeJournal(root, []), /between 1 and 1,000 entries/u],
      [
        async (root) => writeJournal(root, [{ tag: "../escape", when: 1 }]),
        /an entry Rehearsal doesn't read in meta\/_journal\.json, "\.\.\/escape"/u,
      ],
      [
        async (root) => writeJournal(root, [{ tag: FIRST.tag, when: 1.5 }]),
        /a when in milliseconds/u,
      ],
      [
        async (root) => writeJournal(root, [FIRST, FIRST]),
        /lists "0000_create_books" twice/u,
      ],
      [
        async (root) =>
          addMigration(
            root,
            [FIRST],
            { ...SECOND, when: FIRST.when },
            ADD_ISBN,
          ),
        /lists "0001_add_isbn" in meta\/_journal\.json with a when no later than the entry before it/u,
      ],
      [
        async (root) => writeJournal(root, [FIRST, SECOND]),
        /but has no 0001_add_isbn\.sql/u,
      ],
      [
        async (root) =>
          writeFile(join(root, "drizzle/0001_manual.sql"), "select 1;"),
        /has "0001_manual\.sql", which meta\/_journal\.json doesn't list/u,
      ],
    ];
    for (const [change, message] of cases) {
      const { root, loaded } = await project({ source: false });
      await change(root);
      expect(() => readSqliteMigrations(loaded), String(message)).toThrow(
        expect.objectContaining({
          code: "DRIZZLE_MIGRATION_UNREADABLE",
          message: expect.stringMatching(message),
        }),
      );
    }
  });
});

describe.skipIf(!qualified)("SQLite Drizzle rehearsals", () => {
  it("applies each section and writes drizzle-orm's row after each migration", async () => {
    const { root, loaded } = await project();
    await writeLedger(root, loaded, 1);
    await createSqliteBaseline(loaded, {
      recordsPath: "local.sqlite",
      ledgerPath: "ledger.json",
    });
    await addMigration(root, [FIRST], SECOND, ADD_ISBN);
    const { database, invoke } = runtime(loaded);
    await invoke("reset");
    await invoke("migrate");
    await invoke("verify");
    expect(rows(database, HISTORY)).toEqual([
      row(CREATE_BOOKS, FIRST),
      row(ADD_ISBN, SECOND),
    ]);
    expect(rows(database, "select id, title, isbn from books")).toEqual([
      { id: 1, title: "Dune", isbn: null },
    ]);
    expect(rows(database, "select count(*) as n from authors")).toEqual([
      { n: 0 },
    ]);
  });

  it("creates drizzle-orm's table for an empty ledger, as the first migrate would", async () => {
    const { root, loaded } = await project({
      policy: { ...POLICY, tables: [] },
    });
    const source = new DatabaseSync(join(root, "local.sqlite"));
    source.exec("drop table books; drop table __drizzle_migrations; vacuum;");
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
        "select sql from sqlite_schema where tbl_name = '__drizzle_migrations' and sql is not null",
      ),
    ).toEqual([{ sql: DRIZZLE_TABLE }]);
    expect(rows(database, HISTORY)).toEqual([row(CREATE_BOOKS, FIRST)]);
  });

  it("refuses a baseline whose Drizzle rows differ from the ledger", async () => {
    for (const history of [
      [],
      // An edited file: drizzle-orm records the hash it applied.
      [[sha256(`${CREATE_BOOKS}\n`), FIRST.when]],
      [[sha256(CREATE_BOOKS), FIRST.when + 1]],
      [
        [sha256(CREATE_BOOKS), FIRST.when],
        [sha256(ADD_ISBN), SECOND.when],
      ],
    ]) {
      const { root, loaded } = await project({ rows: history });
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
          "The Drizzle __drizzle_migrations table in the baseline records does not match the migration ledger, which lists 1 migration, so Drizzle would treat a different set as applied.",
      });
      expect(() => readSqliteBaseline(loaded)).toThrow();
    }
  });

  it("refuses a sandbox whose Drizzle rows no longer match, and resets clean", async () => {
    const { root, loaded } = await project();
    await writeLedger(root, loaded, 1);
    await createSqliteBaseline(loaded, {
      recordsPath: "local.sqlite",
      ledgerPath: "ledger.json",
    });
    const { database, invoke } = runtime(loaded);
    await invoke("reset");
    const db = new DatabaseSync(database);
    db.exec("update __drizzle_migrations set created_at = created_at + 1");
    db.close();
    await expect(invoke("verify")).rejects.toMatchObject({
      code: "SQLITE_TOOL_HISTORY_MISMATCH",
      message:
        "Drizzle's __drizzle_migrations table differs from the migrations Rehearsal applied.",
    });
    await invoke("reset");
    expect((await invoke("verify")).state).toBe("running");
  });

  it("refuses a section drizzle-orm can't send as one statement, on the file's own line", async () => {
    const cases = [
      [
        "ALTER TABLE `books` ADD `isbn` text;\n--> statement-breakpoint\n-- two at once\nCREATE TABLE a (id);\nCREATE TABLE b (id);\n",
        { statement: 2, line: 4, reason: "section-statements" },
      ],
      [
        "ALTER TABLE `books` ADD `isbn` text;\n--> statement-breakpoint\n\n",
        { statement: 2, line: 2, reason: "section-statements" },
      ],
      [
        "ALTER TABLE `books` ADD `isbn` text;\n--> statement-breakpoint\n\nALTER TABLE missing ADD `x` text;",
        { statement: 2, line: 4, reason: "missing-table" },
      ],
    ];
    for (const [sql, refusal] of cases) {
      const { root, loaded } = await project();
      await writeLedger(root, loaded, 1);
      await createSqliteBaseline(loaded, {
        recordsPath: "local.sqlite",
        ledgerPath: "ledger.json",
      });
      await addMigration(root, [FIRST], SECOND, sql);
      const { database, invoke } = runtime(loaded);
      await invoke("reset");
      await expect(invoke("migrate"), sql).rejects.toMatchObject({
        code: "SQLITE_MIGRATION_FAILED",
        refusal: { filename: `${SECOND.tag}.sql`, ...refusal },
      });
      await invoke("reset");
      expect(rows(database, HISTORY)).toEqual([row(CREATE_BOOKS, FIRST)]);
    }
  });

  it("rebuilds a table other rows refer to as drizzle-kit writes it, with foreign keys off until the file ends", async () => {
    const first = `${CREATE_BOOKS}--> statement-breakpoint\nCREATE TABLE \`loans\` (\n\t\`id\` integer PRIMARY KEY NOT NULL,\n\t\`book_id\` integer NOT NULL,\n\tFOREIGN KEY (\`book_id\`) REFERENCES \`books\`(\`id\`) ON UPDATE no action ON DELETE no action\n);\n`;
    const policy = {
      ...POLICY,
      tables: [
        ...POLICY.tables,
        {
          name: "loans",
          columns: ["id", "book_id"].map((name) => ({ name, action: "KEEP" })),
        },
      ],
    };
    const project_ = () =>
      project({
        first,
        seed: "INSERT INTO books (id, title) VALUES (1, 'Dune'), (2, 'Emma'); INSERT INTO loans (id, book_id) VALUES (1, 1), (2, 2);",
        policy,
      });
    // drizzle-kit 0.31.11's file for making books.title nullable.
    const REBUILD =
      'PRAGMA foreign_keys=OFF;--> statement-breakpoint\nCREATE TABLE `__new_books` (\n\t`id` integer PRIMARY KEY NOT NULL,\n\t`title` text\n);\n--> statement-breakpoint\nINSERT INTO `__new_books`("id", "title") SELECT "id", "title" FROM `books`;--> statement-breakpoint\nDROP TABLE `books`;--> statement-breakpoint\nALTER TABLE `__new_books` RENAME TO `books`;--> statement-breakpoint\nPRAGMA foreign_keys=ON;';
    {
      const { root, loaded } = await project_();
      await writeLedger(root, loaded, 1);
      await createSqliteBaseline(loaded, {
        recordsPath: "local.sqlite",
        ledgerPath: "ledger.json",
      });
      await addMigration(root, [FIRST], SECOND, REBUILD);
      const { database, invoke } = runtime(loaded);
      await invoke("reset");
      await invoke("migrate");
      await invoke("verify");
      expect(rows(database, HISTORY)).toEqual([
        row(first, FIRST),
        row(REBUILD, SECOND),
      ]);
      expect(rows(database, "select id, book_id from loans")).toEqual([
        { id: 1, book_id: 1 },
        { id: 2, book_id: 2 },
      ]);
      expect(
        rows(
          database,
          "select \"notnull\" as n from pragma_table_info('books') where name = 'title'",
        ),
      ).toEqual([{ n: 0 }]);
    }
    // A row left referring to a missing one is refused once the file has run.
    for (const [sql, refusal] of [
      [
        "DELETE FROM `books` WHERE `id` = 2;--> statement-breakpoint\nALTER TABLE `books` ADD `isbn` text;",
        { statement: 2, line: 2, reason: "foreign-key-check" },
      ],
      [
        "PRAGMA defer_foreign_keys=ON;--> statement-breakpoint\nALTER TABLE `books` ADD `isbn` text;",
        { statement: 1, line: 1, reason: "not-allowed" },
      ],
    ]) {
      const { root, loaded } = await project_();
      await writeLedger(root, loaded, 1);
      await createSqliteBaseline(loaded, {
        recordsPath: "local.sqlite",
        ledgerPath: "ledger.json",
      });
      await addMigration(root, [FIRST], SECOND, sql);
      const { database, invoke } = runtime(loaded);
      await invoke("reset");
      await expect(invoke("migrate"), sql).rejects.toMatchObject({
        code: "SQLITE_MIGRATION_FAILED",
        refusal: { filename: `${SECOND.tag}.sql`, ...refusal },
      });
      await invoke("reset");
      expect(rows(database, "select count(*) as n from books")).toEqual([
        { n: 2 },
      ]);
    }
  });

  it("drafts Drizzle's history with the records and keeps it in the drafted policy", async () => {
    const { root, loaded } = await project({ source: false, policy: null });
    await addMigration(root, [FIRST], SECOND, ADD_ISBN);
    const draft = await draftSqliteBaseline(loaded, {
      through: `${FIRST.tag}.sql`,
      write: true,
    });
    expect(
      draft.tables.find((table) => table.name === "__drizzle_migrations"),
    ).toMatchObject({ seeded: true, rowCount: 1 });
    expect(rows(join(root, "rehearsal/synthetic.sqlite"), HISTORY)).toEqual([
      row(CREATE_BOOKS, FIRST),
    ]);
    const policy = JSON.parse(
      await readFile(join(root, "privacy.json"), "utf8"),
    );
    expect(
      policy.tables.find((table) => table.name === "__drizzle_migrations"),
    ).toEqual({
      name: "__drizzle_migrations",
      columns: ["id", "hash", "created_at"].map((name) => ({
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
      row(CREATE_BOOKS, FIRST),
      row(ADD_ISBN, SECOND),
    ]);
  });
});
