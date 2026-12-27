/**
 * Purpose: Load a verified baseline's records into a MySQL or MariaDB sandbox after its
 * ledger's migrations have been replayed, and prove the result. The plan is checked
 * against the replayed schema first; triggers are dropped before the load and recreated
 * after it, because neither engine can switch them off; rows load with foreign-key checks off
 * (unique checks stay on, so a sanitized value that collides fails the restore); then
 * every table's row count, every foreign key and every trigger definition is checked.
 * Errors name tables, columns and record numbers, never values. See docs/architecture.md,
 * "MySQL target" and "MariaDB target".
 */
import {
  mysqlForeignKeyViolationsSql,
  mysqlForeignKeysSql,
  mysqlInsertStatements,
  mysqlTablesSql,
  parseMysqlForeignKeys,
  parseMysqlTables,
  quoteMysqlIdentifier,
} from "./mysql_rows.mjs";
import type { MysqlTable } from "./mysql_rows.mjs";
import type { MysqlEngineId } from "./mysql_server.mjs";

/** What one baseline carries for one table. */
export interface MysqlRestoreTable {
  readonly name: string;
  /** The columns the baseline's records may set: kept or replaced, never excluded. */
  readonly columns: readonly string[];
  /** The exact number of records the baseline holds for the table. */
  readonly rows: number;
  /** The table's next `AUTO_INCREMENT` value when the baseline was made, if any. */
  readonly autoIncrement?: string;
}

export interface MysqlRestorePlan {
  readonly tables: readonly MysqlRestoreTable[];
  /** Tables the target owns, such as its migration history, which carry no records. */
  readonly ownTables: readonly string[];
}

export interface MysqlTrigger {
  readonly name: string;
  readonly table: string;
  readonly timing: string;
  readonly event: string;
  readonly order: number;
  readonly statement: string;
  readonly sqlMode: string;
  readonly definer: string;
}

const refuse = (message: string): never => {
  throw new Error(message);
};

/** Check a plan against the replayed schema; every schema table must be covered. */
export const checkMysqlRestorePlan = ({
  schema,
  plan,
}: {
  schema: readonly MysqlTable[];
  plan: MysqlRestorePlan;
}): Map<string, { table: MysqlTable; carried: MysqlRestoreTable }> => {
  const byName = new Map(schema.map((table) => [table.name, table]));
  const checked = new Map<
    string,
    { table: MysqlTable; carried: MysqlRestoreTable }
  >();
  for (const carried of plan.tables) {
    if (checked.has(carried.name))
      refuse(`The baseline lists table ${carried.name} twice.`);
    if (plan.ownTables.includes(carried.name))
      refuse(
        `The baseline carries records for ${carried.name}, which Rehearsal owns.`,
      );
    const table = byName.get(carried.name);
    if (!table)
      refuse(
        `The baseline carries table ${carried.name}, which the replayed migrations don't create.`,
      );
    if (!Number.isSafeInteger(carried.rows) || carried.rows < 0)
      refuse(`The baseline's row count for ${carried.name} is invalid.`);
    if (
      carried.autoIncrement !== undefined &&
      !/^[1-9][0-9]{0,19}$/u.test(carried.autoIncrement)
    )
      refuse(
        `The baseline's AUTO_INCREMENT value for ${carried.name} is invalid.`,
      );
    for (const name of carried.columns) {
      const column = table!.columns.find(
        (candidate) => candidate.name === name,
      );
      if (!column)
        refuse(
          `The baseline carries column ${carried.name}.${name}, which the replayed table doesn't have.`,
        );
      if (column!.generated)
        refuse(
          `The baseline carries generated column ${carried.name}.${name}; the server computes it.`,
        );
    }
    checked.set(carried.name, { table: table!, carried });
  }
  for (const table of schema)
    if (!checked.has(table.name) && !plan.ownTables.includes(table.name))
      refuse(
        `The replayed migrations create table ${table.name}, which the baseline doesn't cover; refresh the baseline and its privacy policy.`,
      );
  return checked;
};

const utf8Literal = (value: string) =>
  `_utf8mb4 X'${Buffer.from(value, "utf8").toString("hex")}'`;

/** Every trigger in one database, as one JSON array in recreation order. */
export const mysqlTriggersSql = (database: string): string =>
  `SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT('name', TRIGGER_NAME, 'table', EVENT_OBJECT_TABLE, 'timing', ACTION_TIMING, 'event', EVENT_MANIPULATION, 'order', ACTION_ORDER, 'statement', ACTION_STATEMENT, 'sqlMode', SQL_MODE, 'definer', DEFINER)), JSON_ARRAY()) FROM (SELECT * FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ${utf8Literal(database)} ORDER BY EVENT_OBJECT_TABLE, ACTION_TIMING, EVENT_MANIPULATION, ACTION_ORDER) AS t`;

export const parseMysqlTriggers = (text: string): MysqlTrigger[] => {
  const malformed = () =>
    new Error("The database described its triggers in an unexpected form.");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw malformed();
  }
  if (!Array.isArray(value)) throw malformed();
  return value
    .map((entry): MysqlTrigger => {
      if (
        typeof entry !== "object" ||
        entry === null ||
        ["name", "table", "statement", "sqlMode", "definer"].some(
          (key) => typeof entry[key] !== "string",
        ) ||
        !["BEFORE", "AFTER"].includes(entry.timing) ||
        !["INSERT", "UPDATE", "DELETE"].includes(entry.event) ||
        !Number.isSafeInteger(entry.order)
      )
        throw malformed();
      return {
        name: entry.name,
        table: entry.table,
        timing: entry.timing,
        event: entry.event,
        order: entry.order,
        statement: entry.statement,
        sqlMode: entry.sqlMode,
        definer: entry.definer,
      };
    })
    .sort(
      (left, right) =>
        left.table.localeCompare(right.table) ||
        left.timing.localeCompare(right.timing) ||
        left.event.localeCompare(right.event) ||
        left.order - right.order,
    );
};

/**
 * A client delimiter that appears nowhere in the trigger bodies, so a body's own
 * semicolons stay inside its CREATE TRIGGER.
 */
const triggerDelimiter = (triggers: readonly MysqlTrigger[]) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const delimiter = `$$rehearsal_${attempt}$$`;
    if (!triggers.some((trigger) => trigger.statement.includes(delimiter)))
      return delimiter;
  }
  return refuse("A trigger body can't be recreated safely.");
};

/** Recreate triggers in their original order, each under the sql_mode it was made with. */
export const mysqlCreateTriggersSql = (
  triggers: readonly MysqlTrigger[],
): string => {
  if (triggers.length === 0) return "";
  const delimiter = triggerDelimiter(triggers);
  const created = triggers.map(
    (trigger) =>
      `SET SESSION sql_mode = ${utf8Literal(trigger.sqlMode)}${delimiter}\nCREATE TRIGGER ${quoteMysqlIdentifier(trigger.name)} ${trigger.timing} ${trigger.event} ON ${quoteMysqlIdentifier(trigger.table)} FOR EACH ROW ${trigger.statement}${delimiter}\n`,
  );
  return `SET @rehearsal_sql_mode = @@SESSION.sql_mode;\nDELIMITER ${delimiter}\n${created.join("")}DELIMITER ;\nSET SESSION sql_mode = @rehearsal_sql_mode;\n`;
};

interface BaselineRecord {
  readonly table: string;
  readonly row: Readonly<Record<string, unknown>>;
}

const readRecord = (line: string, number: number): BaselineRecord => {
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch {
    return refuse(`Baseline record ${number} is not valid JSON.`);
  }
  if (
    typeof record !== "object" ||
    record === null ||
    typeof (record as BaselineRecord).table !== "string" ||
    typeof (record as BaselineRecord).row !== "object" ||
    (record as BaselineRecord).row === null ||
    Array.isArray((record as BaselineRecord).row) ||
    Object.hasOwn(record, "schema")
  )
    refuse(`Baseline record ${number} has an invalid shape.`);
  return record as BaselineRecord;
};

/**
 * The SQL for one client session: triggers dropped, records loaded in bounded batches
 * with foreign-key checks off, counters restored, then triggers recreated. Records are
 * counted as they pass; a count that differs from the plan stops the stream.
 */
export async function* mysqlRestoreSql({
  tables,
  triggers,
  records,
  batchRows = 500,
  maxStatementBytes = 1024 * 1024,
  engine = "mysql",
}: {
  tables: ReturnType<typeof checkMysqlRestorePlan>;
  triggers: readonly MysqlTrigger[];
  records: AsyncIterable<string>;
  batchRows?: number;
  maxStatementBytes?: number;
  engine?: MysqlEngineId;
}): AsyncGenerator<string> {
  if (!Number.isSafeInteger(batchRows) || batchRows < 1 || batchRows > 10_000)
    refuse("The restore batch size is invalid.");
  yield "SET SESSION FOREIGN_KEY_CHECKS = 0;\n";
  for (const trigger of triggers)
    yield `DROP TRIGGER ${quoteMysqlIdentifier(trigger.name)};\n`;
  const pending = new Map<string, Readonly<Record<string, unknown>>[]>();
  const seen = new Map<string, number>();
  const flush = function* (name: string) {
    const rows = pending.get(name);
    if (!rows?.length) return;
    const { table } = tables.get(name)!;
    const first = (seen.get(name) ?? 0) - rows.length + 1;
    for (const statement of mysqlInsertStatements({
      table,
      rows,
      firstRowNumber: first,
      maxStatementBytes,
      engine,
    }))
      yield `${statement};\n`;
    pending.set(name, []);
  };
  let number = 0;
  for await (const line of records) {
    number += 1;
    if (line.trim() === "") refuse(`Baseline record ${number} is empty.`);
    const record = readRecord(line, number);
    const entry = tables.get(record.table);
    if (!entry)
      refuse(
        `Baseline record ${number} is for table ${record.table}, which the baseline doesn't carry.`,
      );
    for (const column of Object.keys(record.row))
      if (!entry!.carried.columns.includes(column))
        refuse(
          `Baseline record ${number} sets ${record.table}.${column}, which the baseline doesn't carry.`,
        );
    const count = (seen.get(record.table) ?? 0) + 1;
    if (count > entry!.carried.rows)
      refuse(
        `The baseline holds more records for ${record.table} than its manifest counts.`,
      );
    seen.set(record.table, count);
    const rows = pending.get(record.table) ?? [];
    rows.push(record.row);
    pending.set(record.table, rows);
    if (rows.length >= batchRows) yield* flush(record.table);
  }
  for (const name of pending.keys()) yield* flush(name);
  for (const [name, { carried }] of tables)
    if ((seen.get(name) ?? 0) !== carried.rows)
      refuse(
        `The baseline holds fewer records for ${name} than its manifest counts.`,
      );
  yield "SET SESSION FOREIGN_KEY_CHECKS = 1;\n";
  for (const [name, { carried }] of tables)
    if (carried.autoIncrement !== undefined)
      yield `ALTER TABLE ${quoteMysqlIdentifier(name)} AUTO_INCREMENT = ${carried.autoIncrement};\n`;
  yield mysqlCreateTriggersSql(triggers);
}

const countSql = (names: readonly string[]) =>
  names
    .map(
      (name) =>
        `SELECT ${utf8Literal(name)}, COUNT(*) FROM ${quoteMysqlIdentifier(name)}`,
    )
    .join(" UNION ALL ");

/**
 * Restore one baseline into a database whose migrations were just replayed, then prove
 * it. `query` runs one statement and returns its output lines; `stream` runs one
 * client session over the given SQL. Both throw when the client fails.
 */
export const restoreMysqlBaseline = async ({
  database,
  plan,
  records,
  query,
  stream,
  batchRows,
  engine = "mysql",
}: {
  database: string;
  plan: MysqlRestorePlan;
  records: AsyncIterable<string>;
  query: (sql: string) => Promise<readonly string[]>;
  stream: (sql: AsyncIterable<string>) => Promise<void>;
  batchRows?: number;
  engine?: MysqlEngineId;
}) => {
  const schema = parseMysqlTables(
    await query(`${mysqlTablesSql(database, engine)};`),
  );
  const tables = checkMysqlRestorePlan({ schema, plan });
  const [keysText = "[]"] = await query(
    `${mysqlForeignKeysSql(database, engine)};`,
  );
  const keys = parseMysqlForeignKeys(keysText);
  const [triggersText = "[]"] = await query(`${mysqlTriggersSql(database)};`);
  const triggers = parseMysqlTriggers(triggersText);
  await stream(
    mysqlRestoreSql({
      tables,
      triggers,
      records,
      engine,
      ...(batchRows === undefined ? {} : { batchRows }),
    }),
  );
  const names = [...tables.keys()].sort();
  if (names.length) {
    const counts = new Map(
      (await query(`${countSql(names)};`)).map((line) => {
        const [name, count] = line.split("\t");
        return [name, Number(count)] as const;
      }),
    );
    for (const name of names)
      if (counts.get(name) !== tables.get(name)!.carried.rows)
        refuse(
          `Table ${name} holds a different number of rows than the baseline after restore.`,
        );
  }
  for (const key of keys) {
    const [violations] = await query(`${mysqlForeignKeyViolationsSql(key)};`);
    if (violations !== "0")
      refuse(
        `The baseline's rows for table ${key.table} break foreign key ${key.name}; fix the records and create the baseline again.`,
      );
  }
  const [afterText = "[]"] = await query(`${mysqlTriggersSql(database)};`);
  const after = parseMysqlTriggers(afterText);
  const shape = (list: readonly MysqlTrigger[]) => JSON.stringify(list);
  if (shape(after) !== shape(triggers))
    refuse("Triggers differ after restore; the sandbox was not trusted.");
  return {
    tables: names.length,
    rows: names.reduce((sum, name) => sum + tables.get(name)!.carried.rows, 0),
  };
};
