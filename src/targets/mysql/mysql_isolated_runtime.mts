/**
 * Purpose: Run a project's own Knex or TypeORM migrations on the MySQL or MariaDB
 * sandbox. They are project code, so they run only in the isolated worker, signed in
 * as the project's restricted account. That account also reads the tool's ledger and
 * loads the baseline's rows: the server's administrator never reads, writes or
 * recreates anything a migration made, because a view, trigger or routine would then
 * run with the administrator's privileges. A failed or interrupted run keeps its
 * container stopped beside a failure receipt until an explicit reset. See
 * docs/mysql.md, "Knex migrations" and "TypeORM migrations".
 */
import { pathToFileURL } from "node:url";
import type { BaselineManifest } from "../../baseline/artifact.mjs";
import type { loadRehearsalConfig } from "../../project/configuration.mjs";
import type { MysqlMigrationTool } from "../../project/configuration/configuration_migration_tool.mjs";
import {
  isIsolatedMigrationFile,
  type AnyMigrationFileEntry,
} from "../../runtime/migrations/migration_identity.mjs";
import { isolatedToolProfile } from "../../runtime/migrations/native/isolated_migration_tools.mjs";
import {
  preserveKnexFailure,
  readKnexFailure,
} from "../../runtime/migrations/native/knex/knex_failure_diagnostic.mjs";
import { KNEX_MYSQL_LEDGER_TABLES } from "../../runtime/migrations/native/knex/knex_mysql_history.mjs";
import { parseNativeMigrationBinding } from "../../runtime/migrations/native/native_migration_contract.mjs";
import { readConfiguredMigrationSource } from "../../runtime/migrations/native/native_migration_source.mjs";
import { TYPEORM_MYSQL_LEDGER_TABLES } from "../../runtime/migrations/native/typeorm/typeorm_mysql_history.mjs";
import { createCandidateMigrationReceipt } from "../../runtime/recovery/restore.mjs";
import { throwIfOperationCancelled } from "../../shared/cancellation.mjs";
import {
  confirmKnexContainer,
  runKnexDockerCommand,
} from "../native/knex/knex_admin_sql.mjs";
import { createKnexFailureRecovery } from "../native/knex/knex_failure_recovery.mjs";
import { withKnexMigrationPhase } from "../native/knex/knex_migration_phase.mjs";
import { deployIsolatedMysqlMigrations } from "../native/knex/knex_migration_process.mjs";
import {
  KNEX_MYSQL_PHASE_MILLISECONDS,
  withKnexMysqlRestrictedAccount,
  type KnexMysqlPhase,
} from "../native/knex/knex_mysql_account.mjs";
import {
  runKnexMysqlAdministratorSql,
  runKnexMysqlRestrictedClient,
  runKnexMysqlRestrictedSql,
} from "../native/knex/knex_mysql_sql.mjs";
import { currentKnexSqlCredentials } from "../native/knex/knex_phase_scope.mjs";
import { inspectKnexWorkerEngine } from "../native/knex/knex_worker_engine.mjs";
import type { MysqlCommandRunner } from "./mysql_process.mjs";
import { restoreMysqlBaseline } from "./mysql_restore.mjs";
import type { MysqlRestorePlan } from "./mysql_restore.mjs";
import type { MysqlEngine } from "./mysql_server.mjs";

type Loaded = Awaited<ReturnType<typeof loadRehearsalConfig>>;

/** The tables each tool keeps its own ledger in; a baseline's rows never fill them. */
const LEDGER_TABLES: Readonly<
  Record<MysqlMigrationTool["kind"], readonly string[]>
> = {
  knex: KNEX_MYSQL_LEDGER_TABLES,
  typeorm: TYPEORM_MYSQL_LEDGER_TABLES,
};

export const createMysqlIsolatedRuntime = ({
  loaded,
  engine,
  tool,
  runCommand,
  names,
  database,
  port,
  assertOwnedTarget,
  assertExpectedBaseline,
  clientFailure,
}: {
  loaded: Pick<Loaded, "config" | "projectRoot" | "paths">;
  engine: MysqlEngine;
  tool: MysqlMigrationTool;
  runCommand: MysqlCommandRunner;
  /** The sandbox's one container and volume. */
  names: { readonly container: string; readonly volume: string };
  database: string;
  /** The loopback port the sandbox publishes. */
  port: number;
  /** The full proof that the running container is this project's, returning its id. */
  assertOwnedTarget: () => Promise<string>;
  assertExpectedBaseline: (baseline: BaselineManifest) => Promise<void>;
  /** The client's error code, SQLSTATE and line for a failed step; never its text. */
  clientFailure: (step: string, stderr: string) => Error;
}) => {
  const profile = isolatedToolProfile(tool.kind, engine.id);
  const { projectRoot } = loaded;
  const projectId = loaded.config.runtime.projectId;
  const runtimeWorkdir = loaded.paths.runtimeWorkdir;
  const recovery = createKnexFailureRecovery({
    runtimeWorkdir,
    containerName: names.container,
    volumeName: names.volume,
    projectId,
    run: (args) => runKnexDockerCommand({ cwd: projectRoot, args }),
    database: engine.label,
  });

  // Each phase proves the whole binding first. Everything inside it then checks that
  // this exact container is still running: an id is never reused, and a container's
  // image, mounts, ports and labels can't change.
  let targetId: string | undefined;
  const verifyTarget = async (): Promise<string> => {
    targetId = undefined;
    targetId = await assertOwnedTarget();
    return targetId;
  };
  const ownedTarget = (): string => {
    if (!targetId)
      throw new Error(
        `${profile.label} target ownership is unverified; no SQL was dispatched.`,
      );
    confirmKnexContainer({
      cwd: projectRoot,
      containerId: targetId,
      database: engine.label,
    });
    return targetId;
  };
  const runAdministratorSql = async (sql: string): Promise<string> =>
    runKnexMysqlAdministratorSql({
      runCommand,
      containerId: ownedTarget(),
      engine: engine.id,
      sql,
    });
  const withPhase = <T,>(
    phase: KnexMysqlPhase,
    work: () => Promise<T>,
  ): Promise<T> =>
    withKnexMysqlRestrictedAccount({
      engine: engine.id,
      projectId,
      phase,
      database,
      runtimeWorkdir,
      runSql: runAdministratorSql,
      assertOwnedTarget: ownedTarget,
      verifyTarget,
      work,
    });
  /** The phase's own client: the restricted account, on the verified container. */
  const restricted = () => ({
    runCommand,
    engine: engine.id,
    credentials: currentKnexSqlCredentials(),
    assertOwnedTarget: ownedTarget,
  });

  const toolEntries = (currentFiles: readonly AnyMigrationFileEntry[]) =>
    currentFiles.map((entry) => {
      if (
        !isIsolatedMigrationFile(entry) ||
        entry.nativeIdentity.kind !== tool.kind
      )
        throw new Error(`${profile.label} native names are required.`);
      return entry;
    });

  /** The tool's own ledger, read by the restricted account inside a phase. */
  const readLedger = async () => {
    let rows: unknown;
    try {
      rows = profile.ledgerRows(
        await runKnexMysqlRestrictedSql({
          ...restricted(),
          sql: profile.ledgerSql,
          purpose: "sql",
        }),
      );
    } catch (error) {
      // A lost transport or a cancellation keeps its own meaning.
      if (error instanceof AggregateError) throw error;
      throwIfOperationCancelled();
      throw preserveKnexFailure(
        error,
        new Error(
          `${profile.label} native runtime ledger is unavailable; provider output is withheld.`,
        ),
      );
    }
    return profile.normalizeLedger(rows);
  };

  /** Check the ledger against the reviewed files and count the applied candidates. */
  const verify = (
    baseline: BaselineManifest,
    currentFiles: readonly AnyMigrationFileEntry[],
  ) =>
    withPhase("verify", async () => {
      const ledger = profile.verifyLedger({
        rows: await readLedger(),
        entries: toolEntries(currentFiles),
      });
      const baselineCount = Object.keys(baseline.migrations).length;
      if (ledger.length < baselineCount)
        throw new Error(
          `${profile.label} runtime ledger is missing its baseline prefix.`,
        );
      return { appliedCandidateCount: ledger.length - baselineCount };
    });

  const plan = async (baseline: BaselineManifest) => {
    const source = await readConfiguredMigrationSource(loaded);
    return {
      currentFiles: source.entries,
      nativeMigrations: source.binding,
      ...createCandidateMigrationReceipt({
        baselineManifest: baseline,
        currentFiles: source.entries,
        nativeMigrations: source.binding,
      }),
    };
  };
  type Plan = Awaited<ReturnType<typeof plan>>;

  const deploy = async ({
    phase,
    baseline,
    directory,
    entries,
    binding,
  }: {
    phase: "baseline" | "candidate";
    baseline: BaselineManifest;
    directory: string;
    entries: ReturnType<typeof toolEntries>;
    binding: Parameters<typeof deployIsolatedMysqlMigrations>[0]["binding"];
  }) => {
    await verifyTarget();
    // The deploy holds the restricted account itself; a failed migration is named
    // once that account is locked again.
    await withKnexMigrationPhase(phase, () =>
      deployIsolatedMysqlMigrations({
        projectRoot,
        tool,
        engine: engine.id,
        database,
        port,
        directory,
        runtimeWorkdir,
        projectId,
        entries,
        binding,
        runAdministratorSql,
        assertOwnedTarget: ownedTarget,
        assertExpectedBaseline: () => assertExpectedBaseline(baseline),
      }),
    );
  };

  return {
    /** The configured tool's name in messages. */
    label: profile.label,
    /** The tool's own tables, which the restore leaves to the tool. */
    ledgerTables: LEDGER_TABLES[tool.kind],
    plan,
    /**
     * Read the reviewed source and check that the worker can run, before anything is
     * changed or removed.
     */
    prepareMutation: async (
      baseline: BaselineManifest,
      confirm?: (receipt: Plan) => void,
    ): Promise<Plan> => {
      const receipt = await plan(baseline);
      inspectKnexWorkerEngine({ cwd: projectRoot, projectId, runtimeWorkdir });
      confirm?.(receipt);
      return receipt;
    },
    /** Missing runtime metadata never makes an existing container or volume disposable. */
    assertFirstStartAbsent: recovery.assertFirstStartAbsent,
    /**
     * Record a failed or interrupted run and stop the container; nothing is removed.
     * A failed migrate names the candidates it was running.
     */
    retain: recovery.retain,
    verify,
    /** Replay the baseline's own migrations on the empty database, then check the ledger. */
    replayBaseline: async (baseline: BaselineManifest, directory: string) => {
      const producer = parseNativeMigrationBinding(baseline.nativeMigrations);
      if (producer.kind !== tool.kind || producer.provider !== engine.id)
        throw new Error(`${profile.label} baseline binding is required.`);
      const toolchain = await profile.inspectToolchain({ projectRoot, tool });
      const inventory = await profile.readInventory(
        pathToFileURL(`${directory}/`),
      );
      const entries = toolEntries(inventory.entries);
      await deploy({
        phase: "baseline",
        baseline,
        directory,
        entries,
        binding: { ...producer, toolchainSha256: toolchain.sha256 },
      });
      await verify(baseline, entries);
    },
    /** Load the baseline's rows as the restricted account, in one phase. */
    restoreRows: async ({
      plan: restorePlan,
      records,
    }: {
      plan: MysqlRestorePlan;
      records: AsyncIterable<string>;
    }) => {
      try {
        return await withPhase("restore", () =>
          restoreMysqlBaseline({
            database,
            plan: restorePlan,
            engine: engine.id,
            records,
            query: async (sql) => {
              const result = await runKnexMysqlRestrictedClient({
                ...restricted(),
                sql,
                purpose: "sql",
              });
              if (result.status !== 0)
                throw clientFailure("query", result.stderr);
              const lines = result.stdout.split("\n");
              if (lines.at(-1) === "") lines.pop();
              return lines;
            },
            stream: async (sql) => {
              const result = await runKnexMysqlRestrictedClient({
                ...restricted(),
                sql,
                purpose: "restore",
              });
              if (result.status !== 0)
                throw clientFailure("baseline restore", result.stderr);
            },
          }),
        );
      } catch (error) {
        if (
          !(error instanceof AggregateError) &&
          readKnexFailure(error)?.primary.reason === "deadline"
        )
          throw preserveKnexFailure(
            error,
            new Error(
              `Restoring the baseline's rows as the restricted ${profile.label} account took longer than the ${KNEX_MYSQL_PHASE_MILLISECONDS / 1000} seconds one phase may last. Nothing was removed; a baseline with fewer rows restores in time.`,
            ),
          );
        throw error;
      }
    },
    /**
     * Run the confirmed candidates the ledger does not list yet, `applied` of them
     * being there already, and prove the ledger then lists them all. With none left,
     * no project code is started. Returns how many it ran.
     */
    apply: async (
      baseline: BaselineManifest,
      receipt: Plan,
      applied: number,
    ) => {
      const pending = receipt.candidates.length - applied;
      if (!Number.isSafeInteger(applied) || applied < 0 || pending < 0)
        throw new Error(
          `Applied ${engine.label} migration history does not match the confirmed candidates.`,
        );
      if (pending === 0) return 0;
      const entries = toolEntries(receipt.currentFiles);
      await deploy({
        phase: "candidate",
        baseline,
        directory: loaded.paths.migrationDirectory,
        entries,
        binding: parseNativeMigrationBinding(receipt.nativeMigrations),
      });
      const after = await verify(baseline, entries);
      if (after.appliedCandidateCount !== receipt.candidates.length)
        throw new Error(
          `Applied ${engine.label} migration history does not match the confirmed candidates.`,
        );
      return pending;
    },
  };
};

export type MysqlIsolatedRuntime = ReturnType<
  typeof createMysqlIsolatedRuntime
>;
