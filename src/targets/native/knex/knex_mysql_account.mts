/**
 * Purpose: Give project migration code on MySQL or MariaDB one restricted database
 * account in place of the server's administrator: `rehearsal_knex_<hash>`@'%', with
 * every privilege on the sandbox's one database and nothing else. The account is
 * created once per sandbox, opened under a fresh password for one phase at a time and
 * locked again when the phase ends, whatever happened in it; its sessions are ended
 * and proven gone. Before and after each phase the server's own tables must show
 * exactly that shape. See docs/architecture.md, "Isolated native Knex migrations".
 */
import { createHash, randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import { isolatedWorkerLabel } from "../../../runtime/migrations/native/isolated_worker_label.mjs";
import {
  markKnexFailure,
  preserveKnexFailure,
  withKnexFailureBoundary,
  type KnexFailureStage,
} from "../../../runtime/migrations/native/knex/knex_failure_diagnostic.mjs";
import {
  getOperationCancellationSignal,
  throwIfOperationCancelled,
  withOperationCancellationShield,
} from "../../../shared/cancellation.mjs";
import type { MysqlEngineId } from "../../mysql/mysql_server.mjs";
import {
  KNEX_MYSQL_DATABASE_NAME,
  KNEX_MYSQL_SERVER_IDENTITY,
  readKnexMysqlAccountReceipt,
  writeKnexMysqlAccountReceipt,
  type KnexMysqlAccountReceipt,
} from "./knex_mysql_account_receipt.mjs";
import {
  activeKnexPhaseScope,
  currentKnexSqlCredentials,
  currentKnexSqlRemainingMs,
  runKnexPhaseScope,
  type KnexPhaseScope,
} from "./knex_phase_scope.mjs";
import type { KnexSqlCredentials } from "./knex_restricted_sql.mjs";

/** One account serves every phase: MySQL's 32-character limit leaves no room for a suffix. */
export type KnexMysqlPhase = "worker" | "restore" | "verify";
export const isKnexMysqlPhase = (value: unknown): value is KnexMysqlPhase =>
  value === "worker" || value === "restore" || value === "verify";

export const KNEX_MYSQL_PHASE_MILLISECONDS = 120_000;
/** How long ended sessions may take to leave the server's list. */
export const KNEX_MYSQL_SESSION_END_MILLISECONDS = 10_000;

export const knexMysqlAccountName = (projectId: string) =>
  `rehearsal_knex_${createHash("sha256").update(projectId).digest("hex").slice(0, 16)}`;

/** Every database-level privilege both engines have. */
const SHARED_PRIVILEGES = [
  "ALTER",
  "ALTER ROUTINE",
  "CREATE",
  "CREATE ROUTINE",
  "CREATE TEMPORARY TABLES",
  "CREATE VIEW",
  "DELETE",
  "DROP",
  "EVENT",
  "EXECUTE",
  "INDEX",
  "INSERT",
  "LOCK TABLES",
  "REFERENCES",
  "SELECT",
  "SHOW VIEW",
  "TRIGGER",
  "UPDATE",
];
/** Engines that keep their data in the server's own files. */
const LOCAL_STORAGE_ENGINES = [
  "InnoDB",
  "MyISAM",
  "MEMORY",
  "CSV",
  "ARCHIVE",
  "BLACKHOLE",
  "MRG_MYISAM",
  "PERFORMANCE_SCHEMA",
  "Aria",
  "SEQUENCE",
];
const SHARED_COUNTS = [
  "tablePrivileges",
  "columnPrivileges",
  "routinePrivileges",
  "proxies",
  "roles",
  "anonymousAccounts",
  "loadableFunctions",
  "foreignServers",
  "otherEngines",
];
const SETTINGS = ["eventScheduler", "localInfile"];

const text = (value: string) => `'${value.replaceAll("'", "''")}'`;

interface AccountProfile {
  /** What the running server calls itself, and the shape of that name. */
  readonly serverIdentitySql: string;
  readonly serverIdentity: RegExp;
  /**
   * Whether that name outlives a restart. Where it doesn't, the receipt names the
   * container the account was created in.
   */
  readonly serverIdentityIsKept: boolean;
  /** The password plugin the engine gives a new account, and its lock column's values. */
  readonly plugin: string;
  readonly locked: string;
  readonly unlocked: string;
  /** What `ALL PRIVILEGES` on a database means on this engine, sorted. */
  readonly privileges: readonly string[];
  readonly counts: readonly string[];
  readonly accountSql: (name: string) => string;
  readonly engineSql: (name: string) => readonly string[];
}

const PROFILES: Readonly<Record<MysqlEngineId, AccountProfile>> = Object.freeze(
  {
    mysql: {
      serverIdentitySql: "@@global.server_uuid",
      serverIdentity: KNEX_MYSQL_SERVER_IDENTITY.mysql,
      serverIdentityIsKept: true,
      plugin: "caching_sha2_password",
      locked: "Y",
      unlocked: "N",
      privileges: [...SHARED_PRIVILEGES].sort(),
      counts: [...SHARED_COUNTS, "dynamicPrivileges", "mandatoryRoles"],
      accountSql: (name) =>
        `SELECT 'account', Host, plugin, account_locked FROM mysql.user WHERE User = ${text(name)};`,
      engineSql: (name) => [
        `SELECT 'count', 'roles', (SELECT COUNT(*) FROM mysql.role_edges WHERE TO_USER = ${text(name)} OR FROM_USER = ${text(name)}) + (SELECT COUNT(*) FROM mysql.default_roles WHERE USER = ${text(name)} OR DEFAULT_ROLE_USER = ${text(name)});`,
        `SELECT 'count', 'dynamicPrivileges', COUNT(*) FROM mysql.global_grants WHERE USER = ${text(name)};`,
        // A mandatory role is granted to every account.
        "SELECT 'count', 'mandatoryRoles', CHAR_LENGTH(@@global.mandatory_roles);",
      ],
    },
    mariadb: {
      // A hash of the network card's address and the port: the same for as long as
      // the server runs, and another one once its container has been restarted.
      serverIdentitySql: "@@global.server_uid",
      serverIdentity: /^[A-Za-z0-9+/]{27}=$/u,
      serverIdentityIsKept: false,
      plugin: "mysql_native_password",
      locked: "1",
      unlocked: "0",
      privileges: [
        ...SHARED_PRIVILEGES,
        "DELETE HISTORY",
        "SHOW CREATE ROUTINE",
      ].sort(),
      counts: [...SHARED_COUNTS, "publicGrants"],
      accountSql: (name) =>
        `SELECT 'account', Host, COALESCE(JSON_VALUE(Priv, '$.plugin'), ''), COALESCE(JSON_VALUE(Priv, '$.account_locked'), '') FROM mysql.global_priv WHERE User = ${text(name)};`,
      engineSql: (name) => [
        `SELECT 'count', 'roles', COUNT(*) FROM mysql.roles_mapping WHERE User = ${text(name)} OR Role = ${text(name)};`,
        // What PUBLIC holds, every account holds.
        "SELECT 'count', 'publicGrants', (SELECT COUNT(*) FROM mysql.global_priv WHERE User = 'PUBLIC') + (SELECT COUNT(*) FROM mysql.db WHERE User = 'PUBLIC') + (SELECT COUNT(*) FROM mysql.tables_priv WHERE User = 'PUBLIC') + (SELECT COUNT(*) FROM mysql.columns_priv WHERE User = 'PUBLIC') + (SELECT COUNT(*) FROM mysql.procs_priv WHERE User = 'PUBLIC');",
      ],
    },
  },
);

const sessionsSql = (name: string) =>
  `SELECT 'session', ID FROM information_schema.PROCESSLIST WHERE USER = ${text(name)};`;

/**
 * One script that reads, from the server's own tables only, everything a phase must
 * prove. Each row starts with a tag; the host does the comparing.
 */
const observationSql = (profile: AccountProfile, name: string): string => {
  const grantee = text(`'${name}'@'%'`);
  return [
    `SELECT 'server', ${profile.serverIdentitySql};`,
    profile.accountSql(name),
    sessionsSql(name),
    `SELECT 'global', PRIVILEGE_TYPE, IS_GRANTABLE FROM information_schema.USER_PRIVILEGES WHERE GRANTEE = ${grantee};`,
    `SELECT 'schema', TABLE_SCHEMA, PRIVILEGE_TYPE, IS_GRANTABLE FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE = ${grantee};`,
    `SELECT 'count', 'tablePrivileges', COUNT(*) FROM information_schema.TABLE_PRIVILEGES WHERE GRANTEE = ${grantee};`,
    `SELECT 'count', 'columnPrivileges', COUNT(*) FROM information_schema.COLUMN_PRIVILEGES WHERE GRANTEE = ${grantee};`,
    `SELECT 'count', 'routinePrivileges', COUNT(*) FROM mysql.procs_priv WHERE User = ${text(name)};`,
    `SELECT 'count', 'proxies', COUNT(*) FROM mysql.proxies_priv WHERE User = ${text(name)} OR Proxied_user = ${text(name)};`,
    ...profile.engineSql(name),
    // An account with no name can answer for any name from a host it matches.
    "SELECT 'count', 'anonymousAccounts', COUNT(*) FROM mysql.user WHERE User = '';",
    "SELECT 'count', 'loadableFunctions', COUNT(*) FROM mysql.func;",
    "SELECT 'count', 'foreignServers', COUNT(*) FROM mysql.servers;",
    `SELECT 'count', 'otherEngines', COUNT(*) FROM information_schema.ENGINES WHERE SUPPORT IN ('YES', 'DEFAULT') AND ENGINE NOT IN (${LOCAL_STORAGE_ENGINES.map(text).join(", ")});`,
    "SELECT 'setting', 'eventScheduler', @@global.event_scheduler;",
    "SELECT 'setting', 'localInfile', @@global.local_infile;",
  ].join("\n");
};

interface Observation {
  readonly serverIdentity: string;
  readonly accounts: readonly {
    readonly host: string;
    readonly plugin: string;
    readonly locked: string;
  }[];
  readonly sessions: readonly string[];
  readonly global: readonly string[];
  readonly schema: readonly {
    readonly pattern: string;
    readonly privilege: string;
    readonly grantable: string;
  }[];
  readonly counts: ReadonlyMap<string, number>;
  readonly settings: ReadonlyMap<string, string>;
}

const SESSION_ID = /^[1-9][0-9]{0,19}$/u;

const lines = (output: string): string[] => {
  const all = output.split("\n");
  if (all.at(-1) === "") all.pop();
  return all;
};

/** The listed session ids; null for anything but session rows. */
const parseSessions = (output: string): string[] | null => {
  const sessions: string[] = [];
  for (const line of lines(output)) {
    const fields = line.split("\t");
    const [tag, id = ""] = fields;
    if (fields.length !== 2 || tag !== "session" || !SESSION_ID.test(id))
      return null;
    sessions.push(id);
  }
  return sessions;
};

const defaultPause = (milliseconds: number) =>
  new Promise<void>((done) => setTimeout(done, milliseconds));

/**
 * End one session of the project's restricted account when the server still lists it,
 * and say whether it has left the list. Both engines keep a session whose statement
 * is still running after its client has gone. Only that account's sessions are looked
 * at, so no other session can be named.
 */
export const endKnexMysqlAccountSession = async ({
  projectId,
  sessionId,
  runSql,
  pause = defaultPause,
}: {
  projectId: string;
  /** The connection id the server gave in its greeting: an unsigned 32-bit number. */
  sessionId: number;
  /** Run a script as the server's administrator with no database selected. */
  runSql: (sql: string) => Promise<string>;
  pause?: (milliseconds: number) => Promise<void>;
}): Promise<boolean> => {
  if (
    !Number.isSafeInteger(sessionId) ||
    sessionId <= 0 ||
    sessionId > 0xffff_ffff
  )
    return false;
  const name = knexMysqlAccountName(projectId),
    id = String(sessionId),
    until = performance.now() + KNEX_MYSQL_SESSION_END_MILLISECONDS;
  for (;;) {
    const listed = parseSessions(
      await runSql(`SET SESSION sql_mode='';\n${sessionsSql(name)}`),
    );
    if (!listed) return false;
    if (!listed.includes(id)) return true;
    if (performance.now() >= until) return false;
    try {
      await runSql(`KILL ${id};`);
    } catch {
      // A session that ended by itself fails the statement; the next list decides.
    }
    await pause(100);
  }
};

/** Null for anything but the exact rows the script asks for. */
const parseObservation = (
  output: string,
  engine: MysqlEngineId,
): Observation | null => {
  const profile = PROFILES[engine];
  let serverIdentity: string | null = null;
  const accounts: { host: string; plugin: string; locked: string }[] = [],
    sessions: string[] = [],
    global: string[] = [],
    schema: { pattern: string; privilege: string; grantable: string }[] = [],
    counts = new Map<string, number>(),
    settings = new Map<string, string>();
  for (const line of lines(output)) {
    const fields = line.split("\t");
    const [tag, first = "", second = "", third = ""] = fields;
    if (tag === "server") {
      if (
        fields.length !== 2 ||
        serverIdentity !== null ||
        !profile.serverIdentity.test(first)
      )
        return null;
      serverIdentity = first;
    } else if (tag === "account") {
      if (fields.length !== 4) return null;
      accounts.push({ host: first, plugin: second, locked: third });
    } else if (tag === "session") {
      if (fields.length !== 2 || !SESSION_ID.test(first)) return null;
      sessions.push(first);
    } else if (tag === "global") {
      if (fields.length !== 3) return null;
      global.push(`${first}/${second}`);
    } else if (tag === "schema") {
      if (fields.length !== 4) return null;
      schema.push({ pattern: first, privilege: second, grantable: third });
    } else if (tag === "count") {
      if (
        fields.length !== 3 ||
        !profile.counts.includes(first) ||
        counts.has(first) ||
        !/^(?:0|[1-9][0-9]{0,9})$/u.test(second)
      )
        return null;
      counts.set(first, Number(second));
    } else if (tag === "setting") {
      if (
        fields.length !== 3 ||
        !SETTINGS.includes(first) ||
        settings.has(first)
      )
        return null;
      settings.set(first, second);
    } else return null;
  }
  if (
    serverIdentity === null ||
    counts.size !== profile.counts.length ||
    settings.size !== SETTINGS.length
  )
    return null;
  return {
    serverIdentity,
    accounts,
    sessions,
    global,
    schema,
    counts,
    settings,
  };
};

/** No role, plugin, engine or setting gives any account a way out of the server. */
const serverIsContained = (observation: Observation): boolean =>
  [...observation.counts.values()].every((count) => count === 0) &&
  ["OFF", "DISABLED"].includes(
    observation.settings.get("eventScheduler") ?? "",
  ) &&
  observation.settings.get("localInfile") === "0";

/** The name has one account only, for host `%`, in that lock state. */
const accountIs = (
  observation: Observation,
  engine: MysqlEngineId,
  state: "locked" | "unlocked",
  plugin: "expected" | "any" = "expected",
): boolean => {
  const profile = PROFILES[engine],
    [account] = observation.accounts;
  return (
    observation.accounts.length === 1 &&
    account !== undefined &&
    account.host === "%" &&
    (plugin === "any" || account.plugin === profile.plugin) &&
    account.locked === (state === "locked" ? profile.locked : profile.unlocked)
  );
};

/** No privilege that reaches past one database. */
const holdsNoGlobalPrivilege = (observation: Observation): boolean =>
  observation.global.length === 1 && observation.global[0] === "USAGE/NO";

/** Exactly `ALL PRIVILEGES` on the one database, none of it grantable. */
const holdsItsDatabase = (
  observation: Observation,
  engine: MysqlEngineId,
  pattern: string,
): boolean =>
  observation.schema.every(
    (row) => row.pattern === pattern && row.grantable === "NO",
  ) &&
  observation.schema
    .map((row) => row.privilege)
    .sort()
    .join(",") === PROFILES[engine].privileges.join(",");

type ProofStage =
  | "invalid-phase"
  | "nested-binding"
  | "sql-binding-or-result"
  | "identity"
  | "receipt"
  | "inactive-role"
  | "effective-privileges"
  | "postcondition";
const refusal = (phase: KnexMysqlPhase | "unknown", stage: ProofStage) =>
  markKnexFailure(
    new Error(
      `${isolatedWorkerLabel()} worker database privilege isolation is unavailable or unsafe; the owned target is retained. [knex-proof phase=${phase} stage=${stage}]`,
    ),
    { phase, stage, reason: "guard-refused" },
  );

export const withKnexMysqlRestrictedAccount = async <T,>({
  engine,
  projectId,
  phase = "worker",
  database,
  runtimeWorkdir,
  runSql,
  assertOwnedTarget,
  verifyTarget,
  work,
  pause = defaultPause,
}: {
  engine: MysqlEngineId;
  projectId: string;
  phase?: KnexMysqlPhase;
  database: string;
  runtimeWorkdir: string;
  /**
   * Run a script as the server's administrator with no database selected and return
   * what it printed. A failed script rejects, with provider output withheld.
   */
  runSql: (sql: string) => Promise<string>;
  assertOwnedTarget: () => string | Promise<string>;
  /** Full ownership proof, run before the phase binds a target. */
  verifyTarget?: () => Promise<string>;
  work: (credentials: KnexSqlCredentials) => Promise<T>;
  pause?: (milliseconds: number) => Promise<void>;
}): Promise<T> => {
  let failureStage: KnexFailureStage = "admission";
  return withKnexFailureBoundary(
    () => ({
      phase: isKnexMysqlPhase(phase) ? phase : "unknown",
      stage: failureStage,
      reason: "unclassified",
    }),
    async () => {
      if (!isKnexMysqlPhase(phase)) throw refusal("unknown", "invalid-phase");
      let proofStage: ProofStage = "nested-binding";
      const refused = () => refusal(phase, proofStage);
      failureStage = "nested-binding";
      if (
        !Object.hasOwn(PROFILES, engine) ||
        !KNEX_MYSQL_DATABASE_NAME.test(database)
      )
        throw refused();
      const active = activeKnexPhaseScope();
      if (active) currentKnexSqlRemainingMs("nested-binding");
      if (verifyTarget) {
        failureStage = "admission";
        await verifyTarget();
        failureStage = "nested-binding";
      }
      if (active) {
        // The one account can't hold two phases' passwords: only the same phase nests.
        if (
          active.phase !== phase ||
          active.projectId !== projectId ||
          active.database !== database ||
          active.runtimeWorkdir !== runtimeWorkdir ||
          (await assertOwnedTarget()) !== active.identity
        )
          throw refused();
        return work(currentKnexSqlCredentials());
      }
      const parent = getOperationCancellationSignal();
      const deadline = performance.now() + KNEX_MYSQL_PHASE_MILLISECONDS;
      const deadlineSignal = AbortSignal.timeout(KNEX_MYSQL_PHASE_MILLISECONDS);
      const phaseSignal = AbortSignal.any([
        deadlineSignal,
        ...(parent ? [parent] : []),
      ]);
      let cleaning = false;
      const assertBudget = () => {
        throwIfOperationCancelled();
        try {
          phaseSignal.throwIfAborted();
        } catch (error) {
          throw markKnexFailure(error, {
            phase,
            stage: proofStage,
            reason:
              deadlineSignal.aborted &&
              phaseSignal.reason === deadlineSignal.reason
                ? "deadline"
                : "unclassified",
          });
        }
        if (performance.now() >= deadline)
          throw markKnexFailure(
            new Error(
              `Restricted ${isolatedWorkerLabel()} phase deadline expired; dispatch is refused.`,
            ),
            { phase, stage: proofStage, reason: "deadline" },
          );
      };
      const name = knexMysqlAccountName(projectId),
        account = `${text(name)}@'%'`,
        // In a grant, `_` in a database name matches any character unless escaped.
        pattern = database.replaceAll("_", "\\_"),
        identity = await assertOwnedTarget();
      const password = randomBytes(32).toString("hex");
      const sql = async (script: string) => {
        if (!cleaning) assertBudget();
        try {
          if ((await assertOwnedTarget()) !== identity) throw refused();
          if (!cleaning) assertBudget();
          // The sandbox's configured sql_mode must not change how these scripts read.
          return await runSql(`SET SESSION sql_mode='';\n${script}`);
        } catch (error) {
          throw preserveKnexFailure(
            error,
            refusal(phase, "sql-binding-or-result"),
          );
        }
      };
      const observe = async (): Promise<Observation> => {
        const observation = parseObservation(
          await sql(observationSql(PROFILES[engine], name)),
          engine,
        );
        if (!observation) throw refused();
        return observation;
      };
      const lock = () =>
        // A password nobody keeps: whatever the phase knew or set stops working.
        sql(
          `ALTER USER ${account} IDENTIFIED BY ${text(randomBytes(32).toString("hex"))} ACCOUNT LOCK;`,
        );
      failureStage = "receipt";
      proofStage = "receipt";
      const receipt = await readKnexMysqlAccountReceipt(runtimeWorkdir, engine);
      proofStage = "identity";
      const before = await observe();
      const exists = before.accounts.length > 0;
      // Where the account lives, in a form that is still true after a restart.
      const createdIn = PROFILES[engine].serverIdentityIsKept
        ? before.serverIdentity
        : identity;
      if (!KNEX_MYSQL_SERVER_IDENTITY[engine].test(createdIn)) throw refused();
      const owned: KnexMysqlAccountReceipt = {
        schemaVersion: 1,
        kind: "knex-mysql-restricted-account",
        projectId,
        engine,
        account: name,
        database,
        serverIdentity: createdIn,
      };
      const isOwned = (found: KnexMysqlAccountReceipt | null) =>
        found !== null && JSON.stringify(found) === JSON.stringify(owned);
      proofStage = "receipt";
      // An account is adopted only with its receipt. A receipt alone is the trace of a
      // first phase that stopped before it created the account.
      if (exists ? !isOwned(receipt) : receipt !== null && !isOwned(receipt))
        throw refused();
      proofStage = "inactive-role";
      if (
        before.sessions.length !== 0 ||
        (exists
          ? !accountIs(before, engine, "locked")
          : before.global.length !== 0 || before.schema.length !== 0)
      )
        throw refused();
      proofStage = "effective-privileges";
      // No privileges yet is the trace of a first phase that stopped before its grant.
      const granted = exists && before.schema.length !== 0;
      if (
        !serverIsContained(before) ||
        (exists && !holdsNoGlobalPrivilege(before)) ||
        (granted && !holdsItsDatabase(before, engine, pattern))
      )
        throw refused();
      let created = false,
        failed: unknown;

      try {
        if (!exists) {
          proofStage = "receipt";
          if (receipt === null)
            await writeKnexMysqlAccountReceipt(runtimeWorkdir, owned);
          proofStage = "identity";
          // Locked from its first moment, under a password nobody keeps.
          await sql(
            `CREATE USER ${account} IDENTIFIED BY ${text(randomBytes(32).toString("hex"))} ACCOUNT LOCK;`,
          );
          created = true;
        }
        if (!granted) {
          proofStage = "effective-privileges";
          await sql(`GRANT ALL PRIVILEGES ON \`${pattern}\`.* TO ${account};`);
          const fresh = await observe();
          if (
            fresh.serverIdentity !== before.serverIdentity ||
            !accountIs(fresh, engine, "locked") ||
            fresh.sessions.length !== 0 ||
            !serverIsContained(fresh) ||
            !holdsNoGlobalPrivilege(fresh) ||
            !holdsItsDatabase(fresh, engine, pattern)
          )
            throw refused();
        }
        await sql(
          `ALTER USER ${account} IDENTIFIED BY ${text(password)} ACCOUNT UNLOCK;`,
        );
        const credentials = { user: name, password, database };
        failureStage = "admission";
        const scope: KnexPhaseScope = {
          phase,
          projectId,
          database,
          runtimeWorkdir,
          identity,
          credentials,
          signal: phaseSignal,
          deadlineSignal,
          deadline,
          checkpoint: "execution",
        };
        const result = await runKnexPhaseScope(scope, () => {
          currentKnexSqlRemainingMs("admission");
          failureStage = "execution";
          return work(credentials);
        });
        failureStage = "postcondition";
        proofStage = "postcondition";
        // Past the deadline or after a cancellation this refuses before it reads.
        const after = await observe();
        if (
          after.serverIdentity !== before.serverIdentity ||
          !accountIs(after, engine, "unlocked") ||
          !serverIsContained(after) ||
          !holdsNoGlobalPrivilege(after) ||
          !holdsItsDatabase(after, engine, pattern)
        )
          throw refused();
        return result;
      } catch (error) {
        failed = error;
        throw error;
      } finally {
        cleaning = true;
        await withOperationCancellationShield(async () => {
          try {
            const fresh = await observe();
            if (fresh.serverIdentity !== before.serverIdentity) throw refused();
            if (fresh.accounts.length === 0) {
              // The account was never created: there is nothing to lock.
              if (exists || created || fresh.sessions.length !== 0)
                throw refused();
              return;
            }
            // Only the account this runtime holds the receipt for is ever changed.
            if (
              !isOwned(
                await readKnexMysqlAccountReceipt(runtimeWorkdir, engine),
              )
            )
              throw refused();
            // Whatever else the server shows under this name, the account for `%`
            // stops taking logins; the proof below still wants it to be the only one.
            await lock();
            // Locking stops new logins; sessions already open are ended one by one.
            const until =
              performance.now() + KNEX_MYSQL_SESSION_END_MILLISECONDS;
            for (;;) {
              const listed = parseSessions(await sql(sessionsSql(name)));
              if (!listed) throw refused();
              if (listed.length === 0) break;
              if (performance.now() >= until) throw refused();
              try {
                await sql(listed.map((id) => `KILL ${id};`).join("\n"));
              } catch {
                // A session that ended by itself fails the batch; the next list decides.
              }
              await pause(100);
            }
            const settled = await observe();
            if (
              settled.serverIdentity !== before.serverIdentity ||
              !accountIs(settled, engine, "locked", "any") ||
              settled.sessions.length !== 0
            )
              throw refused();
          } catch {
            throw markKnexFailure(
              new AggregateError(
                failed ? [failed] : [],
                `${isolatedWorkerLabel()} restricted-account cleanup is unconfirmed; the data volume and recovery state are retained.`,
              ),
              { phase, stage: "cleanup", reason: "cleanup-unconfirmed" },
            );
          }
        });
      }
    },
  );
};
