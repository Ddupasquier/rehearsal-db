/**
 * Purpose: Read TypeORM's own ledger from a MySQL or MariaDB sandbox. The engine's
 * client prints rows as tab-separated text, so each name travels as hex and every
 * field is matched exactly before a row counts; anything else refuses. The rows then
 * take the same checks as a PostgreSQL ledger. Pure: the caller runs the query, as the
 * restricted migration account, never as the server's administrator.
 */
import { TYPEORM_HISTORY_LIMITS } from "./typeorm_history.mjs";

/** TypeORM's ledger, which a sandbox's baseline rows never fill. */
export const TYPEORM_MYSQL_LEDGER_TABLES = Object.freeze([
  "migrations",
] as const);

/**
 * The ledger rows in ledger order, one per line: id, the timestamp as text and the
 * name as hex. The session's own `sql_mode` keeps the sandbox's configured one from
 * changing what is printed. One row past the limit shows an oversized ledger.
 */
export const TYPEORM_MYSQL_LEDGER_SQL = [
  "SET SESSION sql_mode = '';",
  `SELECT \`id\`, CAST(\`timestamp\` AS CHAR), HEX(\`name\`) FROM \`migrations\` ORDER BY \`id\` LIMIT ${TYPEORM_HISTORY_LIMITS.maximumMigrations + 1};`,
].join("\n");

/** An id, a whole number of up to 13 digits and a name of 1 to 255 bytes. */
const ROW =
  /^([1-9][0-9]{0,9})\t([1-9][0-9]{0,12})\t((?:[0-9A-F]{2}){1,255})$/u;

const unreadable = () =>
  new Error(
    "TypeORM's ledger on the sandbox printed something other than its rows; the output is withheld.",
  );

/**
 * What the ledger query printed, as the rows `normalizeTypeormMigrationLedger` takes.
 * A line that is not exactly one row refuses the whole ledger.
 */
export const parseTypeormMysqlLedgerOutput = (
  output: string,
): { id: number; timestamp: string; name: string }[] => {
  if (typeof output !== "string") throw unreadable();
  if (output === "") return [];
  if (!output.endsWith("\n")) throw unreadable();
  const lines = output.slice(0, -1).split("\n");
  if (lines.length > TYPEORM_HISTORY_LIMITS.maximumMigrations)
    throw unreadable();
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  return lines.map((line) => {
    const match = ROW.exec(line);
    if (!match) throw unreadable();
    const [, id, timestamp, hex] = match as unknown as [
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
    return { id: Number(id), timestamp, name };
  });
};
