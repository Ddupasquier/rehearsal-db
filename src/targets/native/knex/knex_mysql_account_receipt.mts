/**
 * Purpose: The private record that the restricted account in a MySQL or MariaDB
 * sandbox is the one this runtime created: its project, engine, account, database and
 * the place it was created in. It holds no password. An account found without its
 * receipt is never adopted.
 */
import { isolatedWorkerLabel } from "../../../runtime/migrations/native/isolated_worker_label.mjs";
import type { MysqlEngineId } from "../../mysql/mysql_server.mjs";
import {
  readKnexPrivateRecord,
  writeKnexPrivateRecord,
} from "./knex_private_record.mjs";

export interface KnexMysqlAccountReceipt {
  schemaVersion: 1;
  kind: "knex-mysql-restricted-account";
  projectId: string;
  engine: MysqlEngineId;
  account: string;
  database: string;
  serverIdentity: string;
}

/**
 * What the receipt names as the place its account was created in. MySQL's
 * `server_uuid` is made with the data directory and kept in it. MariaDB has no such
 * name: its `server_uid` is a hash of the network card's address and the server's
 * port, and a container that is stopped and started again gets another address. So
 * on MariaDB the receipt names the container, whose id and one data volume are fixed
 * when it is created.
 */
export const KNEX_MYSQL_SERVER_IDENTITY: Readonly<
  Record<MysqlEngineId, RegExp>
> = Object.freeze({
  mysql: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
  mariadb: /^[a-f0-9]{64}$/u,
});
export const KNEX_MYSQL_ACCOUNT_NAME = /^rehearsal_knex_[a-f0-9]{16}$/u;
export const KNEX_MYSQL_DATABASE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/u;

const KEYS =
  "account,database,engine,kind,projectId,schemaVersion,serverIdentity";
const isEngine = (value: unknown): value is MysqlEngineId =>
  value === "mysql" || value === "mariadb";
const filename = (engine: MysqlEngineId) => `knex-${engine}-account.json`;
const invalid = () =>
  new Error(
    `Private ${isolatedWorkerLabel()} account ownership is unverified; no existing account was adopted.`,
  );

const parse = (
  source: string,
  engine: MysqlEngineId,
): KnexMysqlAccountReceipt => {
  let record;
  try {
    record = JSON.parse(source);
  } catch {
    throw invalid();
  }
  if (
    !record ||
    typeof record !== "object" ||
    Array.isArray(record) ||
    Object.keys(record).sort().join(",") !== KEYS ||
    record.schemaVersion !== 1 ||
    record.kind !== "knex-mysql-restricted-account" ||
    record.engine !== engine ||
    ![
      record.projectId,
      record.account,
      record.database,
      record.serverIdentity,
    ].every((value) => typeof value === "string") ||
    !/^[a-z0-9][a-z0-9-]{0,62}$/u.test(record.projectId) ||
    !KNEX_MYSQL_ACCOUNT_NAME.test(record.account) ||
    !KNEX_MYSQL_DATABASE_NAME.test(record.database) ||
    !KNEX_MYSQL_SERVER_IDENTITY[engine].test(record.serverIdentity)
  )
    throw invalid();
  return record;
};

export const readKnexMysqlAccountReceipt = async (
  directory: string,
  engine: MysqlEngineId,
): Promise<KnexMysqlAccountReceipt | null> => {
  if (!isEngine(engine)) throw invalid();
  const source = await readKnexPrivateRecord(
    directory,
    filename(engine),
    invalid,
  );
  return source === null ? null : parse(source, engine);
};

export const writeKnexMysqlAccountReceipt = async (
  directory: string,
  receipt: KnexMysqlAccountReceipt,
): Promise<void> => {
  if (!receipt || !isEngine(receipt.engine)) throw invalid();
  const source = JSON.stringify(receipt);
  parse(source, receipt.engine);
  await writeKnexPrivateRecord(
    directory,
    filename(receipt.engine),
    source,
    invalid,
  );
};
