import { afterEach, describe, expect, it } from "vitest";
import { crc32 } from "node:zlib";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertFlywayCandidateFinishes,
  assertFlywayMigrations,
  FLYWAY_NAMING,
  flywayChecksum,
  flywayHistoryRows,
  flywayMigrationScript,
} from "../../../../../dist/src/runtime/migrations/formats/flyway_format.mjs";
import { parseFlywayMigration } from "../../../../../dist/src/runtime/migrations/formats/flyway_sql_parser.mjs";
import { migrationFileNaming } from "../../../../../dist/src/runtime/migrations/formats/migration_file_naming.mjs";
import { readMigrationFileInventory } from "../../../../../dist/src/runtime/migrations/migration_history.mjs";
import { createUnitTemporaryDirectory } from "../../../../helpers/unit_temporary_global.mjs";

const roots = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

const folder = async (files, subfolders = []) => {
  const root = await createUnitTemporaryDirectory("rehearsal-flyway-");
  roots.push(root);
  const directory = join(root, "migrations");
  await mkdir(directory);
  for (const [name, text] of Object.entries(files))
    await writeFile(join(directory, name), text);
  for (const name of subfolders) await mkdir(join(directory, name));
  return pathToFileURL(`${directory}/`);
};
const read = (directory) =>
  readMigrationFileInventory(directory, { naming: FLYWAY_NAMING });
const refusedName = async (filename, message) =>
  expect(read(await folder({ [filename]: "select 1;\n" }))).rejects.toThrow(
    message,
  );

describe("Flyway file naming", () => {
  it("reads versioned migrations in version order and ignores other files", async () => {
    const directory = await folder({
      "V20260101000100__add_description.sql":
        "alter table widgets add c text;\n",
      "V20260101000000__create_widgets.sql": "create table widgets ();\n",
      "README.md": "notes",
      "seed.sh": "echo not a migration",
    });
    const entries = await read(directory);
    expect(
      entries.map(({ version, name, filename }) => [version, name, filename]),
    ).toEqual([
      [
        "20260101000000",
        "create_widgets",
        "V20260101000000__create_widgets.sql",
      ],
      [
        "20260101000100",
        "add_description",
        "V20260101000100__add_description.sql",
      ],
    ]);
    expect(migrationFileNaming({ kind: "flyway" })).toBe(FLYWAY_NAMING);
  });

  it("refuses repeatable, undo and baseline migrations", async () => {
    await refusedName("R__refresh_view.sql", /repeatable migration/u);
    await refusedName("U20260101000000__drop.sql", /undo migration/u);
    await refusedName("B20260101000000__baseline.sql", /baseline migration/u);
  });

  it("refuses callbacks, script migrations and script configuration files", async () => {
    await refusedName("afterMigrate.sql", /afterMigrate callback/u);
    await refusedName("beforeEachMigrate__log.sql", /beforeEachMigrate/u);
    await refusedName("afterMigrate__notify.sh", /afterMigrate callback/u);
    await refusedName("V20260101000000__seed.sh", /script migration/u);
    await refusedName(
      "V20260101000000__create_widgets.sql.conf",
      /script configuration/u,
    );
  });

  it("refuses versions Rehearsal can't keep and names Flyway would skip", async () => {
    await refusedName("V1__create_widgets.sql", /not 14 digits/u);
    await refusedName("V1_2__create_widgets.sql", /not 14 digits/u);
    await refusedName("V20260101000000__.sql", /no description/u);
    await refusedName("V20260101000000.sql", /no description/u);
    await refusedName(
      "create_widgets.sql",
      /would skip because it is not named V<version>__<description>\.sql/u,
    );
  });

  it("refuses two migrations with one version", async () => {
    await expect(
      read(
        await folder({
          "V20260101000000__a.sql": "select 1;\n",
          "V20260101000000__b.sql": "select 2;\n",
        }),
      ),
    ).rejects.toThrow(/same version as "V20260101000000__a\.sql"/u);
  });

  it("refuses a subfolder, whose migrations Flyway would also read", async () => {
    await expect(
      read(
        await folder({ "V20260101000000__a.sql": "select 1;\n" }, ["archive"]),
      ),
    ).rejects.toThrow(/"archive", which is a subfolder/u);
    // A bounded inspection read refuses it too.
    await expect(
      readMigrationFileInventory(
        await folder({ "V20260101000000__a.sql": "select 1;\n" }, ["old"]),
        { naming: FLYWAY_NAMING, maximumDirectoryEntries: 10 },
      ),
    ).rejects.toThrow(/subfolder/u);
  });
});

describe("Flyway statements", () => {
  const split = (text) => parseFlywayMigration(text);

  it("splits at semicolons outside strings, comments, dollar quotes and BEGIN ATOMIC", () => {
    expect(
      split(
        [
          "-- create",
          "create table widgets (id int, name text default 'a;b');",
          "",
          "insert into widgets values (1, E'it\\'s;');",
          "/* a /* nested */ comment; */",
          "do $$ begin perform 1; end $$;",
          "create function n() returns int language sql",
          "begin atomic",
          "  select case when true then 1 else 2 end;",
          "end;",
          "select 1",
        ].join("\n"),
      ),
    ).toEqual({
      statements: [
        {
          sql: "create table widgets (id int, name text default 'a;b')",
          line: 2,
        },
        { sql: "insert into widgets values (1, E'it\\'s;')", line: 4 },
        { sql: "do $$ begin perform 1; end $$", line: 6 },
        {
          sql: "create function n() returns int language sql\nbegin atomic\n  select case when true then 1 else 2 end;\nend",
          line: 7,
        },
        { sql: "select 1", line: 11 },
      ],
      transactional: true,
      lockWaitLine: null,
    });
  });

  it("keeps Flyway's split for a lowercase e'' string, which Flyway reads without escapes", () => {
    expect(split("select e'a\\'b;c';").statements.map((s) => s.sql)).toEqual([
      "select e'a\\'b",
      // The last quote opens a string Flyway never closes.
      "c';",
    ]);
  });

  it("skips empty statements and comment-only files", () => {
    expect(split("-- nothing\n;;\n/* still nothing */\n")).toEqual({
      statements: [],
      transactional: true,
      lockWaitLine: null,
    });
    expect(split("\ufeffselect 1;").statements).toEqual([
      { sql: "select 1", line: 1 },
    ]);
  });

  it("runs a migration outside a transaction when Flyway would", () => {
    for (const sql of [
      "create index concurrently widgets_idx on widgets (name);",
      "CREATE UNIQUE INDEX CONCURRENTLY w on widgets (name);",
      "drop index concurrently widgets_idx;",
      "vacuum (verbose) widgets;",
      "reindex schema public;",
      "alter system set work_mem = '8MB';",
      "create database other;",
      "discard all;",
    ])
      expect(split(sql).transactional, sql).toBe(false);
    for (const sql of [
      "create index widgets_idx on widgets (name);",
      "alter type mood add value 'ok';",
      "reindex table widgets;",
      "select 'vacuum';",
    ])
      expect(split(sql).transactional, sql).toBe(true);
  });

  // Each case was run with Flyway 13.15.0 and its default transactional lock on
  // PostgreSQL 17: the first list hung, the second finished or ran in a transaction.
  it("finds statements that wait forever on Flyway's default transactional lock", () => {
    for (const sql of [
      "create index concurrently t_idx2 on t (id);",
      "CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS t_u ON t (id);",
      "reindex schema concurrently other;",
      "reindex (concurrently) schema public;",
      "reindex database concurrently postgres;",
      "reindex schema public;",
      "reindex database postgres;",
      "reindex system postgres;",
      "vacuum full;",
      "vacuum (full);",
      "vacuum (full, analyze) public.flyway_schema_history;",
      'VACUUM FULL "flyway_schema_history";',
    ])
      expect(split(sql).lockWaitLine, sql).toBe(1);
    for (const sql of [
      "drop index concurrently t_idx;",
      "vacuum;",
      "vacuum (verbose) widgets;",
      "vacuum full t;",
      "vacuum (full, analyze) t (id);",
      "vacuum (full false);",
      "create database other;",
      "create index t_idx on t (id);",
      "reindex table concurrently t;",
    ])
      expect(split(sql).lockWaitLine, sql).toBeNull();
    expect(
      split(
        "-- one at a time\nvacuum t;\ncreate index concurrently i on t (id);",
      ).lockWaitLine,
    ).toBe(3);
  });

  it("refuses what Flyway refuses and what Rehearsal can't send", () => {
    const problem = (text) => {
      try {
        split(text);
      } catch (error) {
        return [error.problem, error.line];
      }
      return null;
    };
    expect(
      problem(
        "create table a (id int);\n\ncreate index concurrently a_idx on a (id);\n",
      ),
    ).toEqual(["mixed_transactions", 3]);
    expect(
      problem(
        "create function f() returns int language sql\nbegin atomic select 1;",
      ),
    ).toEqual(["incomplete_statement", 1]);
    expect(
      problem("select 1;\ncopy widgets (id) from stdin;\n1\n\\.\n"),
    ).toEqual(["copy_from_stdin", 2]);
  });

  it("refuses placeholders and bad files before any database work, naming the file", () => {
    expect(() =>
      assertFlywayMigrations([
        { filename: "V20260101000000__a.sql", text: "select 1;\n" },
        {
          filename: "V20260101000100__b.sql",
          text: "select 1;\nselect '${schema}';\n",
        },
      ]),
    ).toThrow(
      /The Flyway migration V20260101000100__b\.sql uses a \$\{\.\.\.\} placeholder.*\(line 2\)/u,
    );
    expect(() =>
      assertFlywayMigrations([
        {
          filename: "V20260101000000__a.sql",
          text: "create table a (id int);\ncreate index concurrently i on a (id);",
        },
      ]),
    ).toThrow(/mixes statements.*\(line 2\)/u);
  });

  it("refuses a candidate that would hang under Flyway's transactional lock, but not an applied one", () => {
    const text = "-- index\ncreate index concurrently i on a (id);\n";
    // Flyway never runs an applied migration again, so the folder still reads.
    expect(() =>
      assertFlywayMigrations([{ filename: "V20260101000000__i.sql", text }]),
    ).not.toThrow();
    let refusal;
    try {
      assertFlywayCandidateFinishes("V20260101000000__i.sql", text);
    } catch (error) {
      refusal = error;
    }
    expect(refusal?.code).toBe("FLYWAY_TRANSACTIONAL_LOCK_WAIT");
    expect(refusal?.message).toMatch(
      /The Flyway migration V20260101000000__i\.sql runs outside a transaction.*postgresql\.transactional\.lock=true.*would hang \(line 2\)\./u,
    );
    expect(refusal?.message).not.toContain("create index");
    expect(refusal?.suggestions?.[0]).toMatch(
      /flyway\.postgresql\.transactional\.lock=false.*"transactionalLock": false/u,
    );
    expect(() =>
      assertFlywayCandidateFinishes(
        "V20260101000100__drop.sql",
        "drop index concurrently i;\n",
      ),
    ).not.toThrow();
    // Other problems keep their own refusal.
    expect(() =>
      assertFlywayCandidateFinishes(
        "V20260101000200__mixed.sql",
        "select 1;\ncreate index concurrently j on a (id);\n",
      ),
    ).toThrow(/mixes statements/u);
  });
});

describe("Flyway checksums and history", () => {
  it("computes Flyway's CRC-32 over lines without endings or a byte order mark", () => {
    expect(flywayChecksum("select 1;")).toBe(crc32("select 1;") | 0);
    expect(flywayChecksum("a\r\nb\nc\n")).toBe(crc32("abc") | 0);
    expect(flywayChecksum("a\nb\nc")).toBe(flywayChecksum("a\r\nb\r\nc\r\n"));
    expect(flywayChecksum("\ufeffa\nb")).toBe(flywayChecksum("a\nb"));
    expect(flywayChecksum("")).toBe(0);
    expect(flywayChecksum("é\n")).toBe(crc32(Buffer.from("é", "utf8")) | 0);
  });

  it("builds one query per statement inside a transaction, then Flyway's success row", () => {
    const { script } = flywayMigrationScript({
      text: "create table widgets (id int);\nselect 'it''s';\n",
      version: "20260101000000",
      name: "create_widgets",
      filename: "V20260101000000__create_widgets.sql",
      recordHistory: true,
    });
    const lines = script.split("\n");
    expect(lines.slice(0, 4)).toEqual([
      "select current_user as rehearsal_flyway_user, clock_timestamp() as rehearsal_flyway_started \\gset",
      "begin;",
      "select E'create table widgets (id int)' \\gexec",
      "select E'select ''it''''s''' \\gexec",
    ]);
    expect(lines[4]).toBe("set role :'rehearsal_flyway_user';");
    expect(lines[5]).toContain(
      "select coalesce(max(installed_rank), 0) + 1, '20260101000000', 'create widgets', 'SQL', 'V20260101000000__create_widgets.sql', ",
    );
    expect(lines[5]).toContain(
      `${flywayChecksum("create table widgets (id int);\nselect 'it''s';\n")}, :'rehearsal_flyway_user', floor(`,
    );
    expect(lines.slice(6)).toEqual(["commit;", ""]);
  });

  it("runs a migration outside a transaction without BEGIN and a draft without history", () => {
    const { script } = flywayMigrationScript({
      text: "create index concurrently i on widgets (id);\n",
      version: "20260101000000",
      name: "index",
      filename: "V20260101000000__index.sql",
      recordHistory: false,
    });
    expect(script).toBe(
      "select E'create index concurrently i on widgets (id)' \\gexec\n",
    );
    expect(() =>
      flywayMigrationScript({
        text: "select 1;",
        version: "1",
        name: "a",
        filename: "V1__a.sql",
        recordHistory: true,
      }),
    ).toThrow(/14 digits/u);
  });

  it("finds a failure's file line from psql's script line and LINE n", () => {
    const { failureLine } = flywayMigrationScript({
      text: "create table a (id int);\n\ninsert into a\n  values (1,\n  selec 2);\n",
      version: "20260101000000",
      name: "a",
      filename: "V20260101000000__a.sql",
      recordHistory: true,
    });
    // Script lines: 1 \gset, 2 begin, 3 first statement, 4 second statement.
    expect(
      failureLine(
        'psql:<stdin>:4: ERROR:  42601: syntax error at or near "2"\nLINE 3:   selec 2)\n          ^\n',
      ),
    ).toBe(5);
    expect(
      failureLine('psql:<stdin>:4: ERROR:  23502: null value in column "id"\n'),
    ).toBe(3);
    expect(failureLine("psql:<stdin>:2: ERROR:  25P02: aborted\n")).toBe(null);
    expect(failureLine("")).toBe(null);
  });

  it("describes the rows Flyway would hold", () => {
    expect(
      flywayHistoryRows([
        {
          version: "20260101000000",
          filename: "V20260101000000__a.sql",
          text: "select 1;",
        },
      ]),
    ).toBe(
      `20260101000000:V20260101000000__a.sql:${crc32("select 1;") | 0}:true`,
    );
    expect(flywayHistoryRows([])).toBe("");
  });
});
