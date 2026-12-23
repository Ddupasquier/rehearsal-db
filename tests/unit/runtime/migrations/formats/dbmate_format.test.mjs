import { describe, expect, it } from "vitest";
import {
  DbmateFormatError,
  assertDbmateMigrations,
  dbmateUpScript,
  dbmateUpSql,
  parseDbmateMigration,
} from "../../../../../dist/src/runtime/migrations/formats/dbmate_format.mjs";

const VERSION = "20260101000000";
const HISTORY = `insert into schema_migrations (version) values ('${VERSION}');`;
const problem = (text) => {
  try {
    parseDbmateMigration(text);
  } catch (error) {
    if (error instanceof DbmateFormatError) return error.problem;
    throw error;
  }
  return null;
};
const lineCount = (text) => text.split("\n").length;

describe("reading dbmate files as dbmate 2.39.0 does", () => {
  it("splits sections into up and down blocks and reads transaction:false", () => {
    const parsed = parseDbmateMigration(
      "-- header\n\n-- migrate:up\ncreate table a (id int);\n-- migrate:down\ndrop table a;\n" +
        "-- migrate:up transaction:false\ncreate index concurrently i on a (id);\n-- migrate:down\ndrop index i;\n",
    );
    expect(parsed.prefix).toBe("-- header\n\n");
    expect(parsed.sections).toEqual([
      {
        up: "-- migrate:up\ncreate table a (id int);\n",
        down: "-- migrate:down\ndrop table a;\n",
        transaction: true,
      },
      {
        up: "-- migrate:up transaction:false\ncreate index concurrently i on a (id);\n",
        down: "-- migrate:down\ndrop index i;\n",
        transaction: false,
      },
    ]);
  });

  it.each([
    ["-- migrate:up transaction:false", false],
    ["-- migrate:up   transaction:false   other:value", false],
    ["--migrate:up transaction:false", false],
    ["-- migrate:up transaction:true", true],
    ["-- migrate:up transaction:FALSE", true],
    ["-- migrate:up transaction:false:extra", true],
    ["-- migrate:up transaction", true],
    ["-- migrate:up", true],
  ])("reads the options of %j", (directive, transaction) => {
    expect(
      parseDbmateMigration(`${directive}\nselect 1;\n-- migrate:down\n`)
        .sections[0].transaction,
    ).toBe(transaction);
  });

  it.each([
    ["no up block", "create table a (id int);\n", "missing_up"],
    [
      "an indented directive",
      "  -- migrate:up\n-- migrate:down\n",
      "missing_up",
    ],
    ["a longer word", "-- migrate:upgrade\n-- migrate:down\n", "missing_up"],
    ["no down block", "-- migrate:up\nselect 1;\n", "missing_down"],
    [
      "SQL before the first up block",
      "create type t as enum ('a');\n-- migrate:up\n-- migrate:down\n",
      "statements_before_up",
    ],
    [
      "a block comment before the first up block",
      "/* note */\n-- migrate:up\n-- migrate:down\n",
      "statements_before_up",
    ],
    [
      "two down blocks in one section",
      "-- migrate:up\n-- migrate:down\nselect 1;\n-- migrate:down\n",
      "multiple_down",
    ],
    [
      "a second down block in one section and no down in another",
      "-- migrate:up\nselect 1;\n-- migrate:up\n-- migrate:down\n-- migrate:down\n",
      "multiple_down",
    ],
    [
      // Before the first up block, a down directive is only a comment line.
      "a down block before the up block",
      "-- migrate:down\n-- migrate:up\nselect 1;\n",
      "missing_down",
    ],
  ])("refuses %s", (_label, text, expected) => {
    expect(problem(text)).toBe(expected);
  });

  it("treats only a newline as a line break, as Go's (?m) does", () => {
    expect(problem("x\r-- migrate:up\n-- migrate:down\n")).toBe("missing_up");
    expect(problem("-- note\u2028-- migrate:up\n-- migrate:down\n")).toBe(
      "missing_up",
    );
    expect(
      parseDbmateMigration("-- migrate:up\r\nselect 1;\r\n-- migrate:down\r\n")
        .sections,
    ).toHaveLength(1);
  });

  it("drops a leading byte order mark", () => {
    expect(
      parseDbmateMigration("\ufeff-- migrate:up\n-- migrate:down\n").prefix,
    ).toBe("");
  });
});

describe("the up-only psql script", () => {
  it("wraps a transaction's block and records the version before COMMIT", () => {
    const text =
      "-- migrate:up\ncreate table t (id int);\n-- migrate:down\ndrop table t;\n";
    const script = dbmateUpScript({
      text,
      version: VERSION,
      recordHistory: true,
    });
    expect(script).toBe(
      `BEGIN;-- migrate:up\ncreate table t (id int);\n;${HISTORY}COMMIT;\n\n`,
    );
    expect(lineCount(script)).toBe(lineCount(text));
    expect(script).not.toContain("drop table");
  });

  it("sends a transaction:false block as one query and records the version after it", () => {
    const text =
      "-- migrate:up transaction:false\ncreate index concurrently i on t (id);\n-- migrate:down\ndrop index i;\n";
    const script = dbmateUpScript({
      text,
      version: VERSION,
      recordHistory: true,
    });
    expect(script).toBe(
      "select E'-- migrate:up transaction:false\\ncreate index concurrently i on t (id);\\n' \\gexec\n\n\n\n" +
        `\n${HISTORY}`,
    );
    // \gexec sits on the directive's line; the history row follows the file.
    expect(lineCount(script)).toBe(lineCount(text) + 1);
    expect(script).not.toContain("drop index");
  });

  it("records the version once, after the last section, and keeps every line number", () => {
    const text =
      "-- one\n-- migrate:up\nselect 1;\n-- migrate:down\nselect 2;\n" +
      "-- migrate:up\nselect 3;\n-- migrate:down\nselect 4;\n";
    const script = dbmateUpScript({
      text,
      version: VERSION,
      recordHistory: true,
    });
    expect(script.split(HISTORY)).toHaveLength(2);
    expect(script.indexOf(HISTORY)).toBeGreaterThan(script.indexOf("select 3"));
    expect(lineCount(script)).toBe(lineCount(text));
    const lines = script.split("\n");
    expect(lines[2]).toBe("select 1;");
    expect(lines[6]).toBe("select 3;");
    expect(script).not.toMatch(/select [24]/u);
    expect(lines[0]).toBe("");
  });

  it("records nothing for a draft", () => {
    const script = dbmateUpScript({
      text: "-- migrate:up transaction:false\nselect 1;\n-- migrate:down\n",
      version: VERSION,
      recordHistory: false,
    });
    expect(script).not.toContain("schema_migrations");
  });

  it("escapes quotes, backslashes and line breaks in a transaction:false block", () => {
    const script = dbmateUpScript({
      text: "-- migrate:up transaction:false\r\nselect E'a\\\\b', 'it''s';\r\n-- migrate:down\r\n",
      version: VERSION,
      recordHistory: false,
    });
    expect(script).toBe(
      "select E'-- migrate:up transaction:false\\r\\nselect E''a\\\\\\\\b'', ''it''''s'';\\r\\n' \\gexec\n\n\n",
    );
  });

  it("refuses a version that is not digits", () => {
    expect(() =>
      dbmateUpScript({
        text: "-- migrate:up\n-- migrate:down\n",
        version: "1'); drop table x; --",
        recordHistory: true,
      }),
    ).toThrow(/digits/u);
  });
});

describe("checking a folder before database work", () => {
  it("names the file and dbmate's rule, never the SQL", () => {
    let refusal;
    try {
      assertDbmateMigrations([
        {
          filename: "20260101000000_ok.sql",
          text: "-- migrate:up\n-- migrate:down\n",
        },
        {
          filename: "20260101000100_bad.sql",
          text: "-- migrate:up\ninsert into secrets values ('do-not-print');\n",
        },
      ]);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toMatchObject({
      name: "RehearsalError",
      code: "DBMATE_MIGRATION_UNREADABLE",
      category: "migration_verification_failure",
    });
    expect(refusal.message).toContain("20260101000100_bad.sql");
    expect(refusal.message).toContain("-- migrate:down");
    expect(JSON.stringify(refusal)).not.toContain("do-not-print");
    expect(refusal.message).not.toContain("do-not-print");
  });
});

describe("the up-only view for static review", () => {
  it("keeps each up block on its own lines and blanks everything else", () => {
    const text =
      "-- header\n-- migrate:up\nalter table a add column b int not null;\n-- migrate:down\nalter table a drop column b;\n" +
      "-- migrate:up transaction:false\ncreate index concurrently i on a (b);\n-- migrate:down\ndrop index i;\n";
    const view = dbmateUpSql("20260101000000_a.sql", text);
    expect(view).toBe(
      "\n-- migrate:up\nalter table a add column b int not null;\n\n\n" +
        "-- migrate:up transaction:false\ncreate index concurrently i on a (b);\n\n\n",
    );
    expect(lineCount(view)).toBe(lineCount(text));
    expect(view).not.toMatch(/drop/u);
  });

  it("refuses an unreadable file by name", () => {
    expect(() =>
      dbmateUpSql("20260101000000_a.sql", "-- migrate:up\nselect 1;\n"),
    ).toThrow(/20260101000000_a\.sql/u);
  });
});
