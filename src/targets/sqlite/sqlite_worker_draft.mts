/**
 * Synthetic rows for `baseline draft`. Every value is generated from the table and
 * column names and a row number; nothing is read from an existing database.
 */
import type { SqliteDraftTable } from "./sqlite_worker_contract.mjs";

type Value = null | string | number | bigint | Uint8Array;
type Row = Record<string, Value>;
interface Statement {
  all(...args: Value[]): Row[];
  get(...args: Value[]): Row | undefined;
  run(...args: Value[]): unknown;
}
export interface DraftDatabase {
  exec(sql: string): void;
  prepare(sql: string): Statement;
}

interface Column {
  readonly name: string;
  readonly type: string;
  readonly notNull: boolean;
  readonly hasDefault: boolean;
  readonly primaryKey: boolean;
  readonly rowidAlias: boolean;
  readonly unique: boolean;
  readonly allowed: readonly (string | number)[];
  readonly reference?: { readonly table: string; readonly column: string };
}
interface Table {
  readonly name: string;
  readonly strict: boolean;
  readonly withoutRowid: boolean;
  readonly columns: readonly Column[];
}

/** Rows the draft generates for each table; migrations may already have seeded more. */
export const SQLITE_DRAFT_ROWS_PER_TABLE = 3;
/** Preview cells longer than this are shortened. */
const CELL_CHARACTERS = 80;
/** Keep the preview well inside the worker's 512 KiB output bound. */
const PREVIEW_BYTES = 384 * 1024;

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;
const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const errorCode = (error: unknown) =>
  typeof error === "object" && error !== null && "errcode" in error
    ? Number(error.errcode)
    : -1;

/** `col IN ('a', 'b')` in the table's own SQL gives the values a CHECK accepts. */
const allowedValues = (sql: string, column: string) => {
  const name = `(?:"${escapeRegExp(column.replaceAll('"', '""'))}"|\`${escapeRegExp(column)}\`|\\[${escapeRegExp(column)}\\]|\\b${escapeRegExp(column)}\\b)`;
  const match = new RegExp(`${name}\\s+IN\\s*\\(([^()]*)\\)`, "iu").exec(sql);
  if (!match?.[1]) return [];
  const values: (string | number)[] = [];
  const items = /\s*(?:'((?:[^']|'')*)'|(-?[0-9]+(?:\.[0-9]+)?))\s*(?:,|$)/guy;
  let consumed = 0;
  for (const item of match[1].matchAll(items)) {
    consumed += item[0].length;
    values.push(
      item[1] === undefined ? Number(item[2]) : item[1].replaceAll("''", "'"),
    );
  }
  return consumed === match[1].length ? values : [];
};

const readTables = (db: DraftDatabase): Table[] => {
  const tables = db
    .prepare(
      "SELECT name,sql FROM sqlite_schema WHERE type='table' AND substr(name,1,7) != 'sqlite_' ORDER BY name",
    )
    .all();
  return tables.map(({ name, sql }) => {
    const table = String(name);
    const listing = db
      .prepare(`PRAGMA table_list(${quote(table)})`)
      .all()
      .find((row) => row.schema === "main" && row.name === table);
    const columns = db.prepare(`PRAGMA table_xinfo(${quote(table)})`).all();
    const indexes = db.prepare(`PRAGMA index_list(${quote(table)})`).all();
    const unique = new Set<string>();
    for (const index of indexes.filter((entry) => entry.unique === 1))
      for (const part of db
        .prepare(`PRAGMA index_info(${quote(String(index.name))})`)
        .all())
        if (typeof part.name === "string") unique.add(part.name);
    const keys = columns.filter((column) => Number(column.pk) > 0);
    const rowidAlias =
      listing?.wr === 0 &&
      keys.length === 1 &&
      String(keys[0]!.type).toUpperCase() === "INTEGER" &&
      !indexes.some((index) => index.origin === "pk");
    const references = new Map<string, { table: string; column: string }>();
    for (const key of db
      .prepare(`PRAGMA foreign_key_list(${quote(table)})`)
      .all()) {
      const parent = String(key.table);
      let column = typeof key.to === "string" ? key.to : null;
      if (column === null) {
        // A reference without columns names the parent's primary key, in order.
        const parentKeys = db
          .prepare(`PRAGMA table_xinfo(${quote(parent)})`)
          .all()
          .filter((entry) => Number(entry.pk) > 0)
          .sort((a, b) => Number(a.pk) - Number(b.pk));
        column = String(parentKeys[Number(key.seq)]?.name ?? "");
      }
      if (column) references.set(String(key.from), { table: parent, column });
    }
    return {
      name: table,
      strict: listing?.strict === 1,
      withoutRowid: listing?.wr === 1,
      columns: columns.map((column): Column => {
        const columnName = String(column.name);
        const reference = references.get(columnName);
        return {
          name: columnName,
          type: String(column.type ?? "").toUpperCase(),
          notNull: column.notnull === 1,
          hasDefault: column.dflt_value !== null,
          primaryKey: Number(column.pk) > 0,
          rowidAlias: rowidAlias && Number(column.pk) > 0,
          unique: unique.has(columnName) || Number(column.pk) > 0,
          allowed: allowedValues(String(sql ?? ""), columnName),
          ...(reference ? { reference } : {}),
        };
      }),
    };
  });
};

/** Parents before children; tables in a reference cycle keep their name order. */
const insertionOrder = (tables: readonly Table[]) => {
  const byName = new Map(tables.map((table) => [table.name, table]));
  const ordered: Table[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (table: Table) => {
    if (state.has(table.name)) return;
    state.set(table.name, "visiting");
    for (const column of table.columns) {
      const parent = column.reference && byName.get(column.reference.table);
      if (parent && parent !== table) visit(parent);
    }
    state.set(table.name, "done");
    ordered.push(table);
  };
  for (const table of tables) visit(table);
  return ordered;
};

type Kind = "integer" | "real" | "text" | "blob" | "numeric";
/** SQLite's column-affinity rules; a column with no type gets text in the draft. */
const kindOf = (table: Table, column: Column): Kind => {
  const type = column.type;
  if (table.strict)
    return type === "INT" || type === "INTEGER"
      ? "integer"
      : type === "REAL"
        ? "real"
        : type === "BLOB"
          ? "blob"
          : "text";
  if (type.includes("INT")) return "integer";
  if (/CHAR|CLOB|TEXT/u.test(type) || type === "") return "text";
  if (type.includes("BLOB")) return "blob";
  if (/REAL|FLOA|DOUB/u.test(type)) return "real";
  return "numeric";
};

const day = (row: number) => String(((row - 1) % 28) + 1).padStart(2, "0");
const textValue = (table: Table, column: Column, row: number) => {
  const name = column.name.toLowerCase();
  if (name.includes("email")) return `user${row}@example.test`;
  if (/(?:^|_)(?:url|website|link|href)(?:$|_)/u.test(name))
    return `https://example.test/${encodeURIComponent(table.name)}/${row}`;
  if (name.includes("phone"))
    return `+1-555-0100-${String(row).padStart(3, "0")}`;
  if (/(?:^|_)(?:uuid|guid)$/u.test(name) || name === "id")
    return `00000000-0000-4000-8000-${String(row).padStart(12, "0")}`;
  if (/(?:^|_)(?:date|day)$/u.test(name) || column.type === "DATE")
    return `2026-01-${day(row)}`;
  if (
    /(?:_at|_on|time|timestamp)$/u.test(name) ||
    /DATE|TIME/u.test(column.type)
  )
    return `2026-01-${day(row)}T00:00:00.000Z`;
  if (name.includes("json") || column.type.includes("JSON")) return "{}";
  return `${column.name} ${row}`;
};

/** Values a parent table already holds for a referenced column, at most three. */
type ExistingValues = (table: Table, column: Column) => Value[];

const generate = (
  tables: ReadonlyMap<string, Table>,
  existing: ExistingValues,
  table: Table,
  column: Column,
  row: number,
  depth = 0,
): Value => {
  if (column.allowed.length)
    return column.allowed[(row - 1) % column.allowed.length]!;
  const parent = column.reference && tables.get(column.reference.table);
  const target = parent?.columns.find(
    (entry) => entry.name === column.reference?.column,
  );
  if (parent && target && depth < 32) {
    if (parent === table && !column.notNull) return null;
    // Point at rows the parent really has, seeded or drafted, so references hold.
    const values = parent === table ? [] : existing(parent, target);
    if (values.length) return values[(row - 1) % values.length]!;
    return generate(tables, existing, parent, target, row, depth + 1);
  }
  switch (kindOf(table, column)) {
    case "integer":
      return row;
    case "real":
      return row + 0.5;
    case "blob":
      return Uint8Array.of(row);
    case "numeric":
      if (column.type.includes("BOOL")) return row % 2;
      if (/DATE|TIME/u.test(column.type)) return textValue(table, column, row);
      return row;
    case "text":
      return textValue(table, column, row);
  }
};

const insertRow = (
  db: DraftDatabase,
  tables: ReadonlyMap<string, Table>,
  existing: ExistingValues,
  table: Table,
  row: number,
  minimal: boolean,
) => {
  // Defaults satisfy most CHECK constraints, so a defaulted column keeps its default
  // unless the row needs a distinct or referenced value there.
  const columns = table.columns.filter(
    (column) =>
      column.unique ||
      column.reference ||
      column.allowed.length ||
      (!column.hasDefault && (column.notNull || !minimal)),
  );
  const values = columns.map((column) =>
    minimal && !column.notNull && !column.primaryKey && !column.unique
      ? null
      : generate(tables, existing, table, column, row),
  );
  db.prepare(
    columns.length
      ? `INSERT INTO ${quote(table.name)} (${columns.map((c) => quote(c.name)).join(",")}) VALUES (${columns.map(() => "?").join(",")})`
      : `INSERT INTO ${quote(table.name)} DEFAULT VALUES`,
  ).run(...values);
};

const rethrowResourceFailure = (error: unknown) => {
  // Out of memory and the database size limit end the draft; other errors only skip a row.
  const primary = errorCode(error) & 0xff;
  if (primary === 7 || primary === 13) throw error;
};

/** Drop rows whose references could not be satisfied, until the copy is consistent. */
const removeDanglingRows = (db: DraftDatabase) => {
  for (let pass = 0; pass < 64; pass++) {
    const violations = db.prepare("PRAGMA foreign_key_check").all();
    if (!violations.length) return;
    for (const violation of violations) {
      const table = quote(String(violation.table));
      if (violation.rowid === null) db.exec(`DELETE FROM ${table}`);
      else
        db.prepare(`DELETE FROM ${table} WHERE rowid=?`).run(
          violation.rowid as number,
        );
    }
  }
  throw new Error("SQLite job refused.");
};

const previewCell = (value: Value): string | number | null => {
  if (value === null || typeof value === "number") return value;
  if (typeof value === "bigint")
    return Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
  if (value instanceof Uint8Array)
    return `<${value.byteLength} byte${value.byteLength === 1 ? "" : "s"}>`;
  return value.length > CELL_CHARACTERS
    ? `${value.slice(0, CELL_CHARACTERS - 1)}…`
    : value;
};

/**
 * Insert synthetic rows into a database the migrations just built. `guard` turns the
 * worker's authorizer on for the inserts; metadata and cleanup PRAGMAs run without it.
 */
export const fillSyntheticRows = (
  db: DraftDatabase,
  { guard, unguard }: { guard: () => void; unguard: () => void },
): SqliteDraftTable[] => {
  const tables = readTables(db);
  const byName = new Map(tables.map((table) => [table.name, table]));
  const count = (table: Table) =>
    Number(
      db.prepare(`SELECT count(*) AS n FROM ${quote(table.name)}`).get()?.n,
    );
  const existing: ExistingValues = (table, column) =>
    db
      .prepare(
        `SELECT ${quote(column.name)} AS v FROM ${quote(table.name)} WHERE ${quote(column.name)} IS NOT NULL LIMIT ${SQLITE_DRAFT_ROWS_PER_TABLE}`,
      )
      .all()
      .map((row) => row.v ?? null);
  // A table the migrations already filled holds the project's own reference data.
  const seeded = new Set(
    tables.filter((table) => count(table) > 0).map((table) => table.name),
  );
  db.exec("PRAGMA defer_foreign_keys=ON;");
  guard();
  try {
    for (const table of insertionOrder(tables)) {
      if (seeded.has(table.name)) continue;
      for (let row = 1; row <= SQLITE_DRAFT_ROWS_PER_TABLE; row++)
        try {
          insertRow(db, byName, existing, table, row, false);
        } catch (error) {
          rethrowResourceFailure(error);
          try {
            insertRow(db, byName, existing, table, row, true);
          } catch (retry) {
            rethrowResourceFailure(retry);
          }
        }
    }
  } finally {
    unguard();
  }
  removeDanglingRows(db);
  const preview = tables.map((table) => {
    const rowCount = count(table);
    const rows = db
      .prepare(
        `SELECT * FROM ${quote(table.name)} LIMIT ${SQLITE_DRAFT_ROWS_PER_TABLE}`,
      )
      .all()
      .map((row) =>
        table.columns.map((column) => previewCell(row[column.name] ?? null)),
      );
    return {
      name: table.name,
      columns: table.columns.map((column) => column.name),
      rowCount,
      seeded: seeded.has(table.name),
      rows,
    };
  });
  return Buffer.byteLength(JSON.stringify(preview)) > PREVIEW_BYTES
    ? preview.map((table) => ({ ...table, rows: [] }))
    : preview;
};
