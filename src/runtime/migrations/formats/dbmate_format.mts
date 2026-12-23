/**
 * dbmate migration files, read the way dbmate 2.39.0 reads them
 * (`pkg/dbmate/migration.go`): one or more sections, each a `-- migrate:up` block
 * followed by a `-- migrate:down` block. Rehearsal runs only the up blocks, each in
 * its own transaction unless its directive says `transaction:false`, and records the
 * version in dbmate's own `schema_migrations` table after the last section, as
 * dbmate does.
 */
import { RehearsalError } from "../../../shared/diagnostics.mjs";

// Go's RE2 `\s` is exactly [\t\n\f\r ]; JavaScript's `\s` is wider.
const SPACE = "[\\t\\n\\f\\r ]";
const NOT_SPACE = "[^\\t\\n\\f\\r ]";
// Go's (?m)^ and $ match only around "\n"; JavaScript's m flag also matches
// around "\r", U+2028 and U+2029, so line boundaries are spelled out instead.
const directive = (word: "up" | "down") =>
  new RegExp(
    `(?<=^|\\n)--${SPACE}*migrate:${word}(?:${SPACE}*(?=\\n|$)|${SPACE}+${NOT_SPACE})`,
    "gu",
  );
const UP = directive("up");
const DOWN = directive("down");
const BLANK_LINE = new RegExp(`^${SPACE}*$`, "u");
const COMMENT_LINE = new RegExp(`^${SPACE}*--`, "u");
const BLOCK_DIRECTIVE = new RegExp(`^--${SPACE}*migrate:(?:up|down)`, "u");
const OPTION_SEPARATOR = new RegExp(`${SPACE}+`, "u");
// Go's strings.TrimSpace uses unicode.IsSpace, which differs from String#trim.
const GO_TRIM =
  /^[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/gu;

export type DbmateFormatProblem =
  "missing_up" | "missing_down" | "statements_before_up" | "multiple_down";

/** Each file dbmate refuses to parse, in Rehearsal's words. */
const PROBLEM_TEXT: Readonly<Record<DbmateFormatProblem, string>> = {
  missing_up: "has no `-- migrate:up` block",
  missing_down:
    "has a `-- migrate:up` block without a `-- migrate:down` block after it",
  statements_before_up: "has SQL before its first `-- migrate:up` block",
  multiple_down:
    "has a `-- migrate:down` block that does not follow its own `-- migrate:up`",
};

export class DbmateFormatError extends Error {
  constructor(readonly problem: DbmateFormatProblem) {
    super(`The dbmate migration ${PROBLEM_TEXT[problem]}.`);
    this.name = "DbmateFormatError";
  }
}

export interface DbmateSection {
  /** From the `-- migrate:up` directive up to the `-- migrate:down` directive. */
  readonly up: string;
  /** From the `-- migrate:down` directive to the next section or the end. */
  readonly down: string;
  readonly transaction: boolean;
}

export interface DbmateMigration {
  /** Blank and comment lines before the first section; never executed. */
  readonly prefix: string;
  readonly sections: readonly DbmateSection[];
}

const firstMatch = (text: string, expression: RegExp) => {
  expression.lastIndex = 0;
  const match = expression.exec(text);
  return match ? match.index : -1;
};

const matchCount = (text: string, expression: RegExp) =>
  [...text.matchAll(expression)].length;

/** dbmate reads options from the directive's own line, such as `transaction:false`. */
const readsTransaction = (block: string) => {
  const options = new Map<string, string>();
  const line = block
    .split("\n", 1)[0]!
    .replace(BLOCK_DIRECTIVE, "")
    .replace(GO_TRIM, "");
  if (line !== "")
    for (const pair of line.split(OPTION_SEPARATOR)) {
      const parts = pair.split(":");
      if (parts.length === 2) options.set(parts[0]!, parts[1]!);
    }
  return options.get("transaction") !== "false";
};

export const parseDbmateMigration = (text: string): DbmateMigration => {
  // Editors may start a UTF-8 file with a byte order mark; dbmate drops it.
  const contents = text.startsWith("\ufeff") ? text.slice(1) : text;
  const starts = [...contents.matchAll(UP)].map((match) => match.index);
  if (starts.length === 0) throw new DbmateFormatError("missing_up");
  const prefix = contents.slice(0, starts[0]);
  if (
    prefix
      .split("\n")
      .some((line) => !BLANK_LINE.test(line) && !COMMENT_LINE.test(line))
  )
    throw new DbmateFormatError("statements_before_up");
  const texts = starts.map((start, index) =>
    contents.slice(start, starts[index + 1] ?? contents.length),
  );
  // dbmate checks every section for a second down block before any for a missing one.
  if (texts.some((section) => matchCount(section, DOWN) > 1))
    throw new DbmateFormatError("multiple_down");
  const sections = texts.map((section) => {
    const down = firstMatch(section, DOWN);
    if (down === -1) throw new DbmateFormatError("missing_down");
    const up = section.slice(0, down);
    return Object.freeze({
      up,
      down: section.slice(down),
      transaction: readsTransaction(up),
    });
  });
  return Object.freeze({ prefix, sections: Object.freeze(sections) });
};

/** dbmate's history table, created in the current schema as dbmate creates it. */
export const DBMATE_HISTORY_TABLE_SQL =
  "create table if not exists schema_migrations (version varchar primary key);";

const lineBreaks = (text: string) => "\n".repeat(matchCount(text, /\n/gu));

/** One line of SQL text: an escape string holding the block, newlines included. */
const escapeString = (text: string) =>
  `E'${text.replace(/[\\'\n\r]/gu, (character) => ({ "\\": "\\\\", "'": "''", "\n": "\\n", "\r": "\\r" })[character]!)}'`;

/**
 * The psql script for one dbmate file's up blocks. Every line keeps its number, so
 * psql's `psql:<stdin>:<line>:` prefix still names a line of the file. A
 * transaction's block runs between BEGIN and COMMIT, with dbmate's history row
 * inserted before the last COMMIT. A `transaction:false` block reaches the server
 * as one query, as dbmate sends it, so statements that refuse to run in a
 * transaction block behave as they would under dbmate; psql reports its failure on
 * the block's directive line. Down blocks never run.
 */
export const dbmateUpScript = ({
  text,
  version,
  recordHistory,
}: {
  text: string;
  version: string;
  recordHistory: boolean;
}): string => {
  if (!/^\d+$/u.test(version))
    throw new Error("A dbmate migration version must be digits.");
  const { prefix, sections } = parseDbmateMigration(text);
  const history = recordHistory
    ? `insert into schema_migrations (version) values ('${version}');`
    : "";
  let script = lineBreaks(prefix);
  let trailing = "";
  sections.forEach((section, index) => {
    const last = index === sections.length - 1;
    if (section.transaction) {
      // The directive starts with `--`, so BEGIN shares its line; the leading `;`
      // ends a final statement that has no semicolon of its own.
      script += `BEGIN;${section.up};${last ? history : ""}COMMIT;${lineBreaks(section.down)}`;
      return;
    }
    // \gexec sends the selected text to the server as one query.
    script += `select ${escapeString(section.up)} \\gexec${lineBreaks(section.up)}${lineBreaks(section.down)}`;
    // dbmate records a non-transactional file's version after its SQL, outside it.
    if (last && history) trailing = `\n${history}`;
  });
  return `${script}${trailing}`;
};

/**
 * The SQL a rehearsal runs, for static review: each up block as written, with
 * every other line left blank so findings keep the file's line numbers.
 */
export const dbmateUpSql = (filename: string, text: string): string => {
  let parsed: DbmateMigration;
  try {
    parsed = parseDbmateMigration(text);
  } catch (error) {
    if (error instanceof DbmateFormatError)
      throw dbmateFormatRefusal(filename, error);
    throw error;
  }
  return (
    lineBreaks(parsed.prefix) +
    parsed.sections
      .map((section) => `${section.up}${lineBreaks(section.down)}`)
      .join("")
  );
};

/** Name the file and dbmate's rule; never the SQL. */
export const dbmateFormatRefusal = (
  filename: string,
  error: DbmateFormatError,
) =>
  new RehearsalError({
    category: "migration_verification_failure",
    code: "DBMATE_MIGRATION_UNREADABLE",
    message: `The dbmate migration ${filename} ${PROBLEM_TEXT[error.problem]}.`,
    refused: "No migration SQL was started.",
    suggestions: [
      "Give each section a `-- migrate:up` block followed by a `-- migrate:down` block, as dbmate requires, and keep only comments and blank lines before the first one.",
    ],
  });

/** Parse every file's sections before any database work begins. */
export const assertDbmateMigrations = (
  files: readonly { filename: string; text: string }[],
) => {
  for (const file of files)
    try {
      parseDbmateMigration(file.text);
    } catch (error) {
      if (error instanceof DbmateFormatError)
        throw dbmateFormatRefusal(file.filename, error);
      throw error;
    }
};
