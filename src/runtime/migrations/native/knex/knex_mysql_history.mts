/**
 * Purpose: Read Knex's own ledger from a MySQL or MariaDB sandbox. The engine's client
 * prints rows as tab-separated text, so each name travels as hex and every field is
 * matched exactly before a row counts; anything else refuses. The rows then take the
 * same checks as a PostgreSQL ledger. Pure: the caller runs the query, as the
 * restricted migration account, never as the server's administrator.
 */
import { KNEX_HISTORY_LIMITS } from "./knex_history.mjs";

/** Knex's ledger and its lock table, which a sandbox's baseline rows never fill. */
export const KNEX_MYSQL_LEDGER_TABLES = Object.freeze([
  "knex_migrations",
  "knex_migrations_lock",
] as const);

/**
 * The ledger rows in ledger order, one per line: id, the name as hex, batch and the
 * time in UTC. The session's own `sql_mode` and time zone keep the sandbox's configured
 * ones from changing what is printed. One row past the limit shows an oversized ledger.
 */
export const KNEX_MYSQL_LEDGER_SQL = [
  "SET SESSION sql_mode = '';",
  "SET SESSION time_zone = '+00:00';",
  `SELECT \`id\`, HEX(\`name\`), \`batch\`, DATE_FORMAT(\`migration_time\`, '%Y-%m-%d %H:%i:%s+00') FROM \`knex_migrations\` ORDER BY \`id\` LIMIT ${KNEX_HISTORY_LIMITS.maximumMigrations + 1};`,
].join("\n");

const ROW =
  /^([1-9][0-9]{0,9})\t((?:[0-9A-F]{2}){1,255})\t([1-9][0-9]{0,9})\t([0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}\+00)$/u;

const unreadable = () =>
  new Error(
    "Knex's ledger on the sandbox printed something other than its rows; the output is withheld.",
  );

/**
 * What the ledger query printed, as the rows `normalizeKnexMigrationLedger` takes. A
 * line that is not exactly one row refuses the whole ledger.
 */
export const parseKnexMysqlLedgerOutput = (
  output: string,
): { id: number; name: string; batch: number; migration_time: string }[] => {
  if (typeof output !== "string") throw unreadable();
  if (output === "") return [];
  if (!output.endsWith("\n")) throw unreadable();
  const lines = output.slice(0, -1).split("\n");
  if (lines.length > KNEX_HISTORY_LIMITS.maximumMigrations) throw unreadable();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  return lines.map((line) => {
    const match = ROW.exec(line);
    if (!match) throw unreadable();
    const [, id, hex, batch, time] = match as unknown as [
      string,
      string,
      string,
      string,
      string,
    ];
    let name: string;
    try {
      name = decoder.decode(Buffer.from(hex, "hex"));
    } catch {
      throw unreadable();
    }
    return { id: Number(id), name, batch: Number(batch), migration_time: time };
  });
};
