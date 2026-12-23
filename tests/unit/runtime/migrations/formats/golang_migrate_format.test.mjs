import { afterEach, describe, expect, it } from "vitest";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  GOLANG_MIGRATE_NAMING,
  golangMigrateHistoryRow,
  golangMigrateUpScript,
} from "../../../../../dist/src/runtime/migrations/formats/golang_migrate_format.mjs";
import { psqlOneQuery } from "../../../../../dist/src/runtime/migrations/formats/psql_one_query.mjs";
import { migrationFileNaming } from "../../../../../dist/src/runtime/migrations/formats/migration_file_naming.mjs";
import {
  PLAIN_SQL_MIGRATION_NAMING,
  readMigrationFileInventory,
} from "../../../../../dist/src/runtime/migrations/migration_history.mjs";
import { readPsqlQueryLine } from "../../../../../dist/src/runtime/migrations/migration_failure_location.mjs";
import { createUnitTemporaryDirectory } from "../../../../helpers/unit_temporary_global.mjs";

const roots = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

const folder = async (files) => {
  const root = await createUnitTemporaryDirectory("rehearsal-golang-migrate-");
  roots.push(root);
  const directory = join(root, "migrations");
  await mkdir(directory);
  for (const [name, text] of Object.entries(files))
    await writeFile(join(directory, name), text);
  return pathToFileURL(`${directory}/`);
};
const read = (directory) =>
  readMigrationFileInventory(directory, { naming: GOLANG_MIGRATE_NAMING });

describe("golang-migrate file naming", () => {
  it("reads the up files in version order and skips down files and other files", async () => {
    const directory = await folder({
      "20260101000100_add_description.up.sql":
        "alter table widgets add c text;\n",
      "20260101000100_add_description.down.sql":
        "alter table widgets drop c;\n",
      "20260101000000_create_widgets.up.sql": "create table widgets ();\n",
      "README.md": "notes",
    });
    const entries = await read(directory);
    expect(
      entries.map(({ version, name, filename }) => [version, name, filename]),
    ).toEqual([
      [
        "20260101000000",
        "create_widgets",
        "20260101000000_create_widgets.up.sql",
      ],
      [
        "20260101000100",
        "add_description",
        "20260101000100_add_description.up.sql",
      ],
    ]);
    // The plain SQL rule reads both files of a version and refuses the pair.
    await expect(readMigrationFileInventory(directory)).rejects.toThrow(
      /duplicate migration 20260101000100/u,
    );
  });

  it("keeps a name with dots, as golang-migrate does", async () => {
    const entries = await read(
      await folder({ "20260101000000_add.widgets.v2.up.sql": "select 1;\n" }),
    );
    expect(entries[0]).toMatchObject({ name: "add.widgets.v2" });
  });

  it.each([
    [
      "a SQL file golang-migrate would skip",
      { "20260101000000_create_widgets.sql": "select 1;\n" },
      "golang-migrate would skip",
    ],
    [
      "an up file that is not SQL",
      { "20260101000000_seed.up.json": "{}" },
      "only .sql files can be rehearsed",
    ],
    [
      "a backup golang-migrate would still run",
      { "20260101000000_seed.up.sql.bak": "select 1;\n" },
      "only .sql files can be rehearsed",
    ],
    [
      "a sequential version",
      { "000001_create_widgets.up.sql": "select 1;\n" },
      "not 14 digits",
    ],
    [
      "two up files for one version",
      {
        "20260101000000_a.up.sql": "select 1;\n",
        "20260101000000_b.up.sql": "select 2;\n",
      },
      "same version and direction",
    ],
    [
      "a down file without an up file",
      {
        "20260101000000_a.up.sql": "select 1;\n",
        "20260101000100_b.down.sql": "select 2;\n",
      },
      "down migration without an up file",
    ],
  ])("refuses %s before reading any SQL", async (_label, files, problem) => {
    const failure = await read(await folder(files)).catch((error) => error);
    expect(failure).toMatchObject({
      code: "GOLANG_MIGRATE_MIGRATION_UNREADABLE",
      refused: "No migration SQL was started.",
    });
    expect(failure.message).toContain(problem);
  });

  it("follows the configured format", () => {
    expect(migrationFileNaming({ kind: "golang-migrate" })).toBe(
      GOLANG_MIGRATE_NAMING,
    );
    expect(migrationFileNaming({ kind: "dbmate" })).toBe(
      PLAIN_SQL_MIGRATION_NAMING,
    );
    expect(migrationFileNaming(undefined)).toBe(PLAIN_SQL_MIGRATION_NAMING);
  });
});

describe("golang-migrate up script", () => {
  it("marks the version dirty, sends the file as one query, then marks it clean", () => {
    expect(
      golangMigrateUpScript({
        text: "create table widgets (v text);\ninsert into widgets values ('it''s a\\b');\n",
        version: "20260101000000",
        recordHistory: true,
      }).split("\n"),
    ).toEqual([
      "begin; truncate schema_migrations; insert into schema_migrations (version, dirty) values (20260101000000, true); commit;",
      "select E'create table widgets (v text);\\ninsert into widgets values (''it''''s a\\\\b'');\\n' \\gexec",
      "begin; truncate schema_migrations; insert into schema_migrations (version, dirty) values (20260101000000, false); commit;",
      "",
    ]);
  });

  it("writes no history for a draft", () => {
    expect(
      golangMigrateUpScript({
        text: "select 1;",
        version: "20260101000000",
        recordHistory: false,
      }),
    ).toBe("select E'select 1;' \\gexec\n");
  });

  it("refuses a version that is not 14 digits", () => {
    for (const version of ["1", "2026010100000x", "20260101000000; drop"])
      expect(() =>
        golangMigrateUpScript({ text: "", version, recordHistory: true }),
      ).toThrow(/14 digits/u);
  });

  it("names the row golang-migrate keeps", () => {
    expect(golangMigrateHistoryRow([])).toBe("");
    expect(golangMigrateHistoryRow(["20260101000000", "20260101000100"])).toBe(
      "20260101000100:false",
    );
  });

  it("escapes carriage returns, newlines, quotes and backslashes onto one line", () => {
    expect(psqlOneQuery("a\r\nb'\\c")).toBe(
      "select E'a\\r\\nb''\\\\c' \\gexec",
    );
  });
});

describe("psql's LINE n: for a file sent as one query", () => {
  it("reads the line under the only error", () => {
    expect(
      readPsqlQueryLine(
        'psql:<stdin>:2: ERROR:  42601: syntax error at or near "selec"\nLINE 3: selec 1;\n        ^\nLOCATION:  scanner_yyerror, scan.l:1244',
      ),
    ).toBe(3);
  });

  it("is unknown without a position, or with more than one error", () => {
    expect(
      readPsqlQueryLine(
        "psql:<stdin>:2: ERROR:  23502: null value\nDETAIL:  Failing row",
      ),
    ).toBeNull();
    expect(
      readPsqlQueryLine(
        "psql:<stdin>:2: ERROR:  42601: a\nLINE 3: x\npsql:<stdin>:4: ERROR:  42601: b\nLINE 1: y",
      ),
    ).toBeNull();
    expect(readPsqlQueryLine("LINE 3: not under an error")).toBeNull();
  });
});
