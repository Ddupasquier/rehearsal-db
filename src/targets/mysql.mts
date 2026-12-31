/**
 * Purpose: The MySQL 8.4 and MariaDB 11.8 runtime targets, one driver for both: the
 * engine's profile holds what differs. One disposable container per project, through
 * the shared lifecycle engine: reset replays the baseline's plain SQL migrations on an
 * empty database and restores its rows; migrate applies reviewed candidates one file at
 * a time. Both engines commit each DDL statement on its own, so a failed migration leaves
 * its dirty receipt and the sandbox refuses further migrations until reset recreates it.
 * A project's own Knex or TypeORM migrations are code: they run in the isolated
 * worker as a restricted account, which also reads the tool's ledger and loads the
 * rows.
 * See docs/mysql.md.
 */
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { verifyActiveBaseline } from "../baseline/artifact.mjs";
import type { BaselineManifest } from "../baseline/artifact.mjs";
import { requireMysqlBaselineFor } from "../baseline/mysql_baseline_contract.mjs";
import { loadRehearsalConfig } from "../project/configuration.mjs";
import {
  assertActiveBaselineUnchanged,
  assertNativeBaselineManifestUnchanged,
} from "../runtime/lifecycle/baseline_identity.mjs";
import { withIsolatedToolLabel } from "../runtime/migrations/native/isolated_worker_label.mjs";
import type { AnyMigrationFileEntry } from "../runtime/migrations/migration_identity.mjs";
import {
  assertCandidateConfirmation,
  readActiveRuntimeInput,
  readCandidateMigrationPlan,
  readMatchingRuntimeMarker,
  runRuntimeLifecycle,
  withOwnedRuntimeRollback,
  writeCandidateMigrationReceipt,
  writeRuntimeMarker,
} from "../runtime/lifecycle/lifecycle_engine.mjs";
import { guardRuntimeManagerAction } from "../runtime/lifecycle/runtime_manager_guards.mjs";
import { emitRuntimeStatusSnapshot } from "../runtime/lifecycle/status.mjs";
import { recordConfiguredRuntime } from "../runtime/resources/runtime_record.mjs";
import { ensureArtifactDirectory } from "../shared/artifact_directory.mjs";
import { formatCount } from "../shared/human_output.mjs";
import { ensureConfiguredContainerRuntime } from "./supabase/supabase_environment.mjs";
import { isMysqlFamilyTarget, parseRuntimeInvocation } from "./target.mjs";
import {
  createMysqlContainer,
  generateMysqlCredentials,
} from "./mysql/mysql_container.mjs";
import {
  applyMysqlPlainSql,
  parseMysqlClientError,
} from "./mysql/mysql_plain_sql.mjs";
import type { MysqlPlainSqlOutcome } from "./mysql/mysql_plain_sql.mjs";
import { createMysqlIsolatedRuntime } from "./mysql/mysql_isolated_runtime.mjs";
import { readMysqlMigrationInventory } from "./mysql/mysql_migration_inventory.mjs";
import {
  checkMysqlToolHistory,
  mysqlToolHistorySql,
} from "./mysql/mysql_tool_history.mjs";
import type { MysqlToolKind } from "./mysql/mysql_tool_history.mjs";
import { runMysqlCommand } from "./mysql/mysql_process.mjs";
import type { MysqlCommandRunner } from "./mysql/mysql_process.mjs";
import { restoreMysqlBaseline } from "./mysql/mysql_restore.mjs";
import {
  checkMysqlHistory,
  createMysqlDirtyReceipts,
  mysqlApplicationEnvironment,
  mysqlHistorySql,
  mysqlMigrationBudgetMessage,
  mysqlMigrationFailureMessage,
  mysqlBaselineHistoryFiles,
  mysqlCandidateHistoryFile,
  mysqlRestorePlanFromPolicy,
  readMysqlBaselineMigrations,
  readMysqlBaselineRecords,
  readMysqlCandidate,
} from "./mysql/mysql_runtime.mjs";
import { mysqlEngine } from "./mysql/mysql_server.mjs";
import {
  hasMysqlApplicationPassword,
  inspectMysqlRuntimeStatus,
} from "./mysql/mysql_status.mjs";
import type { MysqlRuntimeIdentity } from "./mysql/mysql_status.mjs";

const repositoryRoot = process.cwd();
const invocation = parseRuntimeInvocation();
const loaded = await loadRehearsalConfig({
  projectRoot: repositoryRoot,
  ...(invocation.configPath === undefined
    ? {}
    : { configPath: invocation.configPath }),
});
const { config, paths } = loaded;
await guardRuntimeManagerAction(loaded, invocation.action);
if (!isMysqlFamilyTarget(config.runtime.target))
  throw new Error("This driver runs only the MySQL and MariaDB targets.");
const engine = mysqlEngine(config.runtime.target);
const label = engine.label;
// config.mysql holds the MySQL-family block for both targets, normalized from
// config.mysql or config.mariadb.
if (!config.mysql || config.mysql.engine !== engine.id)
  throw new Error(`The ${label} runtime requires config.${engine.id}.`);
const mysqlConfig = config.mysql;
const artifactRoot = paths.artifactDirectory;
const runtimeWorkdir = resolve(paths.runtimeWorkdir);
const markerPath = join(runtimeWorkdir, "baseline.json");
const candidateReceiptPath = join(runtimeWorkdir, "candidate-receipt.json");
const dirtyPath = join(runtimeWorkdir, `${engine.id}-migration-dirty.json`);
const nativeFailurePath = join(runtimeWorkdir, "native-migration-failure.json");
const environmentPath = paths.applicationEnvironment;
const projectId = config.runtime.projectId;
const databasePort = config.runtime.ports.database;
if (databasePort === undefined)
  throw new Error(
    `The ${label} runtime requires its configured database port.`,
  );
const { database, user } = mysqlConfig;
const settings = {
  sqlMode: mysqlConfig.sqlMode,
  collation: mysqlConfig.collation,
  bufferPoolMiB: mysqlConfig.bufferPoolMiB,
};
const migrationDirectory = new URL(
  "./",
  pathToFileURL(`${paths.migrationDirectory}${sep}`),
);

const runCommand: MysqlCommandRunner = (command, args, options = {}) =>
  runMysqlCommand(command, args, { cwd: repositoryRoot, ...options });
const container = createMysqlContainer({
  runCommand,
  projectId,
  runtimeWorkdir,
  port: databasePort,
  engine,
  settings,
});
const receipts = createMysqlDirtyReceipts(dirtyPath, engine);
const historySql = mysqlHistorySql(engine);
/** The configured tool format; Rehearsal writes its history table beside its own. */
const tool: MysqlToolKind | null = mysqlConfig.migrationFormat?.kind ?? null;
const readInventory = (directory: URL) =>
  readMysqlMigrationInventory(directory, mysqlConfig.migrationFormat, engine);
const formatName = (kind: MysqlToolKind | "knex" | "typeorm" | null) =>
  kind === "prisma"
    ? "Prisma Migrate"
    : kind === "drizzle"
      ? "Drizzle Kit"
      : kind === "knex"
        ? "Knex"
        : kind === "typeorm"
          ? "TypeORM"
          : "plain SQL";

/** The client's error code, SQLSTATE and line; its message may hold row values. */
const clientFailure = (step: string, stderr: string): Error => {
  const error = parseMysqlClientError(stderr);
  const detail =
    error.errorCode === null
      ? ""
      : ` (error ${error.errorCode}, SQLSTATE ${error.sqlState}${error.line === null ? "" : `, line ${error.line}`})`;
  return new Error(
    `${label} refused the ${step}${detail}. Its message is withheld because it may hold row values.`,
  );
};

/** Run SQL as root and return its output lines; a client failure throws. */
const queryLines = async (sql: string): Promise<string[]> => {
  const result = await container.query(sql, database);
  if (result.status !== 0) throw clientFailure("query", result.stderr);
  const lines = result.stdout.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
};

const runMigrationSql = (sql: string) =>
  container.query(sql, database, "migration");

/**
 * The project's own Knex or TypeORM migrations, when configured. Nothing below may
 * then read or write the database as root: only the restricted account touches what
 * they made.
 */
const isolated = mysqlConfig.migrationTool
  ? createMysqlIsolatedRuntime({
      loaded,
      engine,
      tool: mysqlConfig.migrationTool,
      runCommand,
      names: container.names,
      database,
      port: databasePort,
      assertOwnedTarget: container.assertOwnedTarget,
      assertExpectedBaseline: (baseline) =>
        assertNativeBaselineManifestUnchanged({
          artifactRoot,
          expected: baseline,
        }),
      clientFailure,
    })
  : null;
/** What the configured migrations are: a tool's code, a tool's files, or plain SQL. */
const configuredKind = mysqlConfig.migrationTool?.kind ?? tool;

const pathExists = (path: string) =>
  stat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );

// A migration tool's failed or interrupted run keeps the volume and a failure
// receipt. `start`, `verify` and `migrate` refuse the sandbox, and `status`
// reports it unverified, until a reset removes the runtime folder.
const migrationFailureKept = async (): Promise<boolean> =>
  Boolean(isolated) && (await pathExists(nativeFailurePath));

const engineAvailable = async (): Promise<boolean> => {
  try {
    return (
      (
        await runMysqlCommand("docker", ["info"], {
          cwd: repositoryRoot,
          allowFailure: true,
          capture: true,
        })
      ).status === 0
    );
  } catch {
    return false;
  }
};

const assertDocker = () =>
  ensureConfiguredContainerRuntime({
    cwd: repositoryRoot,
    artifactDirectory: artifactRoot,
    projectId,
    policy: config.containerRuntime,
  });

const removeRuntime = async () => {
  if (runtimeWorkdir !== join(resolve(artifactRoot), "runtime"))
    throw new Error("Refusing an unsafe Rehearsal runtime path.");
  await container.remove();
  await rm(runtimeWorkdir, { recursive: true, force: true });
  await rm(environmentPath, { force: true });
};

const runtimeIdentity = (baseline: BaselineManifest): MysqlRuntimeIdentity => ({
  target: engine.id,
  generationId: baseline.generationId,
  dataSha256: baseline.files["sanitized-data.ndjson"]!.sha256,
  image: engine.image,
  sqlMode: settings.sqlMode,
  collation: settings.collation,
});

const readActive = (expected?: BaselineManifest) =>
  readActiveRuntimeInput({
    artifactRoot,
    manifestPath: paths.sanitizationPolicy,
    validate: ({ baseline }) => {
      if (expected) assertActiveBaselineUnchanged(expected, baseline);
      const block = requireMysqlBaselineFor(baseline, engine.id);
      if (
        block.sqlMode !== settings.sqlMode ||
        block.collation !== settings.collation
      )
        throw new Error(
          `The active ${label} baseline was made with a different sql_mode or collation than config.${engine.id} sets. Restore the setting or recreate the baseline, then retry.`,
        );
      const files = baseline.migrationFormat?.kind;
      const code = baseline.nativeMigrations?.kind;
      const made =
        code === "knex" || code === "typeorm"
          ? code
          : files === "prisma" || files === "drizzle"
            ? files
            : null;
      if (made !== configuredKind)
        throw new Error(
          `The active ${label} baseline holds ${formatName(made)} migrations, but config.${engine.id} reads ${formatName(configuredKind)} migrations. Recreate the baseline, then retry.`,
        );
    },
  });

const writeEnvironment = async (
  baseline: BaselineManifest,
  password: string,
) => {
  const variables = mysqlApplicationEnvironment({
    baselineGenerationId: baseline.generationId,
    port: databasePort,
    database,
    user,
    password,
  });
  await writeFile(
    environmentPath,
    [
      "# Generated local Rehearsal runtime values. Do not commit.",
      ...Object.entries(variables).map(([key, value]) => `${key}=${value}`),
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
};

/** A file the server refused, or one still running when its time budget ended. */
const failedMigration = (
  outcome: Exclude<MysqlPlainSqlOutcome, { status: "applied" }>,
  kind: "baseline" | "candidate",
): Error =>
  new Error(
    outcome.status === "stopped"
      ? mysqlMigrationBudgetMessage(outcome, kind, engine)
      : mysqlMigrationFailureMessage(outcome, kind, engine),
  );

const baselineHistory = mysqlBaselineHistoryFiles;

/** The tool's own rows must list exactly what Rehearsal's history holds. */
const checkToolHistory = async (
  baseline: BaselineManifest,
  candidates: readonly AnyMigrationFileEntry[],
  applied: number,
) => {
  if (tool === null) return;
  checkMysqlToolHistory({
    kind: tool,
    lines: await queryLines(mysqlToolHistorySql(tool)),
    applied: [
      ...baselineHistory(baseline),
      ...candidates.slice(0, applied).map(mysqlCandidateHistoryFile),
    ],
    engine,
  });
};

/** Replay the baseline's SQL files as root and load its rows. */
const restoreWithSql = async (
  active: Awaited<ReturnType<typeof readActive>>,
  plan: ReturnType<typeof mysqlRestorePlanFromPolicy>,
) => {
  const replay = await applyMysqlPlainSql({
    files: await readMysqlBaselineMigrations({
      migrationsDirectory: active.paths.migrationsDirectory,
      baseline: active.baseline,
    }),
    run: runMigrationSql,
    receipts,
    engine,
    tool,
  });
  if (replay.status !== "applied") throw failedMigration(replay, "baseline");
  return restoreMysqlBaseline({
    database,
    plan,
    engine: engine.id,
    records: readMysqlBaselineRecords(active.paths.dataPath),
    query: queryLines,
    stream: async (sql) => {
      const result = await container.query(sql, database, "restore");
      if (result.status !== 0)
        throw clientFailure("baseline restore", result.stderr);
    },
  });
};

/** Replay the baseline's own migrations in the worker and load its rows, never as root. */
const restoreWithWorker = async (
  runtime: NonNullable<typeof isolated>,
  active: Awaited<ReturnType<typeof readActive>>,
  plan: ReturnType<typeof mysqlRestorePlanFromPolicy>,
) => {
  await runtime.replayBaseline(
    active.baseline,
    active.paths.migrationsDirectory,
  );
  return runtime.restoreRows({
    plan,
    records: readMysqlBaselineRecords(active.paths.dataPath),
  });
};

const resetRuntime = async (expected?: BaselineManifest) => {
  const active = await readActive(expected);
  const plan = mysqlRestorePlanFromPolicy({
    policy: active.manifest,
    baseline: active.baseline,
    engine,
    tool,
    ...(isolated ? { ledgerTables: isolated.ledgerTables } : {}),
  });
  if (isolated) {
    // Before anything is removed: the reviewed source still continues the baseline,
    // and the worker's engine and image are there to run it.
    await isolated.prepareMutation(active.baseline);
    await assertNativeBaselineManifestUnchanged({
      artifactRoot,
      expected: active.baseline,
    });
  }
  assertDocker();
  await removeRuntime();
  ensureArtifactDirectory(artifactRoot);
  await mkdir(runtimeWorkdir, { recursive: true, mode: 0o700 });
  return withOwnedRuntimeRollback({
    // What project code left behind is kept for review, never removed by itself.
    rollback: isolated ? () => isolated.retain(active.baseline) : removeRuntime,
    operation: async function resetMysqlRuntime() {
      await recordConfiguredRuntime(engine.id, loaded);
      const credentials = generateMysqlCredentials({ database, user });
      await container.start(credentials);
      const restored = isolated
        ? await restoreWithWorker(isolated, active, plan)
        : await restoreWithSql(active, plan);
      await writeRuntimeMarker({
        path: markerPath,
        marker: {
          formatVersion: 1,
          ...runtimeIdentity(active.baseline),
          databasePassword: credentials.password,
        },
      });
      await writeEnvironment(active.baseline, credentials.password);
      console.log(
        `Restored Rehearsal baseline ${active.baseline.generationId}: ${formatCount(restored.rows, "row")} across ${formatCount(restored.tables, "table")}.`,
      );
    },
  });
};

const startRuntime = async (expected?: BaselineManifest) => {
  const { baseline } = await readActive(expected);
  if (await migrationFailureKept())
    throw new Error(
      "The native migration failed or was interrupted. Its volume and failure receipt are preserved. Review the failure, then explicitly reset the disposable target from its immutable baseline; automatic retry is refused.",
    );
  if (!(await pathExists(markerPath))) {
    if (isolated) isolated.assertFirstStartAbsent();
    return resetRuntime(baseline);
  }
  const mismatchMessage = `The local Rehearsal ${label} sandbox does not match the active baseline; reset it before continuing.`;
  const marker = await readMatchingRuntimeMarker({
    path: markerPath,
    expected: { ...runtimeIdentity(baseline) },
    mismatchMessage,
  });
  if (!hasMysqlApplicationPassword(marker)) throw new Error(mismatchMessage);
  assertDocker();
  await recordConfiguredRuntime(engine.id, loaded);
  const state = await container.inspectState();
  if (state === "absent")
    throw new Error(
      `The ${label} sandbox container is missing; rehearsal reset recreates it from the baseline.`,
    );
  if (state === "stopped") await container.resume(database);
  else await container.waitUntilServing(database);
  await writeEnvironment(baseline, marker.databasePassword as string);
};

const refuseDirty = async () => {
  const dirty = await receipts.read();
  if (dirty !== null)
    throw new Error(
      `The ${label} sandbox holds part of migration ${dirty}; rehearsal reset recreates it from the baseline.`,
    );
};

/** The reviewed migrations that follow the baseline, as the configured tool reads them. */
const readPlan = (baseline: BaselineManifest) =>
  isolated
    ? isolated.plan(baseline)
    : readCandidateMigrationPlan({
        readInventory,
        baseline,
        migrationDirectory,
      });

const announceVerified = (baseline: BaselineManifest, applied: number) =>
  console.log(
    `Verified Rehearsal runtime ${baseline.generationId}: immutable baseline and migration history are valid with ${formatCount(applied, "applied candidate migration")}. Runtime rows may differ from the baseline until the next reset.`,
  );

const verifyRuntime = async () => {
  const { baseline } = await readActive();
  if (isolated) {
    const receipt = await isolated.plan(baseline);
    await startRuntime(baseline);
    const verified = await isolated.verify(baseline, receipt.currentFiles);
    announceVerified(baseline, verified.appliedCandidateCount);
    return;
  }
  const plan = await readCandidateMigrationPlan({
    readInventory,
    baseline,
    migrationDirectory,
  });
  await startRuntime(baseline);
  await refuseDirty();
  const applied = checkMysqlHistory({
    lines: await queryLines(historySql),
    baselineFiles: baselineHistory(baseline),
    candidates: plan.candidates,
    engine,
  });
  await checkToolHistory(baseline, plan.candidates, applied);
  announceVerified(baseline, applied);
};

const announceApplied = (applied: number) =>
  console.log(
    applied
      ? `Applied ${formatCount(applied, "confirmed candidate migration")} to the disposable ${label} runtime.`
      : "No candidate migrations remain to apply.",
  );

/** Run the confirmed candidates in the worker; a failure keeps the sandbox for review. */
const migrateWithWorker = async (
  runtime: NonNullable<typeof isolated>,
  baseline: BaselineManifest,
) => {
  const receipt = await runtime.prepareMutation(baseline, (plan) =>
    assertCandidateConfirmation({
      plan,
      confirmation: invocation.confirmation,
    }),
  );
  await startRuntime(baseline);
  const before = await runtime.verify(baseline, receipt.currentFiles);
  return withOwnedRuntimeRollback({
    rollback: () => runtime.retain(baseline, receipt),
    operation: async function migrateMysqlIsolatedRuntime() {
      const applied = await runtime.apply(
        baseline,
        receipt,
        before.appliedCandidateCount,
      );
      await writeCandidateMigrationReceipt({
        path: candidateReceiptPath,
        target: engine.id,
        baseline,
        plan: receipt,
      });
      announceApplied(applied);
    },
  });
};

const migrateRuntime = async () => {
  const { baseline } = await readActive();
  if (isolated) return migrateWithWorker(isolated, baseline);
  const plan = await readCandidateMigrationPlan({
    readInventory,
    baseline,
    migrationDirectory,
  });
  assertCandidateConfirmation({ plan, confirmation: invocation.confirmation });
  await refuseDirty();
  await startRuntime(baseline);
  const applied = checkMysqlHistory({
    lines: await queryLines(historySql),
    baselineFiles: baselineHistory(baseline),
    candidates: plan.candidates,
    engine,
  });
  await checkToolHistory(baseline, plan.candidates, applied);
  const pending = await Promise.all(
    plan.candidates
      .slice(applied)
      .map((entry) => readMysqlCandidate(paths.migrationDirectory, entry)),
  );
  const outcome = await applyMysqlPlainSql({
    files: pending,
    run: runMigrationSql,
    receipts,
    engine,
    tool,
  });
  if (outcome.status !== "applied") throw failedMigration(outcome, "candidate");
  if (
    checkMysqlHistory({
      lines: await queryLines(historySql),
      baselineFiles: baselineHistory(baseline),
      candidates: plan.candidates,
      engine,
    }) !== plan.candidates.length
  )
    throw new Error(
      `Applied ${label} migration history does not match the confirmed candidates.`,
    );
  await checkToolHistory(baseline, plan.candidates, plan.candidates.length);
  await writeCandidateMigrationReceipt({
    path: candidateReceiptPath,
    target: engine.id,
    baseline,
    plan,
  });
  announceApplied(pending.length);
};

// Messages from the worker's shared code name the configured tool.
await withIsolatedToolLabel(mysqlConfig.migrationTool, () =>
  runRuntimeLifecycle({
    action: invocation.action,
    protected: config.runtime.protected,
    operations: {
      reset: resetRuntime,
      start: async () => {
        await startRuntime();
        console.log(
          `Local Rehearsal ${label}: 127.0.0.1:${databasePort}/${database}`,
        );
      },
      status: async () => {
        const baseline = await verifyActiveBaseline({ artifactRoot });
        const plan = await readPlan(baseline);
        emitRuntimeStatusSnapshot({
          structured: invocation.structuredResult,
          status: await inspectMysqlRuntimeStatus({
            engineAvailable,
            inspectState: container.inspectState,
            serving: () => container.isServing(database),
            identity: runtimeIdentity(baseline),
            runtimeMarkerPath: markerPath,
            migrationFailureKept: await migrationFailureKept(),
            projectId,
            databasePort,
            database,
            candidateSha256: plan.candidateSha256,
            candidates: plan.candidates.map((candidate) => candidate.filename),
          }),
        });
      },
      candidates: async () => {
        const baseline = await verifyActiveBaseline({ artifactRoot });
        const plan = await readPlan(baseline);
        console.log(
          `Candidate migrations (${plan.candidateSha256}): ${plan.candidates.map((candidate) => candidate.filename).join(", ") || "none"}`,
        );
      },
      migrate: migrateRuntime,
      verify: verifyRuntime,
      stop: async () => {
        if (!(await engineAvailable())) {
          console.log(
            `The container engine is not available; the ${label} sandbox was left as it is.`,
          );
          return;
        }
        if ((await container.inspectState()) === "running")
          await container.stop();
        console.log(
          `Stopped the local Rehearsal ${label} sandbox. Its container and data stay until discard.`,
        );
      },
      discard: removeRuntime,
    },
  }),
);
