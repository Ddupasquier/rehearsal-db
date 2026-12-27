/**
 * Purpose: Move baseline rows in and out of a MySQL or MariaDB sandbox without losing
 * exactness. Rows are read as one JSON array per row, and written back as INSERT
 * statements whose strings are hexadecimal literals, so no value depends on the
 * server's escaping rules or `sql_mode`. Foreign keys are checked with queries built
 * from `information_schema`, because neither engine has a foreign-key check command.
 * Errors name tables, columns and row numbers, never values. See
 * docs/architecture.md, "MySQL target" and "MariaDB target".
 */
import type { MysqlEngineId } from "./mysql_server.mjs";

/** How a column's values travel in a baseline record. */
export type MysqlValueCodec =
  | "integer"
  | "decimal"
  | "float"
  | "temporal"
  | "binary"
  | "json"
  | "text"
  /** A MariaDB `UUID`, `INET4` or `INET6`, carried as its text form. */
  | "typed-text";

export interface MysqlColumn {
  readonly name: string;
  /**
   * `information_schema.COLUMNS.DATA_TYPE`, such as `bigint` or `varchar`. A MariaDB
   * `JSON` column, which MariaDB stores as `longtext` with a `json_valid` check, reads
   * as `json`.
   */
  readonly dataType: string;
  /** `COLUMN_TYPE`, such as `bigint unsigned` or `decimal(10,2)`. */
  readonly columnType: string;
  readonly nullable: boolean;
  /** A virtual or stored generated column, which the server computes. */
  readonly generated: boolean;
}

export interface MysqlTable {
  readonly name: string;
  readonly columns: readonly MysqlColumn[];
  readonly primaryKey: readonly string[];
}

export interface MysqlForeignKey {
  readonly name: string;
  readonly table: string;
  readonly columns: readonly string[];
  readonly referencedTable: string;
  readonly referencedColumns: readonly string[];
}

const CODECS: Readonly<Record<string, MysqlValueCodec>> = {
  tinyint: "integer",
  smallint: "integer",
  mediumint: "integer",
  int: "integer",
  bigint: "integer",
  year: "integer",
  decimal: "decimal",
  float: "float",
  double: "float",
  date: "temporal",
  time: "temporal",
  datetime: "temporal",
  timestamp: "temporal",
  binary: "binary",
  varbinary: "binary",
  tinyblob: "binary",
  blob: "binary",
  mediumblob: "binary",
  longblob: "binary",
  bit: "binary",
  json: "json",
  char: "text",
  varchar: "text",
  tinytext: "text",
  text: "text",
  mediumtext: "text",
  longtext: "text",
  enum: "text",
  set: "text",
  uuid: "typed-text",
  inet4: "typed-text",
  inet6: "typed-text",
};

const SPATIAL = new Set([
  "geometry",
  "point",
  "linestring",
  "polygon",
  "multipoint",
  "multilinestring",
  "multipolygon",
  "geometrycollection",
  "geomcollection",
]);

/** Pick a column's codec, refusing types the first release does not carry. */
export const mysqlValueCodec = (
  table: string,
  column: MysqlColumn,
): MysqlValueCodec => {
  const dataType = column.dataType.toLowerCase();
  if (SPATIAL.has(dataType)) {
    throw new Error(
      `Column ${table}.${column.name} is a spatial ${dataType} column, which Rehearsal does not carry in baselines yet.`,
    );
  }
  const codec = CODECS[dataType];
  if (!codec) {
    throw new Error(
      `Column ${table}.${column.name} has type ${dataType}, which Rehearsal does not carry in baselines.`,
    );
  }
  return codec;
};

/** Quote one identifier; names are at most 64 characters and can't end in a space. */
export const quoteMysqlIdentifier = (name: string): string => {
  if (
    name.length === 0 ||
    name.length > 64 ||
    name.includes("\u0000") ||
    name.endsWith(" ")
  ) {
    throw new Error("A table or column name is empty, too long or malformed.");
  }
  return `\`${name.replaceAll("`", "``")}\``;
};

const stored = (table: MysqlTable) =>
  table.columns.filter((column) => !column.generated);

const readExpression = (table: string, column: MysqlColumn): string => {
  const name = quoteMysqlIdentifier(column.name);
  switch (mysqlValueCodec(table, column)) {
    case "integer":
    case "decimal":
    case "temporal":
    case "typed-text":
      return `CAST(${name} AS CHAR)`;
    case "binary":
      return `TO_BASE64(${name})`;
    case "float":
    case "json":
    case "text":
      return name;
  }
};

/**
 * One JSON array per row, in primary-key order, of the stored columns. Run it in a UTC
 * session so `TIMESTAMP` values read the same everywhere.
 */
export const mysqlSelectRowsSql = (table: MysqlTable): string => {
  const columns = stored(table);
  if (!columns.length) {
    throw new Error(`Table ${table.name} has no stored columns to read.`);
  }
  const order = (
    table.primaryKey.length ? table.primaryKey : columns.map((c) => c.name)
  )
    .map(quoteMysqlIdentifier)
    .join(", ");
  return `SELECT JSON_ARRAY(${columns.map((column) => readExpression(table.name, column)).join(", ")}) FROM ${quoteMysqlIdentifier(table.name)} ORDER BY ${order}`;
};

type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/** Turn one line of `mysqlSelectRowsSql` output into a record row. */
export const decodeMysqlRow = (
  table: MysqlTable,
  line: string,
  rowNumber: number,
): Record<string, JsonValue> => {
  const columns = stored(table);
  let values: unknown;
  try {
    values = JSON.parse(line);
  } catch {
    values = null;
  }
  if (!Array.isArray(values) || values.length !== columns.length) {
    throw new Error(
      `The database returned row ${rowNumber} of ${table.name} in an unexpected form.`,
    );
  }
  const row: Record<string, JsonValue> = {};
  columns.forEach((column, index) => {
    const value = values[index] as JsonValue;
    row[column.name] =
      typeof value === "string" &&
      mysqlValueCodec(table.name, column) === "binary"
        ? value.replaceAll("\n", "")
        : value;
  });
  return row;
};

const hex = (text: string) => Buffer.from(text, "utf8").toString("hex");
const utf8Literal = (text: string) => `_utf8mb4 X'${hex(text)}'`;
const INTEGER = /^-?[0-9]{1,20}$/u;
const DECIMAL = /^-?[0-9]{1,65}(?:\.[0-9]{1,30})?$/u;
const BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;

const invalid = (
  table: string,
  column: string,
  rowNumber: number,
  what: string,
) =>
  new Error(
    `Record ${rowNumber} for table ${table} has ${what} in column ${column}.`,
  );

/** One record value as a SQL literal for its column. */
export const mysqlValueLiteral = (
  table: string,
  column: MysqlColumn,
  value: unknown,
  rowNumber: number,
  engine: MysqlEngineId = "mysql",
): string => {
  if (value === null) {
    return "NULL";
  }
  const fail = (what: string) => invalid(table, column.name, rowNumber, what);
  switch (mysqlValueCodec(table, column)) {
    case "integer": {
      if (typeof value === "boolean") {
        return value ? "1" : "0";
      }
      const text =
        typeof value === "number" && Number.isSafeInteger(value)
          ? String(value)
          : value;
      if (typeof text !== "string" || !INTEGER.test(text)) {
        throw fail("a value that is not an integer");
      }
      return text;
    }
    case "decimal": {
      const text =
        typeof value === "number" && Number.isFinite(value)
          ? String(value)
          : value;
      if (typeof text !== "string" || !DECIMAL.test(text)) {
        throw fail("a value that is not an exact decimal");
      }
      return text;
    }
    case "float": {
      const number =
        typeof value === "string" && DECIMAL.test(value)
          ? Number(value)
          : value;
      if (typeof number !== "number" || !Number.isFinite(number)) {
        throw fail("a value that is not a finite number");
      }
      // An exponent makes MySQL read an approximate value, not an exact decimal.
      const text = Object.is(number, -0) ? "-0" : String(number);
      return text.includes("e") ? text : `${text}e0`;
    }
    case "temporal":
    case "text":
    case "typed-text":
      if (typeof value !== "string") {
        throw fail("a value that is not a string");
      }
      return utf8Literal(value);
    case "binary":
      if (typeof value !== "string" || !BASE64.test(value)) {
        throw fail("a value that is not base64");
      }
      return `X'${Buffer.from(value, "base64").toString("hex")}'`;
    case "json":
      // MariaDB has no JSON cast; its JSON column checks the text itself.
      return engine === "mariadb"
        ? utf8Literal(JSON.stringify(value))
        : `CAST(${utf8Literal(JSON.stringify(value))} AS JSON)`;
  }
};

/**
 * INSERT statements for a table's records, each at most `maxStatementBytes`. A record
 * may leave out a column, which then takes its default, but may not name a column the
 * table lacks or a generated one.
 */
export const mysqlInsertStatements = ({
  table,
  rows,
  firstRowNumber = 1,
  maxStatementBytes = 1024 * 1024,
  engine = "mysql",
}: {
  table: MysqlTable;
  rows: readonly Readonly<Record<string, unknown>>[];
  firstRowNumber?: number;
  maxStatementBytes?: number;
  engine?: MysqlEngineId;
}): string[] => {
  const columns = stored(table);
  const known = new Map(table.columns.map((column) => [column.name, column]));
  const head = `INSERT INTO ${quoteMysqlIdentifier(table.name)} (${columns.map((c) => quoteMysqlIdentifier(c.name)).join(", ")}) VALUES `;
  const statements: string[] = [];
  let tuples: string[] = [];
  let bytes = Buffer.byteLength(head);
  rows.forEach((row, index) => {
    const rowNumber = firstRowNumber + index;
    for (const name of Object.keys(row)) {
      const column = known.get(name);
      if (!column) {
        throw new Error(
          `Record ${rowNumber} for table ${table.name} names column ${name}, which the table does not have.`,
        );
      }
      if (column.generated) {
        throw new Error(
          `Record ${rowNumber} for table ${table.name} sets generated column ${name}; the server computes it.`,
        );
      }
    }
    const tuple = `(${columns
      .map((column) =>
        Object.hasOwn(row, column.name)
          ? mysqlValueLiteral(
              table.name,
              column,
              row[column.name],
              rowNumber,
              engine,
            )
          : "DEFAULT",
      )
      .join(", ")})`;
    const size = Buffer.byteLength(tuple) + 2;
    if (Buffer.byteLength(head) + size > maxStatementBytes) {
      throw new Error(
        `Record ${rowNumber} for table ${table.name} is larger than one statement allows.`,
      );
    }
    if (tuples.length && bytes + size > maxStatementBytes) {
      statements.push(`${head}${tuples.join(", ")}`);
      tuples = [];
      bytes = Buffer.byteLength(head);
    }
    tuples.push(tuple);
    bytes += size;
  });
  if (tuples.length) {
    statements.push(`${head}${tuples.join(", ")}`);
  }
  return statements;
};

/**
 * Every foreign key in one database, as one JSON array. MariaDB has no JSON cast, so
 * its column lists become JSON through `JSON_EXTRACT`.
 */
export const mysqlForeignKeysSql = (
  database: string,
  engine: MysqlEngineId = "mysql",
): string => {
  const asJson = (text: string) =>
    engine === "mariadb"
      ? `JSON_EXTRACT(${text}, '$')`
      : `CAST(${text} AS JSON)`;
  return `SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT('name', k.name, 'table', k.table_name, 'columns', k.columns, 'referencedTable', k.referenced_table, 'referencedColumns', k.referenced_columns)), JSON_ARRAY()) FROM (SELECT CONSTRAINT_NAME AS name, TABLE_NAME AS table_name, REFERENCED_TABLE_NAME AS referenced_table, ${asJson("CONCAT('[', GROUP_CONCAT(JSON_QUOTE(COLUMN_NAME) ORDER BY ORDINAL_POSITION), ']')")} AS columns, ${asJson("CONCAT('[', GROUP_CONCAT(JSON_QUOTE(REFERENCED_COLUMN_NAME) ORDER BY ORDINAL_POSITION), ']')")} AS referenced_columns FROM information_schema.KEY_COLUMN_USAGE WHERE TABLE_SCHEMA = ${utf8Literal(database)} AND REFERENCED_TABLE_NAME IS NOT NULL GROUP BY CONSTRAINT_NAME, TABLE_NAME, REFERENCED_TABLE_NAME ORDER BY TABLE_NAME, CONSTRAINT_NAME) AS k`;
};

const names = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= 16 &&
  value.every((name) => typeof name === "string");

export const parseMysqlForeignKeys = (text: string): MysqlForeignKey[] => {
  const malformed = () =>
    new Error("The database described its foreign keys in an unexpected form.");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw malformed();
  }
  if (!Array.isArray(value)) {
    throw malformed();
  }
  return value.map((entry): MysqlForeignKey => {
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof entry.name !== "string" ||
      typeof entry.table !== "string" ||
      typeof entry.referencedTable !== "string" ||
      !names(entry.columns) ||
      !names(entry.referencedColumns) ||
      entry.columns.length !== entry.referencedColumns.length
    ) {
      throw malformed();
    }
    return {
      name: entry.name,
      table: entry.table,
      columns: entry.columns,
      referencedTable: entry.referencedTable,
      referencedColumns: entry.referencedColumns,
    };
  });
};

/**
 * Count the rows that break one foreign key. As MySQL does, a row with any key column
 * NULL is not checked.
 */
export const mysqlForeignKeyViolationsSql = (key: MysqlForeignKey): string => {
  const child = key.columns.map(
    (column) => `c.${quoteMysqlIdentifier(column)}`,
  );
  const matches = key.referencedColumns
    .map(
      (column, index) => `p.${quoteMysqlIdentifier(column)} = ${child[index]}`,
    )
    .join(" AND ");
  return `SELECT COUNT(*) FROM ${quoteMysqlIdentifier(key.table)} AS c WHERE ${child.map((column) => `${column} IS NOT NULL`).join(" AND ")} AND NOT EXISTS (SELECT 1 FROM ${quoteMysqlIdentifier(key.referencedTable)} AS p WHERE ${matches})`;
};

/**
 * One JSON object per column of every base table in one database, in table and column
 * order, with the column's place in the primary key. On MariaDB a `longtext` column
 * with the `json_valid` check MariaDB adds to a `JSON` column reads as `json`.
 */
export const mysqlTablesSql = (
  database: string,
  engine: MysqlEngineId = "mysql",
): string =>
  `SELECT JSON_OBJECT('table', c.TABLE_NAME, 'name', c.COLUMN_NAME, 'dataType', ${
    engine === "mariadb"
      ? "IF(c.DATA_TYPE = 'longtext' AND EXISTS (SELECT 1 FROM information_schema.CHECK_CONSTRAINTS AS j WHERE j.CONSTRAINT_SCHEMA = c.TABLE_SCHEMA AND j.TABLE_NAME = c.TABLE_NAME AND j.CHECK_CLAUSE = CONCAT('json_valid(`', REPLACE(c.COLUMN_NAME, '`', '``'), '`)')), 'json', c.DATA_TYPE)"
      : "c.DATA_TYPE"
  }, 'columnType', c.COLUMN_TYPE, 'nullable', c.IS_NULLABLE = 'YES', 'generated', c.GENERATION_EXPRESSION <> '', 'key', k.ORDINAL_POSITION) FROM information_schema.COLUMNS AS c JOIN information_schema.TABLES AS t ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME AND t.TABLE_TYPE = 'BASE TABLE' LEFT JOIN information_schema.KEY_COLUMN_USAGE AS k ON k.TABLE_SCHEMA = c.TABLE_SCHEMA AND k.TABLE_NAME = c.TABLE_NAME AND k.COLUMN_NAME = c.COLUMN_NAME AND k.CONSTRAINT_NAME = 'PRIMARY' WHERE c.TABLE_SCHEMA = ${utf8Literal(database)} ORDER BY c.TABLE_NAME, c.ORDINAL_POSITION`;

const flag = (value: unknown) => value === true || value === 1;

/** Group `mysqlTablesSql` output lines into tables. */
export const parseMysqlTables = (lines: readonly string[]): MysqlTable[] => {
  const malformed = () =>
    new Error("The database described its tables in an unexpected form.");
  const tables = new Map<
    string,
    { columns: MysqlColumn[]; key: { name: string; position: number }[] }
  >();
  for (const line of lines) {
    if (!line) {
      continue;
    }
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      throw malformed();
    }
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof entry.table !== "string" ||
      typeof entry.name !== "string" ||
      typeof entry.dataType !== "string" ||
      typeof entry.columnType !== "string" ||
      !(entry.key === null || Number.isSafeInteger(entry.key))
    ) {
      throw malformed();
    }
    const table = tables.get(entry.table) ?? { columns: [], key: [] };
    tables.set(entry.table, table);
    table.columns.push({
      name: entry.name,
      dataType: entry.dataType.toLowerCase(),
      columnType: entry.columnType,
      nullable: flag(entry.nullable),
      generated: flag(entry.generated),
    });
    if (entry.key !== null) {
      table.key.push({ name: entry.name, position: entry.key as number });
    }
  }
  return [...tables].map(([name, { columns, key }]) => ({
    name,
    columns,
    primaryKey: key
      .sort((left, right) => left.position - right.position)
      .map((part) => part.name),
  }));
};
