import { refuseMysqlBaseline } from "../baseline/mysql_baseline_contract.mjs";
import { createPostgresqlResourceManagement } from "./postgresql/postgresql_resources.mjs";
import {
  configureKnexApplication,
  restrictedKnexEnvironment,
  KNEX_RESERVED_ENVIRONMENT_KEYS,
} from "./native/knex/knex_application_configuration.mjs";
import { restorePostgresqlRows } from "./postgresql/postgresql_restore.mjs";
import {
  currentKnexSqlCredentials,
  currentKnexSqlSignal,
  currentKnexSqlRemainingMs,
} from "./native/knex/knex_restricted_role.mjs";
import {
  runKnexRestrictedSql,
  knexRestrictedSqlInvocation,
} from "./native/knex/knex_restricted_sql.mjs";
import { runKnexDockerCommand } from "./native/knex/knex_admin_sql.mjs";
import { createKnexFailureRecovery } from "./native/knex/knex_failure_recovery.mjs";
import type { KnexSqlPhase } from "./native/knex/knex_role_receipt.mjs";
import { describeMigrationCutoff } from "../runtime/migrations/migration_identity.mjs";
import { isIsolatedMigrationTool } from "../runtime/migrations/native/isolated_migration_tools.mjs";
import { withIsolatedToolLabel } from "../runtime/migrations/native/isolated_worker_label.mjs";
import {
  assertActiveBaselineUnchanged,
  assertNativeBaselineManifestUnchanged,
} from "../runtime/lifecycle/baseline_identity.mjs";
import { createPostgresqlMigrationRuntime } from "./postgresql/postgresql_migrations.mjs";
import { requirePrismaTargetBinding } from "./native/prisma_target_binding.mjs";
import { createPostgresqlContainerLifecycle } from "./postgresql/postgresql_container_resume.mjs";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { verifyActiveBaseline } from "../baseline/artifact.mjs";
import type { BaselineManifest } from "../baseline/artifact.mjs";
import { loadRehearsalConfig } from "../project/configuration.mjs";
import { ensureArtifactDirectory } from "../shared/artifact_directory.mjs";
import { formatCount } from "../shared/human_output.mjs";
import {
  assertCandidateConfirmation,
  readActiveRuntimeInput,
  readMatchingRuntimeMarker,
  runRuntimeLifecycle,
  withOwnedRuntimeRollback,
  writeCandidateMigrationReceipt,
  writeRuntimeMarker,
} from "../runtime/lifecycle/lifecycle_engine.mjs";
import type { ActiveRuntimeInput } from "../runtime/lifecycle/lifecycle_engine.mjs";
import { emitRuntimeStatusSnapshot } from "../runtime/lifecycle/status.mjs";
import { inspectPostgresqlRuntimeStatus } from "./postgresql/postgresql_status.mjs";
import { ensureConfiguredContainerRuntime } from "./supabase/supabase_environment.mjs";
import {
  runPostgresqlCommand,
  runPostgresqlAdapterSql,
  postgresqlPsqlArguments,
  postgresqlDatabaseEnvironment,
  withPostgresqlDeadline,
  type PostgresqlCommandPurpose,
  type PostgresqlDatabaseEnvironment as DatabaseEnvironment,
} from "./postgresql/postgresql_process.mjs";
import { parseRuntimeInvocation } from "./target.mjs";
import { guardRuntimeManagerAction } from "../runtime/lifecycle/runtime_manager_guards.mjs";
import { assertPostgresqlStartupResult } from "./port_start_failure.mjs";
import { recordConfiguredRuntime } from "../runtime/resources/runtime_record.mjs";
import {
  buildRuntimeFinalizationSql,
  buildRuntimePostSchemaSql,
  buildRuntimePrerequisiteSql,
  buildRuntimeVerificationSql,
  validatePostgresqlRuntimePolicy,
} from "../runtime/lifecycle/policy.mjs";
const repositoryRoot = process.cwd();
const invocation = parseRuntimeInvocation();
const loadedConfiguration = await loadRehearsalConfig({
  projectRoot: repositoryRoot,
  ...(invocation.configPath === undefined
    ? {}
    : { configPath: invocation.configPath }),
});
const { config, paths: configuredPaths } = loadedConfiguration;
await guardRuntimeManagerAction(loadedConfiguration, invocation.action);
if (!config.postgresql) {
  throw new Error("The PostgreSQL runtime requires config.postgresql.");
}
const postgresqlConfig = config.postgresql;
const artifactRoot = configuredPaths.artifactDirectory;
const runtimeWorkdir = configuredPaths.runtimeWorkdir;
const runtimeMarkerPath = join(runtimeWorkdir, "baseline.json");
const runtimeCandidateReceiptPath = join(
  runtimeWorkdir,
  "candidate-receipt.json",
);
// A migration tool's failed or interrupted run keeps the volume and writes this
// receipt. `start`, `verify` and `migrate` refuse the sandbox, and `status`
// reports it unverified, until a reset removes the runtime folder.
const nativeMigrationFailurePath = join(
  runtimeWorkdir,
  "native-migration-failure.json",
);
const environmentPath = configuredPaths.applicationEnvironment;
const manifestPath = configuredPaths.sanitizationPolicy;
const projectId = config.runtime.projectId;
const containerName = `${projectId}-postgresql`;
const volumeName = `${projectId}-postgresql-data`;
const label = `com.rehearsal-db.project=${projectId}`;
const image = postgresqlConfig.image;
const database = postgresqlConfig.database;
const databaseUser = postgresqlConfig.user;
const databasePort = config.runtime.ports.database;
if (databasePort === undefined)
  throw new Error(
    "The PostgreSQL runtime requires its configured database port.",
  );
const action = invocation.action;
const runtimeAdapter = configuredPaths.runtimeAdapter
  ? ((await import(
      pathToFileURL(configuredPaths.runtimeAdapter).href
    )) as RuntimeAdapter)
  : null;
const runtimePolicy = configuredPaths.runtimePolicy
  ? validatePostgresqlRuntimePolicy(
      JSON.parse(await readFile(configuredPaths.runtimePolicy, "utf8")),
    )
  : null;
const environmentKeyPattern = /^[A-Z][A-Z0-9_]*$/u;

interface RunCommandOptions {
  readonly capture?: boolean;
  readonly input?: string;
  readonly allowFailure?: boolean;
  readonly purpose?: PostgresqlCommandPurpose;
}

interface ProjectRuntimeResult {
  readonly environmentVariables: Readonly<Record<string, string>>;
  readonly message: string;
}

interface RuntimeAdapter {
  prepareSchema?(input: {
    baseline: BaselineManifest;
    environment: DatabaseEnvironment;
    runSql: typeof runAdapterPsql;
  }): { message: string };
  configureRuntime?(input: {
    baseline: BaselineManifest;
    environment: DatabaseEnvironment;
    runSql: typeof runAdapterPsql;
  }): ProjectRuntimeResult;
  verifyRuntime?(input: {
    baseline: BaselineManifest;
    environment: DatabaseEnvironment;
    runSql: typeof runAdapterPsql;
  }): { message: string };
}

const runCommand = (
  command: string,
  args: readonly string[],
  options: RunCommandOptions = {},
) => runPostgresqlCommand(command, args, { cwd: repositoryRoot, ...options });

const knexRecovery = createKnexFailureRecovery({
  runtimeWorkdir,
  containerName,
  volumeName,
  projectId,
  run: (args) => runKnexDockerCommand({ cwd: repositoryRoot, args }),
});

const commandSucceeds = async (
  command: string,
  args: readonly string[],
): Promise<boolean> =>
  (await runCommand(command, args, { allowFailure: true })).status === 0;
const pathExists = async (path: string): Promise<boolean> =>
  stat(path)
    .then(() => true)
    .catch((error) => {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        error.code === "ENOENT"
      )
        return false;
      throw error;
    });
const migrationFailureKept = async (): Promise<boolean> =>
  Boolean(postgresqlConfig.migrationTool) &&
  (await pathExists(nativeMigrationFailurePath));
const assertRuntimePath = () => {
  if (resolve(runtimeWorkdir) !== join(resolve(artifactRoot), "runtime")) {
    throw new Error("Refusing an unsafe Rehearsal runtime path.");
  }
};
const assertDocker = () => {
  ensureConfiguredContainerRuntime({
    cwd: repositoryRoot,
    artifactDirectory: artifactRoot,
    projectId,
    policy: config.containerRuntime,
  });
};

const { assertOwnedResource, removeResources } =
  createPostgresqlResourceManagement({
    runCommand,
    containerName,
    volumeName,
    projectId,
  });
const removeRuntime = async () => {
  assertRuntimePath();
  await removeResources();
  await rm(runtimeWorkdir, { recursive: true, force: true });
  await rm(environmentPath, { force: true });
};

const waitForDatabase = async () =>
  withPostgresqlDeadline(
    "startup",
    async (signal) => {
      const until = Date.now() + 60_000;
      let consecutiveReadyChecks = 0;
      while (Date.now() < until) {
        const ready = await runPostgresqlCommand(
          "docker",
          [
            "exec",
            containerName,
            "pg_isready",
            "--username",
            databaseUser,
            "--dbname",
            database,
          ],
          {
            cwd: repositoryRoot,
            allowFailure: true,
            signal,
            timeoutMilliseconds: Math.min(
              5_000,
              Math.max(1, until - Date.now()),
            ),
          },
        );
        consecutiveReadyChecks =
          ready.status === 0 ? consecutiveReadyChecks + 1 : 0;
        if (consecutiveReadyChecks === 3) return;
        await new Promise((resolveWait) => setTimeout(resolveWait, 250));
      }
      throw new Error(
        "The disposable PostgreSQL database did not become ready.",
      );
    },
    { timeoutMilliseconds: 60_000 },
  );

const psqlArguments = postgresqlPsqlArguments({
  containerName,
  database,
  databaseUser,
});
// Knex or TypeORM SQL runs only as the phase's separately authenticated restricted role.
const usesWorker = isIsolatedMigrationTool(postgresqlConfig.migrationTool);
const runRestrictedKnexSql = (sql: string): string =>
  runKnexRestrictedSql({
    cwd: repositoryRoot,
    credentials: currentKnexSqlCredentials(),
    assertOwnedTarget: migrationRuntime.knexOwnedTarget,
    sql,
  });
const runPsql = async (sql: string): Promise<string> =>
  usesWorker
    ? runRestrictedKnexSql(sql)
    : (
        await runCommand("docker", psqlArguments, {
          input: sql,
          capture: true,
          purpose: "sql",
        })
      ).stdout;
const runAdapterPsql = (
  sql: string,
  _options: { capture?: boolean } = {},
): string =>
  usesWorker
    ? runRestrictedKnexSql(sql)
    : runPostgresqlAdapterSql(psqlArguments, sql, repositoryRoot);

const databaseEnvironment = (password: string) =>
  postgresqlDatabaseEnvironment({
    database,
    databaseUser,
    databasePort,
    password,
  });

const knexEnvironment = (environment: DatabaseEnvironment) =>
  usesWorker
    ? restrictedKnexEnvironment(environment, currentKnexSqlCredentials())
    : environment;

const migrationRuntime = createPostgresqlMigrationRuntime({
  loaded: loadedConfiguration,
  runSql: runPsql,
  assertExpectedBaseline: (baseline) =>
    assertNativeBaselineManifestUnchanged({ artifactRoot, expected: baseline }),
  containerName,
  database,
  databaseUser,
  assertOwnedTarget: async () => {
    const ownedContainerId = await assertOwnedResource(
      "container",
      containerName,
    );
    if (!ownedContainerId || !(await assertOwnedResource("volume", volumeName)))
      throw new Error("Native PostgreSQL resources are unconfirmed.");
    try {
      const value = JSON.parse(
        (
          await runCommand(
            "docker",
            [
              "inspect",
              "--format",
              '{"id":{{json .Id}},"running":{{json .State.Running}},"image":{{json .Config.Image}},"imageId":{{json .Image}},"ports":{{json .NetworkSettings.Ports}},"mounts":{{json .Mounts}}}',
              containerName,
            ],
            { capture: true },
          )
        ).stdout,
      );
      const expectedImage = (
        await runCommand(
          "docker",
          ["image", "inspect", "--format", "{{.Id}}", image],
          { capture: true },
        )
      ).stdout.trim();
      if (value.id !== ownedContainerId)
        throw new Error("Owned PostgreSQL container identity changed.");
      return requirePrismaTargetBinding(value, {
        image,
        imageId: expectedImage,
        volume: volumeName,
        port: databasePort,
      });
    } catch {
      throw new Error(
        "Native PostgreSQL execution requires the exact running owned container, image, loopback port and data-volume binding; no fallback was attempted.",
      );
    }
  },
});
const verifyMigrationLedger = migrationRuntime.verifyLedger;
// One call signature for both runtime shapes; only Knex binds restricted roles.
const withRestrictedPhase: <T>(
  phase: KnexSqlPhase,
  work: () => Promise<T> | T,
  generationId?: string,
) => Promise<T> = migrationRuntime.withRestrictedPhase;

const restoreBaselineRows = (input: ActiveRuntimeInput): Promise<void> =>
  withRestrictedPhase("restore", () =>
    restorePostgresqlRows({
      input,
      cwd: repositoryRoot,
      artifactRoot,
      containerName,
      database,
      databaseUser,
      ...(config.resources.restoreCache
        ? { restoreCache: config.resources.restoreCache }
        : {}),
      restricted: usesWorker
        ? {
            invocation: knexRestrictedSqlInvocation({
              containerId: migrationRuntime.knexOwnedTarget(),
              credentials: currentKnexSqlCredentials(),
              stream: true,
            }),
            phaseSignal: currentKnexSqlSignal(),
            assertPhaseBudget: currentKnexSqlRemainingMs,
          }
        : null,
    }),
  );

const prepareProjectPrerequisites = async () => {
  if (runtimePolicy) {
    await runPsql(buildRuntimePrerequisiteSql(runtimePolicy));
    console.log("Applied reviewed runtime prerequisites.");
  }
};

const prepareProjectSchema = ({
  baseline,
  environment,
}: {
  baseline: BaselineManifest;
  environment: DatabaseEnvironment;
}): void => {
  if (!runtimeAdapter?.prepareSchema) return;
  const preparation = runtimeAdapter.prepareSchema({
    baseline,
    environment: knexEnvironment(environment),
    runSql: runAdapterPsql,
  });
  if (!preparation || typeof preparation.message !== "string") {
    throw new Error(
      "The project runtime adapter returned an invalid schema preparation result.",
    );
  }
  console.log(preparation.message);
};

const finalizeProjectSchema = async () => {
  if (!runtimePolicy || runtimePolicy.triggers.length === 0) return;
  await runPsql(buildRuntimePostSchemaSql(runtimePolicy));
  console.log("Applied reviewed post-schema triggers.");
};

const finalizeProjectRuntime = async () => {
  if (!runtimePolicy || runtimePolicy.localRows.length === 0) return;
  await runPsql(buildRuntimeFinalizationSql(runtimePolicy));
  console.log("Applied reviewed local-only recipes.");
};

const configureProjectRuntime = ({
  baseline,
  environment,
}: {
  baseline: BaselineManifest;
  environment: DatabaseEnvironment;
}): ProjectRuntimeResult => {
  if (!runtimeAdapter?.configureRuntime) {
    return {
      environmentVariables: {},
      message: "Project-neutral PostgreSQL runtime is configured.",
    };
  }
  const result = runtimeAdapter.configureRuntime({
    baseline,
    environment,
    runSql: runAdapterPsql,
  });
  if (
    !result ||
    typeof result.message !== "string" ||
    !result.environmentVariables ||
    typeof result.environmentVariables !== "object" ||
    Array.isArray(result.environmentVariables)
  ) {
    throw new Error("The project runtime adapter returned an invalid result.");
  }
  for (const [key, value] of Object.entries(result.environmentVariables)) {
    if (
      !environmentKeyPattern.test(key) ||
      typeof value !== "string" ||
      config.safety.blockedEnvironmentVariables.includes(key) ||
      (usesWorker && KNEX_RESERVED_ENVIRONMENT_KEYS.includes(key))
    ) {
      throw new Error(
        "The project runtime adapter returned an unsafe environment variable.",
      );
    }
  }
  return result;
};

const writeRuntimeEnvironment = async ({
  baseline,
  environment,
  projectRuntime,
}: {
  baseline: BaselineManifest;
  environment: DatabaseEnvironment;
  projectRuntime: ProjectRuntimeResult;
}): Promise<void> => {
  const variables = {
    REHEARSAL_RUNTIME_ENVIRONMENT: "rehearsal",
    REHEARSAL_BASELINE_ID: baseline.generationId,
    DATABASE_URL: environment.databaseUrl,
    PGHOST: environment.host,
    PGPORT: String(environment.port),
    PGDATABASE: environment.database,
    PGUSER: environment.user,
    PGPASSWORD: environment.password,
    ...projectRuntime.environmentVariables,
  };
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

const configureApplicationRuntime = async ({
  baseline,
  environment,
  announce = false,
}: {
  baseline: BaselineManifest;
  environment: DatabaseEnvironment;
  announce?: boolean;
}): Promise<DatabaseEnvironment> => {
  const publish = async (
    captured: DatabaseEnvironment,
    projectRuntime: ProjectRuntimeResult,
  ) => {
    await writeRuntimeEnvironment({
      baseline,
      environment: captured,
      projectRuntime,
    });
    if (announce) console.log(projectRuntime.message);
  };
  return configureKnexApplication({
    freezeEnvironment: usesWorker,
    captureEnvironment: () => knexEnvironment(environment),
    withQueryPhase: (work) => withRestrictedPhase("application_query", work),
    configure: (captured) =>
      configureProjectRuntime({ baseline, environment: captured }),
    publish,
  });
};

const readActive = (expectedBaseline?: BaselineManifest) =>
  readActiveRuntimeInput({
    artifactRoot,
    manifestPath,
    validate: async ({ baseline, manifest }) => {
      refuseMysqlBaseline(baseline, "PostgreSQL");
      if (expectedBaseline)
        assertActiveBaselineUnchanged(expectedBaseline, baseline);
      if (
        Boolean(baseline.nativeMigrations) !==
        Boolean(postgresqlConfig.migrationTool)
      )
        throw new Error(
          "Baseline and configured migration tool differ; no runtime change was made.",
        );
      if (postgresqlConfig.migrationTool)
        await migrationRuntime.validateHistory(baseline);
      if (Object.keys(baseline.storageAssets ?? {}).length > 0) {
        throw new Error(
          "The PostgreSQL target cannot restore Supabase Storage assets. Create this baseline without an assets manifest.",
        );
      }
      if (
        manifest.tables.some((table) =>
          table.columns.some((column) => column.foreignKey?.schema === "auth"),
        )
      ) {
        throw new Error(
          "The PostgreSQL target cannot synthesize Supabase Auth rows. Remove auth-schema references or use the Supabase target.",
        );
      }
    },
  });

const createContainer = async (password: string): Promise<void> => {
  if (!(await commandSucceeds("docker", ["image", "inspect", image]))) {
    throw new Error(
      `The configured local PostgreSQL image is unavailable: ${image}. Pull it explicitly, review it, then retry.`,
    );
  }
  await recordConfiguredRuntime("postgresql", loadedConfiguration);
  await runCommand(
    "docker",
    ["volume", "create", "--label", label, volumeName],
    {
      capture: true,
    },
  );
  assertPostgresqlStartupResult(
    await runCommand(
      "docker",
      [
        "run",
        "--detach",
        "--pull=never",
        "--name",
        containerName,
        "--label",
        label,
        "--publish",
        `127.0.0.1:${databasePort}:5432`,
        "--env",
        `POSTGRES_PASSWORD=${password}`,
        "--env",
        `POSTGRES_DB=${database}`,
        "--env",
        `POSTGRES_USER=${databaseUser}`,
        "--volume",
        `${volumeName}:/var/lib/postgresql/data`,
        image,
      ],
      { capture: true, allowFailure: true, purpose: "startup" },
    ),
  );
  await waitForDatabase();
};

const retainedContainerLifecycle = createPostgresqlContainerLifecycle({
  cwd: repositoryRoot,
  runtimeWorkdir,
  markerPath: runtimeMarkerPath,
  projectId,
  image,
  port: databasePort,
  user: databaseUser,
  database,
});

const resetRuntime = async (expectedBaseline?: BaselineManifest) => {
  const active = await readActive(expectedBaseline);
  if (postgresqlConfig.migrationTool)
    await migrationRuntime.prepareMutation(active.baseline);
  if (postgresqlConfig.migrationTool)
    await assertNativeBaselineManifestUnchanged({
      artifactRoot,
      expected: active.baseline,
    });
  // Reset may initialize only the explicitly approved runtime, after input validation.
  // Discard/status retain their observation-only, unavailable-engine behavior.
  assertDocker();
  await removeRuntime();
  ensureArtifactDirectory(artifactRoot);
  await mkdir(runtimeWorkdir, { recursive: true, mode: 0o700 });
  return withOwnedRuntimeRollback({
    operation: async function resetRuntimeOperation() {
      const password = randomBytes(24).toString("hex");
      await createContainer(password);
      const environment = databaseEnvironment(password);
      const prepareReplay = async () => {
        await prepareProjectPrerequisites();
        await migrationRuntime.initialize();
      };
      // Knex runs prerequisites inside its restricted worker phase instead.
      if (!usesWorker) await prepareReplay();
      await migrationRuntime.restore(
        active.baseline,
        active.paths.migrationsDirectory,
        environment.databaseUrl,
        usesWorker ? prepareReplay : undefined,
      );
      if (runtimeAdapter?.prepareSchema || runtimePolicy?.triggers.length)
        await withRestrictedPhase("worker", async () => {
          prepareProjectSchema({ baseline: active.baseline, environment });
          await finalizeProjectSchema();
        });
      await restoreBaselineRows({ ...active });
      if (runtimePolicy?.localRows.length)
        await withRestrictedPhase("worker", () => finalizeProjectRuntime());
      const applicationEnvironment = await withRestrictedPhase(
        "application",
        () =>
          configureApplicationRuntime({
            baseline: active.baseline,
            environment,
            announce: true,
          }),
        active.baseline.generationId,
      );
      await writeRuntimeMarker({
        path: runtimeMarkerPath,
        marker: {
          formatVersion: 1,
          target: "postgresql",
          generationId: active.baseline.generationId,
          dataSha256: active.baseline.files["sanitized-data.ndjson"]!.sha256,
          image,
          databasePassword: password,
        },
      });
      console.log(
        `Restored Rehearsal baseline ${active.baseline.generationId}: ${formatCount(active.baseline.rowCount, "row")} across ${formatCount(Object.keys(active.baseline.tableCounts).length, "table")}.`,
      );
      return applicationEnvironment;
    },
    rollback: usesWorker
      ? () => knexRecovery.retain(active.baseline)
      : removeRuntime,
  });
};

const startRuntime = async (expectedBaseline?: BaselineManifest) => {
  const { baseline } = await readActive(expectedBaseline);
  if (await migrationFailureKept())
    throw new Error(
      "The native migration failed or was interrupted. Its volume and failure receipt are preserved. Review the failure, then explicitly reset the disposable target from its immutable baseline; automatic retry is refused.",
    );
  if (!(await pathExists(runtimeMarkerPath))) {
    if (usesWorker) knexRecovery.assertFirstStartAbsent();
    return resetRuntime(baseline);
  }
  const mismatchMessage =
    "The local Rehearsal runtime does not match the active baseline; reset it before continuing.";
  const marker = await readMatchingRuntimeMarker({
    path: runtimeMarkerPath,
    expected: {
      target: "postgresql",
      generationId: baseline.generationId,
      dataSha256: baseline.files["sanitized-data.ndjson"]!.sha256,
      image,
    },
    mismatchMessage,
  });
  if (
    typeof marker.databasePassword !== "string" ||
    marker.databasePassword.length < 32
  )
    throw new Error(mismatchMessage);
  await recordConfiguredRuntime("postgresql", loadedConfiguration);
  await retainedContainerLifecycle.resumeIfMissing(marker);
  if (
    !(await commandSucceeds("docker", [
      "inspect",
      "--format",
      "{{.State.Running}}",
      containerName,
    ]))
  ) {
    throw new Error("The disposable PostgreSQL container cannot be inspected.");
  }
  const running = (
    await runCommand(
      "docker",
      ["inspect", "--format", "{{.State.Running}}", containerName],
      { capture: true },
    )
  ).stdout.trim();
  if (running !== "true") {
    assertPostgresqlStartupResult(
      await runCommand("docker", ["start", containerName], {
        capture: true,
        allowFailure: true,
        purpose: "startup",
      }),
    );
  }
  await waitForDatabase();
  const environment = databaseEnvironment(marker.databasePassword);
  return withRestrictedPhase(
    "application",
    () => configureApplicationRuntime({ baseline, environment }),
    baseline.generationId,
  );
};

const readCandidateReceipt = migrationRuntime.plan;

const verifyRuntime = async () => {
  const { baseline } = await readActive();
  const environment = await startRuntime(baseline);
  const receipt = await readCandidateReceipt(baseline);
  return withRestrictedPhase("verify", async () => {
    const migrationVerification = await verifyMigrationLedger({
      currentFiles: receipt.currentFiles,
      baseline,
    });
    let projectVerification;
    if (runtimePolicy)
      await runPsql(buildRuntimeVerificationSql(runtimePolicy));
    if (runtimeAdapter?.verifyRuntime) {
      projectVerification = runtimeAdapter.verifyRuntime({
        baseline,
        environment,
        runSql: runAdapterPsql,
      });
      if (
        !projectVerification ||
        typeof projectVerification.message !== "string"
      ) {
        throw new Error(
          "The project runtime adapter returned an invalid verification result.",
        );
      }
    }
    console.log(
      `Verified Rehearsal runtime ${baseline.generationId}: immutable baseline and migration history are valid with ${formatCount(migrationVerification.appliedCandidateCount, "applied candidate migration")}. Runtime rows may differ from the baseline until the next reset.`,
    );
    if (projectVerification) console.log(projectVerification.message);
    return { baseline, receipt, migrationVerification };
  });
};

const migrateRuntime = async () => {
  const { baseline } = await readActive();
  const receipt = await migrationRuntime.prepareMutation(baseline, (receipt) =>
    assertCandidateConfirmation({
      plan: receipt,
      confirmation: invocation.confirmation,
    }),
  );
  const environment = await startRuntime(baseline);
  await withRestrictedPhase("verify", async () =>
    verifyMigrationLedger({ currentFiles: receipt.currentFiles, baseline }),
  );
  return withOwnedRuntimeRollback({
    operation: async function migrateRuntimeOperation() {
      await migrationRuntime.apply(baseline, receipt, environment.databaseUrl);
      const verification = await withRestrictedPhase("verify", async () =>
        verifyMigrationLedger({
          currentFiles: receipt.currentFiles,
          baseline,
        }),
      );
      if (verification.appliedCandidateCount !== receipt.candidates.length) {
        throw new Error(
          "Applied PostgreSQL migration history does not match the confirmed candidate suffix.",
        );
      }
      if (usesWorker) await startRuntime(baseline);
      await writeCandidateMigrationReceipt({
        path: runtimeCandidateReceiptPath,
        target: "postgresql",
        baseline,
        plan: receipt,
      });
      console.log(
        receipt.candidates.length
          ? `Applied ${formatCount(receipt.candidates.length, "confirmed candidate migration")} to the disposable PostgreSQL runtime.`
          : `No candidate migrations follow baseline ${describeMigrationCutoff(baseline.migrationCutoff)}.`,
      );
      return receipt;
    },
    rollback: postgresqlConfig.migrationTool
      ? async () => {
          try {
            await migrationRuntime.retainFailure(baseline, receipt);
          } finally {
            await retainedContainerLifecycle.retireStopped();
          }
        }
      : removeRuntime,
  });
};

await withIsolatedToolLabel(postgresqlConfig.migrationTool, () =>
  runRuntimeLifecycle({
    action,
    protected: config.runtime.protected,
    operations: {
      reset: resetRuntime,
      start: async () => {
        const environment = await startRuntime();
        console.log(
          `Local Rehearsal PostgreSQL: ${environment.host}:${environment.port}/${environment.database}`,
        );
      },
      status: async () => {
        const baseline = await verifyActiveBaseline({ artifactRoot });
        const receipt = await readCandidateReceipt(baseline);
        emitRuntimeStatusSnapshot({
          structured: invocation.structuredResult,
          status: await inspectPostgresqlRuntimeStatus({
            runCommand,
            containerName,
            databaseUser,
            database,
            databasePort,
            projectId,
            runtimeMarkerPath,
            migrationFailureKept: await migrationFailureKept(),
            baselineDataSha256: baseline.files["sanitized-data.ndjson"]!.sha256,
            image,
            baselineGenerationId: baseline.generationId,
            candidateSha256: receipt.candidateSha256,
            candidates: receipt.candidates.map(
              (candidate) => candidate.filename,
            ),
          }),
        });
      },
      candidates: async () => {
        const baseline = await verifyActiveBaseline({ artifactRoot });
        const receipt = await readCandidateReceipt(baseline);
        console.log(
          `Candidate migrations (${receipt.candidateSha256}): ${receipt.candidates.map((candidate) => candidate.filename).join(", ") || "none"}`,
        );
      },
      migrate: migrateRuntime,
      verify: verifyRuntime,
      stop: retainedContainerLifecycle.retireStopped,
      discard: removeRuntime,
    },
  }),
);
