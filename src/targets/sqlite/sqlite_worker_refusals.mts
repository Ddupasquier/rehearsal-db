/** Inside the SQLite worker: turn a native failure into a report with no SQL text or row values. */
import {
  SQLITE_CONSTRAINT_NAMES,
  type SQLitePrivacyPolicy,
  type SqliteMigrationFailureReason,
  type SqliteWorkerRefusal,
} from "./sqlite_worker_contract.mjs";

type Value = null | string | number | bigint | Uint8Array;
interface Statement {
  readonly sourceSQL: string;
  all(...args: Value[]): Record<string, Value>[];
  get(...args: Value[]): Record<string, Value> | undefined;
  iterate(...args: Value[]): Iterable<Record<string, Value>>;
  setReadBigInts(value: boolean): void;
}
interface Database {
  prepare(sql: string): Statement;
}

/** The worker writes `report` to stdout; its fields are checked again by the parent. */
export class ReportedRefusal extends Error {
  constructor(readonly report: SqliteWorkerRefusal) {
    super("SQLite job refused.");
  }
}

const errorCode = (error: unknown): number =>
  typeof error === "object" &&
  error !== null &&
  "errcode" in error &&
  Number.isSafeInteger(error.errcode)
    ? Number(error.errcode)
    : 0;
const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : "";
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
/** SQLite's extended result code for a broken foreign key. */
export const SQLITE_CONSTRAINT_FOREIGNKEY = 787;
/** The code SQLite gives an `ON DELETE RESTRICT` action, with the same message. */
const SQLITE_CONSTRAINT_TRIGGER = 1811;
/**
 * Whether SQLite refused a statement, or a commit, for a broken foreign key. A
 * RESTRICT action is told apart from a trigger's own RAISE by SQLite's fixed message.
 */
export const isForeignKeyFailure = (error: unknown): boolean => {
  const code = errorCode(error);
  return (
    code === SQLITE_CONSTRAINT_FOREIGNKEY ||
    (code === SQLITE_CONSTRAINT_TRIGGER &&
      errorText(error) === "FOREIGN KEY constraint failed")
  );
};

/** Classify by SQLite's result code first, then by its fixed message prefixes. */
const migrationReason = (
  code: number,
  message: string,
): SqliteMigrationFailureReason => {
  const primary = code & 0xff;
  if (primary === 19) return "constraint";
  if (primary === 23 || /^not authorized\b/u.test(message))
    return "not-allowed";
  if (primary === 13) return "size-limit";
  if (primary === 20) return "type-mismatch";
  if (/^no such table:/u.test(message)) return "missing-table";
  if (/^no such column:/u.test(message)) return "missing-column";
  if (/^no such index:/u.test(message)) return "missing-index";
  if (/^duplicate column name:/u.test(message)) return "duplicate-column";
  if (/ already exists$/u.test(message)) return "already-exists";
  if (/syntax error$|^incomplete input$|^unrecognized token:/u.test(message))
    return "syntax";
  if (/^Cannot add a |^cannot drop /iu.test(message)) return "alter-limitation";
  return "other";
};

/** Where the first token after `offset` starts, skipping what SQLite skips. */
const firstToken = (sql: string, offset: number): number => {
  let index = offset;
  for (;;) {
    while (index < sql.length && " \t\n\f\r".includes(sql[index]!)) index += 1;
    if (sql.startsWith("--", index)) {
      const end = sql.indexOf("\n", index);
      index = end < 0 ? sql.length : end + 1;
    } else if (sql.startsWith("/*", index)) {
      const end = sql.indexOf("*/", index + 2);
      index = end < 0 ? sql.length : end + 2;
    } else break;
  }
  return index;
};

/** 1-based line of the first token after `offset`, skipping what SQLite skips. */
export const statementLine = (sql: string, offset: number): number => {
  const index = firstToken(sql, offset);
  let line = 1;
  for (let at = 0; at < Math.min(index, sql.length); at += 1)
    if (sql.charCodeAt(at) === 10) line += 1;
  return line;
};

const PREPARE_WINDOW = 64 * 1024;
/** `PRAGMA defer_foreign_keys` or `PRAGMA foreign_keys` set ON or OFF, as one statement. */
const FOREIGN_KEYS_PRAGMA =
  /PRAGMA[ \t\n\f\r]+(?:defer_foreign_keys|foreign_keys)[ \t\n\f\r]*=[ \t\n\f\r]*(?:ON|OFF)[ \t\n\f\r]*(?:;|$)/iuy;
const hasCode = (error: unknown, code: string) =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === code;

/**
 * Prepare the first statement of `text` and the length of SQL it consumed, or
 * "empty" when only comments and whitespace remain. Node 24 refuses such text;
 * Node 22 returns a statement that is already finalized.
 */
const prepareFirst = (
  db: Database,
  text: string,
): { readonly statement: Statement; readonly consumed: number } | "empty" => {
  let statement: Statement;
  try {
    statement = db.prepare(text);
  } catch (error) {
    if (hasCode(error, "ERR_INVALID_ARG_VALUE")) return "empty";
    throw error;
  }
  try {
    return { statement, consumed: statement.sourceSQL.length };
  } catch (error) {
    if (hasCode(error, "ERR_INVALID_STATE")) return "empty";
    throw error;
  }
};

/**
 * Run a migration as sqlite3_exec does: prepare the first statement of the rest,
 * step it to completion, continue after it. Doing it here records the position.
 * Each prepare sees a bounded window so a long file is not re-read per statement;
 * a statement that may continue past its window is prepared again with more text.
 */
export const runMigrationStatements = (
  db: Database,
  migration: {
    readonly filename: string;
    readonly sql: string;
    readonly sha256: string;
  },
  refuseInput: () => never,
  /** Where `sql` starts in its file, when it is one section of it. */
  position: { readonly line: number; readonly statement: number } = {
    line: 1,
    statement: 0,
  },
  options: {
    /**
     * Skip each `PRAGMA foreign_keys` or `PRAGMA defer_foreign_keys` set ON or OFF,
     * as a statement of its own: the worker keeps foreign keys off for formats whose
     * tool writes them, and checks them once each file has run.
     */
    readonly foreignKeyPragmas?: boolean;
    /**
     * Set to where the last statement run starts in `sql`; `statementLine` turns it
     * into a line only when a refusal needs one.
     */
    readonly last?: { offset: number };
    /**
     * Foreign keys are on although the file's tool writes `PRAGMA foreign_keys=OFF`
     * around a table rebuild, so a broken one is named for what it is.
     */
    readonly foreignKeysEnforced?: boolean;
  } = {},
): number => {
  const { sql } = migration;
  const refuse = (error: unknown, statement: number, start: number): never => {
    const code = errorCode(error);
    // Memory exhaustion keeps the worker's own memory-limit report.
    if ((code & 0xff) === 7) throw error;
    throw new ReportedRefusal({
      sqliteWorkerFailure: "migration",
      filename: migration.filename,
      sha256: migration.sha256,
      statement: position.statement + statement,
      line: position.line - 1 + statementLine(sql, start),
      errorCode: code,
      reason:
        options.foreignKeysEnforced && isForeignKeyFailure(error)
          ? "foreign-key-enforced"
          : migrationReason(code, errorText(error)),
    });
  };
  let offset = 0;
  let statement = 0;
  while (offset < sql.length) {
    const start = firstToken(sql, offset);
    if (options.foreignKeyPragmas) {
      FOREIGN_KEYS_PRAGMA.lastIndex = start;
      if (FOREIGN_KEYS_PRAGMA.test(sql)) {
        statement += 1;
        if (options.last) options.last.offset = start;
        offset = FOREIGN_KEYS_PRAGMA.lastIndex;
        continue;
      }
    }
    let size = Math.min(sql.length - offset, PREPARE_WINDOW);
    let prepared: { readonly statement: Statement; readonly consumed: number };
    for (;;) {
      const whole = offset + size >= sql.length;
      const widen = () => {
        size = Math.min(sql.length - offset, size * 2);
      };
      let candidate: ReturnType<typeof prepareFirst>;
      try {
        candidate = prepareFirst(db, sql.slice(offset, offset + size));
      } catch (error) {
        // The window may end inside a statement, string or trigger body.
        if (!whole) {
          widen();
          continue;
        }
        return refuse(error, statement + 1, offset);
      }
      if (candidate === "empty") {
        // The window may end inside a long comment.
        if (!whole) {
          widen();
          continue;
        }
        // Only comments and whitespace remain. SQLite stops reading at NUL, so
        // text after one would be skipped silently; refuse it instead.
        if (sql.includes("\0", offset)) refuseInput();
        return statement;
      }
      // A statement that reaches the window's end may continue past it.
      if (!whole && candidate.consumed >= size) widen();
      else {
        prepared = candidate;
        break;
      }
    }
    const { consumed } = prepared;
    if (consumed < 1) refuseInput();
    statement += 1;
    if (options.last) options.last.offset = offset;
    try {
      prepared.statement.setReadBigInts(true);
      // Step every row, as sqlite3_exec does; run() would stop at the first.
      for (const row of prepared.statement.iterate()) void row;
    } catch (error) {
      refuse(error, statement, offset);
    }
    offset += consumed;
  }
  return statement;
};

/**
 * The foreign-key switch drizzle-kit writes around a table rebuild. Inside the
 * migration's transaction SQLite ignores it, as it does in drizzle-orm's migrators.
 */
const DRIZZLE_FOREIGN_KEYS =
  /^\s*PRAGMA\s+foreign_keys\s*=\s*(?:OFF|ON)\s*;?\s*$/iu;

/**
 * Run a Drizzle migration as drizzle-orm 0.45.4 does: split it at every
 * `--> statement-breakpoint` and send each section as one statement. Rehearsal
 * refuses a section with more than one statement, or none, naming the section's
 * first statement, or the line an empty section starts on: drizzle-orm's libsql
 * driver would cut such a section short, and better-sqlite3 refuses it. Returns
 * where the file's last statement is.
 */
export const runDrizzleSections = (
  db: Database,
  migration: {
    readonly filename: string;
    readonly sql: string;
    readonly sha256: string;
  },
  refuseInput: () => never,
  breakpoint: string,
  options: { readonly foreignKeysEnforced?: boolean } = {},
): { readonly statement: number; readonly line: number } => {
  let line = 1;
  let statement = 0;
  let last = 1;
  for (const section of migration.sql.split(breakpoint)) {
    if (DRIZZLE_FOREIGN_KEYS.test(section)) {
      statement += 1;
      last = line - 1 + statementLine(section, 0);
      for (let at = 0; at < section.length; at += 1)
        if (section.charCodeAt(at) === 10) line += 1;
      continue;
    }
    const ran = runMigrationStatements(
      db,
      { ...migration, sql: section },
      refuseInput,
      { line, statement },
      options,
    );
    if (ran !== 1)
      throw new ReportedRefusal({
        sqliteWorkerFailure: "migration",
        filename: migration.filename,
        sha256: migration.sha256,
        statement: statement + 1,
        // An empty section is named by the line it starts on.
        line: ran === 0 ? line : line - 1 + statementLine(section, 0),
        // SQLITE_MISUSE: the statement text breaks the driver's one-statement rule.
        errorCode: 21,
        reason: "section-statements",
      });
    statement += ran;
    last = line - 1 + statementLine(section, 0);
    for (let at = 0; at < section.length; at += 1)
      if (section.charCodeAt(at) === 10) line += 1;
  }
  return { statement, line: last };
};

/** A constraint broken while copying approved rows, named only by policy-declared names. */
export const constraintRefusal = (
  error: unknown,
  policy: SQLitePrivacyPolicy,
  table: string | null,
): ReportedRefusal | undefined => {
  const code = errorCode(error);
  if (!Object.hasOwn(SQLITE_CONSTRAINT_NAMES, code)) return undefined;
  const message = errorText(error);
  // SQLite names `table.column` in these messages; other text is never reported.
  const named =
    message
      .match(/^(?:UNIQUE|NOT NULL) constraint failed: (.+)$/u)?.[1]
      ?.split(", ") ??
    message
      .match(/^cannot store [A-Z]+ value in [A-Z]+ column (.+)$/u)?.[1]
      ?.split(", ") ??
    [];
  let reported = table;
  const columns: string[] = [];
  for (const name of named) {
    const rule = policy.tables.find(
      (candidate) =>
        (reported === null || candidate.name === reported) &&
        name.startsWith(`${candidate.name}.`) &&
        candidate.columns.some(
          (column) => column.name === name.slice(candidate.name.length + 1),
        ),
    );
    if (!rule) continue;
    reported = rule.name;
    columns.push(name.slice(rule.name.length + 1));
  }
  return reported === null ||
    !policy.tables.some((rule) => rule.name === reported)
    ? undefined
    : new ReportedRefusal({
        sqliteWorkerFailure: "policy-constraint",
        table: reported,
        columns: columns.slice(0, 16),
        errorCode: code,
      });
};

/** A deferred foreign key fails at COMMIT; name its table and columns from the schema. */
export const foreignKeyRefusal = (
  db: Database,
  policy: SQLitePrivacyPolicy,
): ReportedRefusal | undefined => {
  const check = db.prepare("PRAGMA foreign_key_check");
  check.setReadBigInts(true);
  const violation = check.get();
  const table = violation?.table;
  const rule =
    typeof table === "string"
      ? policy.tables.find((candidate) => candidate.name === table)
      : undefined;
  if (!rule) return undefined;
  const keys = db.prepare(`PRAGMA foreign_key_list(${quote(rule.name)})`);
  keys.setReadBigInts(true);
  const columns = keys
    .all()
    .filter((key) => key.id === violation!.fkid)
    .map((key) => key.from)
    .filter(
      (column): column is string =>
        typeof column === "string" &&
        rule.columns.some((declared) => declared.name === column),
    );
  return new ReportedRefusal({
    sqliteWorkerFailure: "policy-constraint",
    table: rule.name,
    columns: columns.slice(0, 16),
    errorCode: 787,
  });
};
