import { inspectKnexWorkerEngine } from "../../targets/native/knex/knex_worker_engine.mjs";
import { withIsolatedWorkerLabel } from "../migrations/native/isolated_worker_label.mjs";
import {
  isNativeMigrationFile,
  describeMigrationCutoff,
} from "../migrations/migration_identity.mjs";

/**
 * Purpose: Build the immutable, audit-only Rehearsal execution plan and readiness
 * report from project configuration and verified artifacts. Do not run directly;
 * this module is reusable script infrastructure.
 */

import { spawnSync } from "node:child_process";
import { mysqlEngine } from "../../targets/mysql/mysql_server.mjs";
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { createConnection } from "node:net";
import { basename, isAbsolute, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";
import {
  inspectBaselineGenerations,
  verifyActiveBaseline,
} from "../../baseline/artifact.mjs";
import {
  applySupabaseAuthenticationProviders,
  inspectSupabaseAuthenticationProviderTransition,
} from "../../identity/provider_configuration.mjs";
import {
  inspectDetectedProject,
  loadRehearsalConfig,
} from "../../project/configuration.mjs";
import type { RehearsalConfigPathOptions } from "../../project/configuration.mjs";
import { createCandidateMigrationReceipt } from "../recovery/restore.mjs";
import { readMigrationFileInventory } from "../migrations/migration_history.mjs";
import {
  assertConfiguredCandidatesFinish,
  readConfiguredMigrationSource,
} from "../migrations/native/native_migration_source.mjs";
import {
  draftCommand,
  draftableMigrations,
  isDraftable,
} from "../../baseline/producers/draft_choices.mjs";
import { REHEARSAL_VERSION } from "../../shared/diagnostics.mjs";
import { formatCount } from "../../shared/human_output.mjs";
import {
  isMysqlFamilyTarget,
  requireContainerTarget,
} from "../../targets/target.mjs";
import {
  inspectRehearsalNodeRuntime,
  REHEARSAL_NODE_LABEL,
} from "../../shared/node_runtime.mjs";
import { readRehearsalServiceEnvironment } from "./service_environment.mjs";
import {
  assertConfiguredCommand,
  checkPostgresqlImage,
  checkSupabaseCli,
  DoctorCheckFailure,
} from "./doctor_command_checks.mjs";
import {
  checkMigrationToolchain,
  MIGRATION_TOOLCHAIN_REMEDIATION,
} from "./doctor_migration_toolchain.mjs";
import {
  readBoundRuntimeSanitizationPolicy,
  validateRuntimeSanitizationPolicy,
} from "../../baseline/sanitization_policy.mjs";
import {
  buildAuthenticationReview,
  buildBaselineScopeReview,
} from "./project_review.mjs";
import { readVerifiedBaselineShapeEvidence } from "../../source/shaping/shape_files.mjs";
import { inspectHostPlatform } from "../../shared/host_platform.mjs";
import { createCleanProcessEnvironment } from "../../shared/process_environment.mjs";
import { resolveProbeExecutable } from "./command_probe.mjs";

import { inspectContainerEngineOptions } from "../engines/engine_discovery.mjs";
import {
  assertLocalDockerContext,
  scopedDockerEnvironment,
} from "../engines/local_docker_context.mjs";
import { DOCKER_UNAVAILABLE_GUIDANCE } from "../engines/docker_availability.mjs";

type LoadedRehearsalConfig = Awaited<ReturnType<typeof loadRehearsalConfig>>;
type RuntimeReceipt = Readonly<{
  target?: string;
  baselineGenerationId?: string;
  candidateSha256?: string;
}>;

interface DoctorCheckDefinition {
  readonly id: string;
  readonly label: string;
  readonly run: () => unknown | Promise<unknown>;
  readonly remediation: string;
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const hasErrorCode = (error: unknown, code: string): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === code;

const isPortAvailable = (port: number): Promise<boolean> =>
  new Promise<boolean>((resolveAvailability) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.unref();
    socket.setTimeout(500);
    socket.once("connect", () => {
      socket.destroy();
      resolveAvailability(false);
    });
    socket.once("error", () => resolveAvailability(true));
    socket.once("timeout", () => {
      socket.destroy();
      resolveAvailability(true);
    });
  });

const readRuntimeReceipt = async (
  runtimeWorkdir: string,
): Promise<RuntimeReceipt | null> => {
  try {
    return JSON.parse(
      await readFile(join(runtimeWorkdir, "candidate-receipt.json"), "utf8"),
    ) as RuntimeReceipt;
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return null;
    return null;
  }
};

const verifyPath = async (path: string, kind: "directory" | "file") => {
  const details = await stat(path);
  if (kind === "directory" && !details.isDirectory()) {
    throw new Error(`Expected a directory at ${path}.`);
  }
  if (kind === "file" && !details.isFile()) {
    throw new Error(`Expected a file at ${path}.`);
  }
  return details;
};

/** Doctor checks that read the active baseline, which cannot run before there is one. */
const BASELINE_DEPENDENT_CHECKS = new Set([
  "baseline-permissions",
  "migration-history",
]);

/** Whether a failure is the missing `current` link of a project with no baseline yet. */
const isMissingBaseline = (
  error: unknown,
  { baselinePointer }: Pick<DoctorPaths, "baselinePointer">,
): boolean => {
  if (!hasErrorCode(error, "ENOENT")) return false;
  const { path, syscall } = error as NodeJS.ErrnoException;
  // The artifact root may be resolved through a symlink, so also accept its readlink.
  return (
    typeof path === "string" &&
    (path === baselinePointer ||
      (syscall === "readlink" && basename(path) === basename(baselinePointer)))
  );
};

/**
 * A missing input is the usual first-run state: name it relative to the project
 * instead of printing the raw ENOENT and its absolute path.
 */
const missingPathDetail = (
  error: unknown,
  paths: DoctorPaths,
): string | undefined => {
  if (!hasErrorCode(error, "ENOENT")) return undefined;
  const path = (error as NodeJS.ErrnoException).path;
  if (typeof path !== "string") return undefined;
  const fromRoot = relative(paths.projectRoot, path);
  const shown =
    fromRoot && !fromRoot.startsWith("..") && !isAbsolute(fromRoot)
      ? fromRoot
      : basename(path);
  if (isMissingBaseline(error, paths))
    return `No baseline has been created yet (${shown} does not exist).`;
  return path === paths.sanitizationPolicy
    ? `No sanitization policy has been created yet (${shown} does not exist).`
    : `${shown} does not exist.`;
};

/** Whether a failure is the given file not existing. */
const isMissingFile = (error: unknown, path: string): boolean =>
  hasErrorCode(error, "ENOENT") &&
  (error as NodeJS.ErrnoException).path === path;

/** The step that creates this project's sanitization policy. */
const createPolicyRemediation = async (loaded: LoadedRehearsalConfig) =>
  isDraftable(loaded)
    ? `Run ${draftCommand(await draftableMigrations(loaded))} to preview a ledger, synthetic records and a privacy policy, then add --write and review the policy it writes.`
    : "Run rehearsal baseline prepare --records=<records> --ledger=<ledger> to preview a fail-closed policy draft, then add --write and complete every REVIEW REQUIRED decision.";

/** The command that creates a first baseline for this project. */
const createBaselineRemediation = async (loaded: LoadedRehearsalConfig) =>
  isDraftable(loaded)
    ? `Run ${draftCommand(await draftableMigrations(loaded))} to preview a ledger, synthetic records and a privacy policy, then add --write and run the baseline create command it prints.`
    : "Prepare the baseline records and ledger as described in https://ddupasquier.github.io/rehearsal-db/baselines/, then run rehearsal baseline create --records=<records> --ledger=<ledger>.";

interface DoctorPaths {
  readonly projectRoot: string;
  readonly baselinePointer: string;
  readonly sanitizationPolicy: string;
}

/** Rethrows a missing-path failure with its plain detail; other failures pass through. */
const withMissingPathDetail = (
  definition: DoctorCheckDefinition,
  paths: DoctorPaths,
): DoctorCheckDefinition => ({
  ...definition,
  run: async () => {
    try {
      return await definition.run();
    } catch (error) {
      const detail = missingPathDetail(error, paths);
      throw detail === undefined ? error : new Error(detail, { cause: error });
    }
  },
});

const resultCheck = async ({
  id,
  label,
  run,
  remediation,
}: DoctorCheckDefinition) => {
  const startedAt = performance.now();
  try {
    const detail = await run();
    return {
      id,
      label,
      status: "pass",
      detail,
      durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
    };
  } catch (error) {
    return {
      id,
      label,
      status: "fail",
      detail: errorMessage(error),
      remediation:
        error instanceof DoctorCheckFailure ? error.remediation : remediation,
      durationMs: Math.round((performance.now() - startedAt) * 100) / 100,
    };
  }
};

const assertRuntimeConfigMatches = async ({
  config,
  paths,
}: Pick<LoadedRehearsalConfig, "config" | "paths">): Promise<string> => {
  const startupPolicy = config.containerRuntime.autoStartColima
    ? "Colima auto-start is enabled and may wake shared Docker containers"
    : "container-engine startup is explicit";
  if (config.runtime.target === "postgresql") {
    if (paths.rehearsalConfig !== null || paths.supabaseWorkdir !== null) {
      throw new Error(
        "The PostgreSQL target unexpectedly resolved Supabase paths.",
      );
    }
    if (!config.postgresql) {
      throw new Error("The PostgreSQL target is missing its configuration.");
    }
    return `isolated PostgreSQL image ${config.postgresql.image} and a loopback database port are configured; ${startupPolicy}`;
  }
  if (isMysqlFamilyTarget(config.runtime.target)) {
    const engine = mysqlEngine(config.runtime.target);
    if (paths.rehearsalConfig !== null || paths.supabaseWorkdir !== null) {
      throw new Error(
        `The ${engine.label} target unexpectedly resolved Supabase paths.`,
      );
    }
    if (!config.mysql) {
      throw new Error(
        `The ${engine.label} target is missing its configuration.`,
      );
    }
    return `isolated ${engine.label} ${engine.version} image ${engine.image} and a loopback database port are configured; ${startupPolicy}`;
  }
  if (!paths.rehearsalConfig) {
    throw new Error(
      "The Supabase target is missing its runtime configuration.",
    );
  }
  const source = await readFile(paths.rehearsalConfig, "utf8");
  const expected = [
    ["project_id", config.runtime.projectId],
    ["port", config.runtime.ports.api],
    ["port", config.runtime.ports.database],
    ["port", config.runtime.ports.studio],
  ];
  for (const [, value] of expected) {
    if (!source.includes(String(value))) {
      throw new Error(`Local Supabase config does not declare ${value}.`);
    }
  }
  if (/\blinked\s*=\s*true\b/iu.test(source)) {
    throw new Error(
      "Local Supabase config unexpectedly enables a linked target.",
    );
  }
  return `isolated Supabase project and ports match the project contract; ${startupPolicy}`;
};

const assertBaselinePermissions = async ({
  paths,
}: {
  paths: { dataPath: string };
}): Promise<string> => {
  const details = await stat(paths.dataPath);
  if ((details.mode & 0o077) !== 0) {
    throw new Error(
      "Sanitized baseline data is readable by group or other users.",
    );
  }
  return "baseline data is owner-only";
};

const baselineCreatedAt = (generationId: string): string | null => {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-/u.exec(
    generationId,
  );
  return match
    ? `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`
    : null;
};

const loadPlanInputs = async (
  options: RehearsalConfigPathOptions = {},
  inventoryReader: typeof readMigrationFileInventory = readMigrationFileInventory,
) => {
  const loaded = await loadRehearsalConfig(options);
  requireContainerTarget(loaded.config.runtime.target);
  const [baseline, policyBytes] = await Promise.all([
    verifyActiveBaseline({
      artifactRoot: loaded.paths.artifactDirectory,
    }),
    readFile(loaded.paths.sanitizationPolicy),
  ]);
  const sanitizationPolicy = readBoundRuntimeSanitizationPolicy({
    bytes: policyBytes,
    expectedSha256: baseline.sanitizationPolicySha256,
  });
  const source = await readConfiguredMigrationSource(loaded, inventoryReader);
  const currentFiles = source.entries;
  const candidateReceipt = createCandidateMigrationReceipt({
    baselineManifest: baseline,
    currentFiles,
    nativeMigrations: source.binding,
  });
  // Optional reviews read the migrations as written, as they do for other refusals.
  if (inventoryReader === readMigrationFileInventory)
    await assertConfiguredCandidatesFinish(loaded, candidateReceipt.candidates);
  const runtimeReceipt = await readRuntimeReceipt(loaded.paths.runtimeWorkdir);
  const appliedCandidateDigest =
    runtimeReceipt?.target === loaded.config.runtime.target &&
    runtimeReceipt?.baselineGenerationId === baseline.generationId &&
    runtimeReceipt?.candidateSha256 === candidateReceipt.candidateSha256
      ? candidateReceipt.candidateSha256
      : null;
  const baselineNames = new Set(Object.keys(baseline.migrations));
  const candidateNames = new Set(
    candidateReceipt.candidates.map((entry) => entry.filename),
  );
  const migrations = currentFiles.map((entry) => ({
    ...(isNativeMigrationFile(entry)
      ? { nativeIdentity: entry.nativeIdentity }
      : { version: entry.version }),
    name: entry.name,
    filename: entry.filename,
    sha256: entry.fileSha256,
    status: baselineNames.has(entry.filename)
      ? "represented_by_baseline"
      : candidateNames.has(entry.filename) && appliedCandidateDigest
        ? "applied_to_current_runtime"
        : "candidate",
  }));
  return {
    ...loaded,
    baseline,
    sanitizationPolicy,
    currentFiles,
    candidateReceipt,
    migrations,
    migrationTool: source.binding,
  };
};

const buildPlanFromInputs = async (
  inputs: Awaited<ReturnType<typeof loadPlanInputs>>,
) => {
  const { baseline, candidateReceipt, config, configPath, migrations, paths } =
    inputs;
  const authenticationCallback = config.supabase?.authentication
    ? `http://127.0.0.1:${config.runtime.ports.api}/auth/v1/callback`
    : null;
  let authenticationTemplate: string | null = null;
  if (paths.rehearsalConfig) {
    try {
      const details = await stat(paths.rehearsalConfig);
      if (details.size <= 512 * 1024)
        authenticationTemplate = await readFile(paths.rehearsalConfig, "utf8");
    } catch {
      // A missing or unreadable template is not evidence that a provider is disabled.
    }
  }
  return {
    config: {
      schemaVersion: config.schemaVersion,
      sha256: createHash("sha256").update(JSON.stringify(config)).digest("hex"),
      path: configPath,
      project: config.project.name,
    },
    environment: {
      target: config.runtime.target,
      kind: `isolated_local_${config.runtime.target}`,
      applicationUrl: config.runtime.applicationUrl,
      projectId: config.runtime.projectId,
      ports: config.runtime.ports,
      hostedAccess: config.safety.hostedAccess,
      outboundNetwork: config.safety.outboundNetwork,
      authenticationProviders: config.safety.authenticationProviders,
      authenticationCallback,
      barriers: [
        "versioned configuration accepts loopback hosts only",
        `runtime uses a dedicated local ${config.runtime.target === "supabase" ? "Supabase workdir" : isMysqlFamilyTarget(config.runtime.target) ? `${mysqlEngine(config.runtime.target).label} container and volume` : "PostgreSQL container and volume"} and project id`,
        "child processes receive an allowlisted environment",
        "configuration accepts only loopback runtime URLs and quarantines common hosted credentials",
        ...(config.safety.authenticationProviders.length
          ? [
              `external identity is limited to: ${config.safety.authenticationProviders.join(", ")}`,
            ]
          : []),
      ],
    },
    baseline: {
      rehearsalVersion: REHEARSAL_VERSION,
      formatVersion: baseline.formatVersion,
      ...(baseline.nativeMigrations?.kind === "knex" ||
      baseline.nativeMigrations?.kind === "typeorm"
        ? { historicalFileChecksums: "unavailable" as const }
        : {}),
      ...(baseline.nativeMigrations
        ? { nativeMigrations: baseline.nativeMigrations }
        : {}),
      generationId: baseline.generationId,
      createdAt: baselineCreatedAt(baseline.generationId),
      migrationCutoff: baseline.migrationCutoff,
      migrationHistorySha256: baseline.migrationHistorySha256 ?? null,
      sourceSchemaSha256:
        typeof baseline.sourceSchemaSha256 === "string" &&
        /^[a-f0-9]{64}$/u.test(baseline.sourceSchemaSha256)
          ? baseline.sourceSchemaSha256
          : null,
      sanitizationPolicySha256: baseline.sanitizationPolicySha256,
      dataSha256: baseline.files["sanitized-data.ndjson"]!.sha256,
      tableCount: Object.keys(baseline.tableCounts).length,
      rowCount: baseline.rowCount,
      migrationCount: Object.keys(baseline.migrations).length,
      verification: "checksums_verified",
    },
    baselineReview: buildBaselineScopeReview({
      baseline,
      policy: inputs.sanitizationPolicy,
      provider: requireContainerTarget(config.runtime.target),
      sourcePreparationConfigured: config.preparation !== null,
      identityPolicyConfigured: paths.identityPolicy !== null,
    }),
    authenticationReview: buildAuthenticationReview({
      provider: requireContainerTarget(config.runtime.target),
      configuredProviders: config.safety.authenticationProviders,
      declarativeProviders:
        config.supabase?.authentication?.providers.map(
          (provider) => provider.name,
        ) ?? [],
      callback: authenticationCallback,
      template: authenticationTemplate,
      identityPolicyConfigured: paths.identityPolicy !== null,
    }),
    migrations: {
      representedCount: migrations.filter(
        (entry) => entry.status === "represented_by_baseline",
      ).length,
      candidateCount: candidateReceipt.candidates.length,
      candidateSha256: candidateReceipt.candidateSha256,
      candidates: candidateReceipt.candidates.map((entry) => ({
        filename: entry.filename,
        sha256: entry.fileSha256,
      })),
    },
    lifecycle: {
      run: config.lifecycle.run,
      open: config.lifecycle.open,
      openIdleTimeoutSeconds: config.lifecycle.openIdleTimeoutSeconds,
      dataOnStop: "preserved",
    },
    application: {
      activity: config.application.activity,
      startCommand: config.application.startCommand,
      proofCommand: config.application.proofCommand,
      readiness: config.application.readiness
        ? {
            url: config.application.readiness.url,
            expectedStatus: config.application.readiness.expectedStatus,
            timeoutSeconds: config.application.readiness.timeoutSeconds,
          }
        : null,
    },
    cleanup: {
      retainBaselineGenerations: config.cleanup.retainBaselineGenerations,
    },
    execution: [
      "verify the sanitized baseline and immutable migration prefix",
      "replace the disposable local Rehearsal runtime",
      "restore and verify exact table counts plus foreign keys",
      ...(candidateReceipt.candidates.length
        ? ["apply only the exact candidate migration digest"]
        : ["confirm that no candidate migrations are pending"]),
      "verify the resulting migration ledger and database state",
      `run application proof: ${config.application.proofCommand}`,
      config.lifecycle.run === "discard-after-run"
        ? "discard the owned disposable runtime and its data after proofs; preserve the immutable baseline"
        : config.lifecycle.run === "stop-after-run"
          ? "stop the database runtime after proofs while preserving its data"
          : "keep the database runtime available until an explicit stop",
    ],
    guarantee: config.safety.authenticationProviders.length
      ? "No hosted application or database resources will be contacted; the declared identity-provider exchange creates state only in local Auth."
      : "No production resources will be contacted.",
    paths: {
      artifactDirectory: paths.artifactDirectory,
      migrationDirectory: paths.migrationDirectory,
      sanitizationPolicy: paths.sanitizationPolicy,
    },
  };
};

export const buildRehearsalPlan = async (
  options: RehearsalConfigPathOptions = {},
) => {
  const loaded = await loadRehearsalConfig(options);
  if (loaded.config.runtime.target === "sqlite") {
    const { buildSqlitePlan } =
      await import("../../targets/sqlite/sqlite_inspection.mjs");
    return buildSqlitePlan(loaded);
  }
  return buildPlanFromInputs(await loadPlanInputs(options));
};

export const inspectRehearsalBaseline = async (
  options: RehearsalConfigPathOptions = {},
) => {
  const loaded = await loadRehearsalConfig(options);
  if (loaded.config.runtime.target === "sqlite") {
    const { inspectSqliteBaseline } =
      await import("../../targets/sqlite/sqlite_inspection.mjs");
    return inspectSqliteBaseline(loaded);
  }
  const inputs = await loadPlanInputs(options);
  const plan = await buildPlanFromInputs(inputs);
  const generations = await inspectBaselineGenerations({
    artifactRoot: plan.paths.artifactDirectory,
  });
  const baseline = inputs.baseline;
  if (
    generations.find((generation) => generation.active)?.generationId !==
    baseline.generationId
  )
    throw new Error(
      "The active baseline changed during read-only review. Retry inspection.",
    );
  const shape = await readVerifiedBaselineShapeEvidence({
    baseline,
    artifactRoot: plan.paths.artifactDirectory,
  });
  return {
    ...plan.baseline,
    generations,
    shape,
    project: plan.config.project,
    provenance: {
      configVersion: plan.config.schemaVersion,
      migrationCutoff: plan.baseline.migrationCutoff,
      sanitizationPolicySha256: plan.baseline.sanitizationPolicySha256,
    },
    privacy: {
      sourceRowsExposed: false,
      sensitiveValuesIncludedInReport: false,
    },
    review: plan.baselineReview,
  };
};

export const inspectRehearsalMigrations = async (
  options: RehearsalConfigPathOptions = {},
  inventoryReader: typeof readMigrationFileInventory = readMigrationFileInventory,
) => {
  const loaded = await loadRehearsalConfig(options);
  if (loaded.config.runtime.target === "sqlite") {
    const { inspectSqliteMigrations } =
      await import("../../targets/sqlite/sqlite_inspection.mjs");
    return inspectSqliteMigrations(loaded);
  }
  const inputs = await loadPlanInputs(options, inventoryReader);
  return {
    baselineGenerationId: inputs.baseline.generationId,
    baselineCutoff: inputs.baseline.migrationCutoff,
    candidateSha256: inputs.candidateReceipt.candidateSha256,
    migrations: inputs.migrations,
    ...(inputs.migrationTool?.kind === "drizzle" ||
    inputs.migrationTool?.kind === "prisma8" ||
    inputs.migrationTool?.kind === "knex" ||
    inputs.migrationTool?.kind === "typeorm"
      ? {
          baselineHistorySha256: inputs.baseline.migrationHistorySha256,
          baselinePrefixVerification:
            inputs.migrationTool.kind === "knex" ||
            inputs.migrationTool.kind === "typeorm"
              ? ("exact-reviewed-code-prefix" as const)
              : ("exact-native-semantic-prefix" as const),
        }
      : {}),
    ...(inputs.migrationTool ? { migrationTool: inputs.migrationTool } : {}),
    definitions: {
      represented_by_baseline:
        "Exact filename and SHA-256 are part of the verified baseline prefix.",
      applied_to_current_runtime:
        "The exact current candidate digest has a verified local runtime receipt.",
      candidate:
        "The file follows the exact baseline prefix and has not been proven in the current runtime.",
      modified:
        "A baseline-prefix filename or digest differs; planning fails before this report can be trusted.",
      invalid:
        "The migration filename, ordering, uniqueness, or source shape is invalid; planning fails closed.",
    },
  };
};

export const runRehearsalDoctor = async (
  options: RehearsalConfigPathOptions = {},
) => {
  const inheritedEnvironment = { ...process.env };
  const host = await inspectHostPlatform({
    projectRoot: options.projectRoot ?? process.cwd(),
  });
  const inspectEngines = () =>
    inspectContainerEngineOptions({
      projectRoot: options.projectRoot ?? process.cwd(),
      hostInspection: host,
    });
  if (!host.supported) {
    const containerEngines = await inspectEngines();
    return {
      state: "NOT READY",
      containerEngines,
      checks: [
        {
          id: "operating-system",
          label: "Operating-system support",
          status: "fail",
          detail: host.detail,
          remediation: host.remediation,
        },
      ],
    };
  }
  let loaded: LoadedRehearsalConfig;
  try {
    loaded = await loadRehearsalConfig(options);
  } catch (error) {
    const containerEngines = await inspectEngines();
    return {
      state: "NOT READY",
      containerEngines,
      checks: [
        {
          id: "configuration",
          label: "Versioned configuration",
          status: "fail",
          detail: errorMessage(error),
          remediation:
            "Run rehearsal setup to preview first-run files for this project, then rehearsal setup --write to create them.",
        },
      ],
    };
  }
  if (loaded.config.runtime.target === "sqlite") {
    const { runSqliteDoctor } =
      await import("../../targets/sqlite/sqlite_inspection.mjs");
    return runSqliteDoctor(loaded);
  }
  const containerEngines = await inspectEngines();
  const { config, paths, projectRoot } = loaded;
  // Resolve the original selectors again rather than overriding an explicit host
  // with the discovery context. Never verify occupied ports on another engine.
  const engineUnavailable = containerEngines.unavailableReason
    ? DOCKER_UNAVAILABLE_GUIDANCE[containerEngines.unavailableReason]
    : undefined;
  const selectedDocker = () => {
    if (!containerEngines.selected)
      throw new Error(
        engineUnavailable
          ? "Needs a running Docker engine; see Docker-compatible runtime."
          : "Select a verified local engine before inspecting its runtime.",
      );
    const selected = assertLocalDockerContext({
      cwd: projectRoot,
      inheritedEnvironment,
    });
    if (
      selected.context !== containerEngines.selected.context ||
      selected.identity !== containerEngines.selected.endpointIdentity
    )
      throw new Error("The selected Docker endpoint changed; rerun doctor.");
    return {
      selected,
      environment: scopedDockerEnvironment({
        inheritedEnvironment,
        endpoint: selected.endpoint,
      }),
    };
  };
  const requirePostgresqlConfig = () => {
    if (!config.postgresql) {
      throw new Error("The PostgreSQL target is missing its configuration.");
    }
    return config.postgresql;
  };
  const requireSupabaseConfig = () => {
    if (!config.supabase) {
      throw new Error("The Supabase target is missing its configuration.");
    }
    return config.supabase;
  };
  const supabaseAuthentication = config.supabase?.authentication ?? null;
  const nodeRuntime = inspectRehearsalNodeRuntime();
  const doctorPaths: DoctorPaths = {
    projectRoot,
    baselinePointer: join(paths.artifactDirectory, "current"),
    sanitizationPolicy: paths.sanitizationPolicy,
  };
  // Set by the baseline check when the project has no baseline yet.
  let baselineMissing = false;
  const checkDefinitions: DoctorCheckDefinition[] = [
    {
      id: "node",
      label: "Node.js compatibility",
      run: async () => {
        if (!nodeRuntime.supported)
          throw new Error(`Node ${process.versions.node} is unsupported.`);
        return `Node ${process.versions.node}`;
      },
      remediation: `Use ${REHEARSAL_NODE_LABEL}. Node.js 24 LTS is recommended.`,
    },
    {
      id: "operating-system",
      label: "Operating-system support",
      run: async () => {
        return host.detail;
      },
      remediation: host.remediation,
    },
    {
      id: "package-manager",
      label: "Package-manager support",
      run: async () => {
        const { packageManager, packageManagerLockfile } =
          await inspectDetectedProject({ projectRoot });
        if (packageManager === "npm") return "npm";
        // pnpm, Yarn and Bun projects run the commands setup wrote with that tool.
        if (
          !resolveProbeExecutable(
            packageManager,
            createCleanProcessEnvironment(),
          )
        )
          throw new DoctorCheckFailure(
            `${packageManager} is detected (${packageManagerLockfile}), but the ${packageManager} command was not found on PATH.`,
            packageManager === "bun"
              ? "Install Bun (see bun.sh), then run rehearsal doctor again."
              : "Install the project's package manager, for example with `corepack enable`, then run rehearsal doctor again.",
          );
        return packageManager;
      },
      remediation:
        "Install the project's package manager, for example with `corepack enable`, then run rehearsal doctor again.",
    },
    {
      id:
        config.runtime.target === "supabase"
          ? "supabase-cli"
          : isMysqlFamilyTarget(config.runtime.target)
            ? `${config.runtime.target}-image`
            : "postgresql-image",
      label:
        config.runtime.target === "supabase"
          ? "Supabase CLI"
          : isMysqlFamilyTarget(config.runtime.target)
            ? `${mysqlEngine(config.runtime.target).label} image`
            : "PostgreSQL image",
      run: async () => {
        if (config.runtime.target === "supabase")
          return checkSupabaseCli({
            projectRoot,
            environment: createCleanProcessEnvironment(),
          });
        if (isMysqlFamilyTarget(config.runtime.target)) {
          const { selected, environment } = selectedDocker();
          return checkPostgresqlImage({
            image: mysqlEngine(config.runtime.target).image,
            endpoint: selected.endpoint,
            environment,
          });
        }
        const postgresql = requirePostgresqlConfig();
        const { selected, environment } = selectedDocker();
        return checkPostgresqlImage({
          image: postgresql.image,
          endpoint: selected.endpoint,
          environment,
        });
      },
      remediation:
        config.runtime.target === "supabase"
          ? "Install the Supabase CLI in the project and retry."
          : engineUnavailable
            ? "Fix the Docker-compatible runtime item first, then run rehearsal doctor again."
            : isMysqlFamilyTarget(config.runtime.target)
              ? `Pull and review the pinned image with docker pull ${mysqlEngine(config.runtime.target).image}, then retry.`
              : `Pull and review ${requirePostgresqlConfig().image}, then retry.`,
    },
    {
      id: "docker",
      label: "Docker-compatible runtime",
      run: async () => {
        if (!containerEngines.selected)
          throw new Error(
            engineUnavailable?.detail ??
              "Docker-compatible runtime is unavailable.",
          );
        return `Docker ${containerEngines.selected.serverVersion}; local context ${containerEngines.selected.context}`;
      },
      remediation:
        engineUnavailable?.remediation ??
        "Review the detected local engine options, select your intended Docker context, and start that engine explicitly. No automatic engine switch or data migration occurs.",
    },
    ...((config.postgresql?.migrationTool ?? config.mysql?.migrationTool)
      ?.kind === "knex"
      ? [
          {
            id: "knex-worker-isolation",
            label: "Isolated Knex worker image and local engine",
            run: async () => {
              inspectKnexWorkerEngine({ cwd: projectRoot });
              return "Reviewed Node 24.21.0 Linux worker image is local and required isolation controls are available; no image was pulled.";
            },
            remediation:
              "Review the pinned worker image and a local Linux Docker engine with enforced memory, PID, CPU and seccomp controls. There is no host execution fallback.",
          },
        ]
      : []),
    ...((config.postgresql?.migrationTool ?? config.mysql?.migrationTool)
      ?.kind === "typeorm"
      ? [
          {
            id: "typeorm-worker-isolation",
            label: "Isolated TypeORM worker image and local engine",
            run: async () => {
              withIsolatedWorkerLabel("TypeORM", () =>
                inspectKnexWorkerEngine({ cwd: projectRoot }),
              );
              return "Reviewed Node 24.21.0 Linux worker image is local and required isolation controls are available; no image was pulled.";
            },
            remediation:
              "Review the pinned worker image and a local Linux Docker engine with enforced memory, PID, CPU and seccomp controls. There is no host execution fallback.",
          },
        ]
      : []),
    ...[config.postgresql?.migrationTool ?? config.mysql?.migrationTool]
      .filter((tool) => tool !== undefined)
      .map((tool) => ({
        id: "migration-toolchain",
        label: "Migration tool install",
        run: () => checkMigrationToolchain({ projectRoot, tool }),
        remediation: MIGRATION_TOOLCHAIN_REMEDIATION,
      })),
    {
      id: "paths",
      label: "Project-owned paths",
      run: async () => {
        // A policy that does not exist yet is the sanitization policy check's to
        // report, with the step that creates it; any other path problem fails here.
        const [policyExists] = await Promise.all([
          verifyPath(paths.sanitizationPolicy, "file").then(
            () => true,
            (error: unknown) => {
              if (isMissingFile(error, paths.sanitizationPolicy)) return false;
              throw error;
            },
          ),
          verifyPath(paths.migrationDirectory, "directory"),
          ...(paths.rehearsalConfig
            ? [verifyPath(paths.rehearsalConfig, "file")]
            : []),
          ...(paths.runtimeAdapter
            ? [verifyPath(paths.runtimeAdapter, "file")]
            : []),
        ]);
        if (config.runtime.target === "supabase")
          return policyExists
            ? "migrations, local runtime config, and sanitization policy exist"
            : "migrations and local runtime config exist";
        return policyExists
          ? "migrations and sanitization policy exist"
          : "migrations exist";
      },
      remediation:
        "Correct the missing project path in the Rehearsal configuration.",
    },
    ...(supabaseAuthentication
      ? [
          {
            id: "authentication-runtime-config",
            label: "Local authentication configuration",
            run: async () => {
              const supabase = requireSupabaseConfig();
              const apiPort = config.runtime.ports.api;
              if (!paths.rehearsalConfig || apiPort === undefined) {
                throw new Error(
                  "The Supabase authentication runtime paths are incomplete.",
                );
              }
              const source = await readFile(paths.rehearsalConfig, "utf8");
              const transition =
                inspectSupabaseAuthenticationProviderTransition({
                  source,
                  authentication: supabase.authentication!,
                });
              applySupabaseAuthenticationProviders({
                source,
                authentication: supabase.authentication!,
                apiPort,
              });
              return transition.replacedProviders.length
                ? `compatible legacy ${transition.replacedProviders.join(", ")} provider configuration will be replaced only in the disposable runtime copy`
                : "declarative provider configuration can be generated without changing the tracked template";
            },
            remediation:
              "Review the named provider section and make skipNonceCheck or emailOptional match explicitly in config.supabase.authentication; otherwise keep the documented manual provider configuration.",
          },
        ]
      : []),
    {
      id: "sanitization-policy",
      label: "Reviewed sanitization policy",
      run: async () => {
        let source: string;
        try {
          source = await readFile(paths.sanitizationPolicy, "utf8");
        } catch (error) {
          if (!isMissingFile(error, paths.sanitizationPolicy)) throw error;
          throw new DoctorCheckFailure(
            missingPathDetail(error, doctorPaths)!,
            await createPolicyRemediation(loaded),
          );
        }
        const policy = validateRuntimeSanitizationPolicy(JSON.parse(source));
        return `${formatCount(policy.tables.length, "table classification")} reviewed through ${describeMigrationCutoff(policy.migrationCutoff)}`;
      },
      remediation:
        "Complete every REVIEW REQUIRED decision, remove draft only after review, and retry.",
    },
    {
      id: "runtime-isolation",
      label: "Runtime target isolation",
      run: () => assertRuntimeConfigMatches({ config, paths }),
      remediation:
        "Use a dedicated unlinked local Supabase config whose ports match rehearsal.config.",
    },
    {
      id: "service-environment",
      label: "Local service credentials",
      run: async () => {
        if (config.runtime.target !== "supabase") {
          return "no local service credentials required";
        }
        const supabase = requireSupabaseConfig();
        const environment = await readRehearsalServiceEnvironment({
          path: paths.serviceEnvironment,
          keys: supabase.serviceEnvironmentVariables,
          blockedKeys: config.safety.blockedEnvironmentVariables,
        });
        const count = Object.keys(environment).length;
        return count
          ? `${count} explicitly allowlisted local service variables loaded`
          : "no local service credentials required";
      },
      remediation:
        "Create the configured ignored service environment file, add only its allowlisted values, and chmod it to 600.",
    },
    {
      id: "runtime-ports",
      label: "Dedicated local ports",
      run: async () => {
        const availability = await Promise.all(
          Object.entries(config.runtime.ports).map(async ([name, port]) => ({
            name,
            port,
            available: await isPortAvailable(port),
          })),
        );
        const occupied = availability.filter((entry) => !entry.available);
        if (occupied.length) {
          const { selected, environment } = selectedDocker();
          if (config.runtime.target !== "supabase") {
            const status = spawnSync(
              "docker",
              [
                "--host",
                selected.endpoint,
                "ps",
                "--filter",
                `label=com.rehearsal-db.project=${config.runtime.projectId}`,
                "--format",
                "{{.Ports}}",
              ],
              {
                cwd: projectRoot,
                encoding: "utf8",
                env: environment,
                timeout: 10000,
                maxBuffer: 65536,
                stdio: ["ignore", "pipe", "pipe"],
              },
            );
            if (
              status.status !== 0 ||
              !String(status.stdout).includes(
                `127.0.0.1:${config.runtime.ports.database}->${isMysqlFamilyTarget(config.runtime.target) ? 3306 : 5432}/tcp`,
              )
            ) {
              throw new Error(
                `Configured database port is occupied by an unverified process: database=${config.runtime.ports.database}.`,
              );
            }
            return "occupied only by the configured local Rehearsal runtime";
          }
          const supabase = requireSupabaseConfig();
          const serviceEnvironment = await readRehearsalServiceEnvironment({
            path: paths.serviceEnvironment,
            keys: supabase.serviceEnvironmentVariables,
            blockedKeys: config.safety.blockedEnvironmentVariables,
          });
          const status = spawnSync(
            "supabase",
            ["status", "-o", "env", "--workdir", paths.runtimeWorkdir],
            {
              cwd: projectRoot,
              encoding: "utf8",
              env: { ...serviceEnvironment, ...environment },
              timeout: 10000,
              maxBuffer: 65536,
              stdio: ["ignore", "pipe", "pipe"],
            },
          );
          if (
            status.status !== 0 ||
            !String(status.stdout).includes(
              `API_URL="http://127.0.0.1:${config.runtime.ports.api}"`,
            )
          ) {
            throw new Error(
              `Configured ports are occupied by an unverified process: ${occupied.map(({ name, port }) => `${name}=${port}`).join(", ")}.`,
            );
          }
          return "occupied only by the configured local Rehearsal runtime";
        }
        return "all configured ports are available";
      },
      remediation:
        "Stop the conflicting process or choose a unique local Rehearsal port set.",
    },
    {
      id: "baseline",
      label: "Baseline integrity",
      run: async () => {
        try {
          const baseline = await verifyActiveBaseline({
            artifactRoot: paths.artifactDirectory,
          });
          return `${baseline.generationId}; ${formatCount(baseline.rowCount, "row")}; checksums verified`;
        } catch (error) {
          if (!isMissingBaseline(error, doctorPaths)) throw error;
          baselineMissing = true;
          throw new DoctorCheckFailure(
            missingPathDetail(error, doctorPaths)!,
            await createBaselineRemediation(loaded),
          );
        }
      },
      remediation:
        "Create or restore a verified sanitized baseline before running Rehearsal.",
    },
    {
      id: "baseline-permissions",
      label: "Baseline file permissions",
      run: async () => {
        const baseline = await verifyActiveBaseline({
          artifactRoot: paths.artifactDirectory,
        });
        return assertBaselinePermissions({
          paths: {
            dataPath: join(
              paths.artifactDirectory,
              "generations",
              baseline.generationId,
              "sanitized-data.ndjson",
            ),
          },
        });
      },
      remediation:
        "Restrict baseline files to the current user, then rebuild the artifact.",
    },
    {
      id: "migration-history",
      label: "Migration history",
      run: async () => {
        const plan = await buildRehearsalPlan(options);
        return `${plan.migrations.representedCount} represented; ${formatCount(plan.migrations.candidateCount, "candidate")}; digest ${plan.migrations.candidateSha256}`;
      },
      remediation:
        "Restore the exact migration prefix or create a new reviewed baseline.",
    },
    {
      id: "application-command",
      label: "Application commands",
      run: async () => {
        const start = await assertConfiguredCommand({
          command: config.application.startCommand,
          projectRoot,
        });
        const proof = await assertConfiguredCommand({
          command: config.application.proofCommand,
          projectRoot,
        });
        return `${start}; ${proof}`;
      },
      remediation:
        "Declare existing project commands for application launch and proof.",
    },
    {
      id: "safety-policy",
      label: "Hosted target configuration",
      run: async () => {
        if (
          config.safety.hostedAccess !== "disabled" ||
          config.safety.outboundNetwork !== "deny"
        ) {
          throw new Error("The safety policy is not fail closed.");
        }
        return config.safety.authenticationProviders.length
          ? `hosted database targets disabled; hosted credentials quarantined; local identity providers: ${config.safety.authenticationProviders.join(", ")}`
          : "hosted database targets disabled; common hosted credentials quarantined";
      },
      remediation: "Restore the version-1 fail-closed safety policy.",
    },
  ];
  const checks = [];
  for (const definition of checkDefinitions) {
    // With no baseline yet, the baseline check says so once; these need one to run.
    if (baselineMissing && BASELINE_DEPENDENT_CHECKS.has(definition.id))
      continue;
    checks.push(
      await resultCheck(withMissingPathDetail(definition, doctorPaths)),
    );
  }
  return {
    state: checks.every((check) => check.status === "pass")
      ? "READY"
      : "NOT READY",
    checks,
    containerEngines,
    ambientHostedVariables: {
      presentButQuarantined: config.safety.blockedEnvironmentVariables.filter(
        (key) => Boolean(process.env[key]?.trim()),
      ),
      note: "Blocked ambient values are not inherited by Rehearsal child processes.",
    },
  };
};
