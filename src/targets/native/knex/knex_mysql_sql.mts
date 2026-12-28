/**
 * Purpose: The two ways the isolated migration tools reach a MySQL or MariaDB sandbox
 * from outside the worker, both through the engine's own client inside the one
 * verified container. The administrator, over the socket and with no database
 * selected, asks the server's own tables about accounts and privileges and changes
 * only the restricted account, so it never resolves or runs anything a migration
 * made. The restricted account, over TCP, runs everything that reads or writes what
 * migrations own. A failure carries no SQL, credential or provider output.
 */
import { isolatedWorkerLabel } from "../../../runtime/migrations/native/isolated_worker_label.mjs";
import {
  markKnexFailure,
  withKnexFailureBoundary,
} from "../../../runtime/migrations/native/knex/knex_failure_diagnostic.mjs";
import { throwIfOperationCancelled } from "../../../shared/cancellation.mjs";
import {
  MYSQL_COMMAND_BUDGETS,
  type MysqlCommandRunner,
} from "../../mysql/mysql_process.mjs";
import { mysqlEngine, type MysqlEngineId } from "../../mysql/mysql_server.mjs";
import {
  KNEX_MYSQL_ACCOUNT_NAME,
  KNEX_MYSQL_DATABASE_NAME,
} from "./knex_mysql_account_receipt.mjs";
import {
  currentKnexFailurePhase,
  currentKnexSqlRemainingMs,
  currentKnexSqlSignal,
} from "./knex_phase_scope.mjs";
import type { KnexSqlCredentials } from "./knex_restricted_sql.mjs";

export const KNEX_MYSQL_SQL_MAXIMUM_BYTES = 65536;

const CONTAINER_ID = /^[a-f0-9]{64}$/u;
/** One session per call: a client that reconnected would lose its session settings. */
const SHARED_CLIENT_OPTIONS = [
  "--batch",
  "--raw",
  "--skip-column-names",
  "--default-character-set=utf8mb4",
  "--skip-reconnect",
];

const administratorFailure = () =>
  new Error(
    `Bounded owned ${isolatedWorkerLabel()} administrative query failed; SQL, credentials and provider output are withheld.`,
  );

/** `docker exec` for the administrator's client: the socket, and no database. */
export const knexMysqlAdministratorArguments = ({
  containerId,
  engine,
}: {
  readonly containerId: string;
  readonly engine: MysqlEngineId;
}): readonly string[] => {
  if (
    !CONTAINER_ID.test(containerId) ||
    (engine !== "mysql" && engine !== "mariadb")
  )
    throw administratorFailure();
  const profile = mysqlEngine(engine);
  return [
    "exec",
    "--interactive",
    containerId,
    "sh",
    "-c",
    // The password stays in the container's own environment.
    `MYSQL_PWD="$${profile.environmentPrefix}_ROOT_PASSWORD" exec ${[
      profile.client,
      "--protocol=SOCKET",
      "--user=root",
      ...SHARED_CLIENT_OPTIONS,
      ...profile.clientOptions,
    ].join(" ")}`,
  ];
};

/** Run account or metadata SQL as the administrator and return what it printed. */
export const runKnexMysqlAdministratorSql = async ({
  runCommand,
  containerId,
  engine,
  sql,
}: {
  readonly runCommand: MysqlCommandRunner;
  readonly containerId: string;
  readonly engine: MysqlEngineId;
  readonly sql: string;
}): Promise<string> => {
  const args = knexMysqlAdministratorArguments({ containerId, engine });
  if (Buffer.byteLength(sql) > KNEX_MYSQL_SQL_MAXIMUM_BYTES)
    throw administratorFailure();
  const result = await runCommand("docker", args, {
    input: sql,
    capture: true,
    allowFailure: true,
    purpose: "metadata",
  });
  // The client's message may quote the statement, which may hold a password.
  if (result.status !== 0) throw administratorFailure();
  return result.stdout;
};

const refused = () =>
  markKnexFailure(
    new Error(
      `Restricted ${isolatedWorkerLabel()} SQL authentication, target or execution could not be verified; private SQL and provider output are withheld.`,
    ),
    {
      phase: currentKnexFailurePhase(),
      stage: "sql",
      reason: "execution-unconfirmed",
    },
  );

/**
 * `docker exec` for the restricted account's client. It logs in over TCP so the
 * server authenticates the named account, never whoever owns the socket; the
 * password is forwarded from the `docker` client's environment.
 */
export const knexMysqlRestrictedInvocation = ({
  containerId,
  engine,
  credentials,
}: {
  readonly containerId: string;
  readonly engine: MysqlEngineId;
  readonly credentials: KnexSqlCredentials;
}): {
  readonly args: readonly string[];
  readonly environment: { readonly MYSQL_PWD: string };
} => {
  if (
    !CONTAINER_ID.test(containerId) ||
    (engine !== "mysql" && engine !== "mariadb") ||
    !KNEX_MYSQL_ACCOUNT_NAME.test(credentials.user) ||
    !/^[a-f0-9]{64}$/u.test(credentials.password) ||
    !KNEX_MYSQL_DATABASE_NAME.test(credentials.database)
  )
    throw refused();
  const profile = mysqlEngine(engine);
  return {
    args: [
      "exec",
      "--interactive",
      "--env",
      "MYSQL_PWD",
      containerId,
      profile.client,
      "--protocol=TCP",
      "--host=127.0.0.1",
      "--port=3306",
      "--connect-timeout=5",
      `--user=${credentials.user}`,
      ...SHARED_CLIENT_OPTIONS,
      ...profile.clientOptions,
      ...profile.loopbackClientOptions,
      `--database=${credentials.database}`,
    ],
    environment: { MYSQL_PWD: credentials.password },
  };
};

/** Run one bounded script as the restricted account; inside a phase, within its time. */
export const runKnexMysqlRestrictedSql = async ({
  runCommand,
  engine,
  credentials,
  assertOwnedTarget,
  sql,
}: {
  readonly runCommand: MysqlCommandRunner;
  readonly engine: MysqlEngineId;
  readonly credentials: KnexSqlCredentials;
  readonly assertOwnedTarget: () => string | Promise<string>;
  readonly sql: string;
}): Promise<string> =>
  withKnexFailureBoundary(
    { phase: currentKnexFailurePhase(), stage: "sql", reason: "unclassified" },
    async () => {
      throwIfOperationCancelled();
      if (Buffer.byteLength(sql) > KNEX_MYSQL_SQL_MAXIMUM_BYTES)
        throw refused();
      const containerId = await assertOwnedTarget();
      const invocation = knexMysqlRestrictedInvocation({
        containerId,
        engine,
        credentials,
      });
      const signal = currentKnexSqlSignal();
      const result = await runCommand("docker", invocation.args, {
        input: sql,
        capture: true,
        allowFailure: true,
        purpose: "metadata",
        environment: invocation.environment,
        timeoutMilliseconds: signal
          ? Math.min(
              MYSQL_COMMAND_BUDGETS.metadata,
              currentKnexSqlRemainingMs(),
            )
          : MYSQL_COMMAND_BUDGETS.metadata,
        ...(signal ? { signal } : {}),
      });
      throwIfOperationCancelled();
      if (signal) currentKnexSqlRemainingMs();
      if (result.status !== 0 || (await assertOwnedTarget()) !== containerId)
        throw refused();
      if (signal) currentKnexSqlRemainingMs();
      return result.stdout;
    },
  );
