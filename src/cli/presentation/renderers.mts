import type { RenderMode } from "../command_contract.mjs";
export { formatBytes, renderCleanup } from "./cleanup_rendering.mjs";
import {
  describeMigrationCutoff,
  isolatedCutoffLabel,
  type MigrationCutoff,
} from "../../runtime/migrations/migration_identity.mjs";
/**
 * Human-readable CLI output. These functions are intentionally pure so the
 * command and guided workflow modules can focus on orchestration.
 */

import { formatCount } from "../../shared/human_output.mjs";
import { runtimeTargetLabel } from "../../targets/target.mjs";
import type { SourceAccessPlan } from "../../source/access.mjs";
import type { IdentityClaimPlan } from "../../identity/claim.mjs";
import { terminalStyle } from "./terminal.mjs";
import { renderBaselineShape } from "./baseline_shape_rendering.mjs";
import { renderEngineOptions } from "../runtime/runtime_readiness_rendering.mjs";
import type {
  ReadinessCheck,
  ReadinessReport,
} from "../runtime/runtime_readiness_rendering.mjs";
export { renderDoctor } from "../runtime/runtime_readiness_rendering.mjs";
import type { BaselineShapeEvidence } from "../../source/shaping/shape_contract.mjs";
import type {
  DiscoveryValue,
  ProjectDiscoveryResult,
} from "../../project/discovery/project_discovery_contract.mjs";

type Verbosity = "normal" | "verbose";
type RenderFlags = Readonly<{ plain?: boolean; json?: boolean }>;

/** The digest of every target's candidates: the value run takes with dependent targets. */
const COMBINED_DIGEST_LABEL = "Combined digest for run --confirm-candidates";

interface RenderMigration {
  readonly filename: string;
  readonly sha256: string;
  readonly status?: string;
}

interface RenderEnvironment {
  readonly kind: string;
  readonly hostedAccess: string;
  readonly outboundNetwork: string;
  readonly authenticationProviders: readonly string[];
  readonly authenticationCallback: string | null;
  readonly barriers: readonly string[];
}

interface RenderBaselineSummary {
  readonly generationId: string;
  readonly tableCount: number;
  readonly rowCount: number;
  readonly verification: string;
}

interface RenderMigrationSummary {
  readonly candidates: readonly RenderMigration[];
  readonly candidateSha256: string;
  readonly candidateCount: number;
  readonly representedCount: number;
}

interface RenderSinglePlan {
  readonly environment: RenderEnvironment;
  readonly baseline: RenderBaselineSummary;
  readonly migrations: RenderMigrationSummary;
  readonly execution: readonly string[];
  readonly guarantee: string;
}

interface RenderStackTarget {
  readonly name: string;
  readonly plan: {
    readonly config: { readonly project: string };
    readonly environment: RenderEnvironment;
    readonly baseline: RenderBaselineSummary;
    readonly migrations: Pick<RenderMigrationSummary, "candidates">;
  };
}

interface RenderStackPlan {
  readonly targets: readonly RenderStackTarget[];
  readonly migrations: Pick<
    RenderMigrationSummary,
    "candidateSha256" | "candidateCount"
  >;
  readonly execution: readonly string[];
  readonly guarantee: string;
}

interface RenderTable {
  readonly name: string;
  readonly rowCount: number;
  readonly columns: readonly string[];
}

interface CandidateSummary {
  readonly baselineGenerationId: string;
  readonly candidates: readonly RenderMigration[];
  readonly candidateSha256: string;
  readonly candidateCount: number;
  readonly targets?: readonly {
    readonly name: string;
    readonly baselineGenerationId: string;
    readonly candidates: readonly RenderMigration[];
  }[];
}

interface RefreshPlan {
  readonly digest: string;
  readonly review: {
    readonly currentBaseline: string;
    readonly source: {
      readonly readerExpiresAt: string;
      readonly shape?: null | {
        readonly maximumRows: number;
        readonly requiredGoals: readonly string[];
        readonly advisoryGoals: readonly string[];
        readonly policySha256: string;
      };
    };
    readonly runtimeTargets: readonly string[];
    readonly retention: {
      readonly generations: number;
      readonly removeAfterReplacement: readonly string[];
    };
    readonly steps: readonly string[];
  };
}

interface SourceRetirementPlan {
  readonly digest: string;
  readonly review: {
    readonly targetFingerprint: string;
    readonly readerRole: string;
    readonly exportSchema: string;
    readonly accessMode: "managed" | "external";
    readonly views: readonly string[];
  };
}

export const renderPlan = (
  plan: RenderSinglePlan | RenderStackPlan,
  verbosity: Verbosity,
): string => {
  if ("targets" in plan) {
    return [
      "REHEARSAL STACK PLAN",
      "",
      ...plan.targets.flatMap((target) => [
        `${target.name} — ${target.plan.config.project}`,
        `  ✓ ${target.plan.environment.kind}`,
        ...(target.plan.environment.authenticationProviders.length
          ? [
              `  ✓ External identity providers ${target.plan.environment.authenticationProviders.join(", ")}`,
              ...(target.plan.environment.authenticationCallback
                ? [
                    `  → Register callback ${target.plan.environment.authenticationCallback}`,
                  ]
                : []),
            ]
          : []),
        `  ✓ baseline ${target.plan.baseline.generationId}`,
        `  ✓ ${formatCount(target.plan.baseline.tableCount, "table")}; ${formatCount(target.plan.baseline.rowCount, "row")}`,
        ...(target.plan.migrations.candidates.length
          ? target.plan.migrations.candidates.map(
              (migration) => `  → ${migration.filename}`,
            )
          : ["  ✓ No candidate migrations"]),
        "",
      ]),
      `${COMBINED_DIGEST_LABEL}: ${plan.migrations.candidateSha256}`,
      "",
      "Execution plan",
      ...plan.execution.map((step, index) => `  ${index + 1}. ${step}`),
      ...(verbosity === "normal"
        ? []
        : [
            "",
            ...plan.targets.flatMap((target) =>
              target.plan.environment.barriers.map(
                (barrier) => `  ✓ ${target.name}: ${barrier}`,
              ),
            ),
          ]),
      "",
      plan.guarantee,
      "",
      plan.migrations.candidateCount
        ? "Next: run rehearsal run to review and confirm this exact cross-target migration set."
        : "Next: run rehearsal run to verify the runtime stack and project proofs.",
    ].join("\n");
  }
  const candidates = plan.migrations.candidates.length
    ? plan.migrations.candidates
        .map((entry) => `  → ${entry.filename} (${entry.sha256.slice(0, 12)})`)
        .join("\n")
    : "  ✓ No candidate migrations";
  const verbose =
    verbosity === "normal"
      ? []
      : [
          "",
          "Safety barriers",
          ...plan.environment.barriers.map((barrier) => `  ✓ ${barrier}`),
          `  ✓ Candidate digest: ${plan.migrations.candidateSha256}`,
        ];
  return [
    "REHEARSAL PLAN",
    "",
    "Environment",
    `  ✓ ${plan.environment.kind}`,
    `  ✓ Hosted access ${plan.environment.hostedAccess}`,
    `  ✓ Hosted target configuration ${plan.environment.outboundNetwork}`,
    ...(plan.environment.authenticationProviders.length
      ? [
          `  ✓ External identity providers ${plan.environment.authenticationProviders.join(", ")}`,
          ...(plan.environment.authenticationCallback
            ? [
                `  → Register callback ${plan.environment.authenticationCallback}`,
              ]
            : []),
        ]
      : []),
    "",
    "Baseline",
    `  ✓ ${plan.baseline.generationId}`,
    `  ✓ ${formatCount(plan.baseline.tableCount, "table")}; ${formatCount(plan.baseline.rowCount, "row")}`,
    `  ✓ ${plan.baseline.verification}`,
    "",
    "Migrations",
    `  ✓ ${plan.migrations.representedCount} represented by baseline`,
    candidates,
    "",
    "Execution plan",
    ...plan.execution.map((step, index) => `  ${index + 1}. ${step}`),
    ...verbose,
    "",
    plan.guarantee,
    "",
    plan.migrations.candidateCount
      ? "Next: run rehearsal run to review and confirm this exact candidate set."
      : "Next: run rehearsal run to verify the baseline and application proof.",
  ].join("\n");
};

export const renderBaseline = (baseline: {
  historicalFileChecksums?: "unavailable";
  rehearsalVersion: string;
  generationId: string;
  createdAt?: string | null;
  formatVersion: number;
  tableCount: number;
  rowCount: number;
  migrationCount: number;
  migrationCutoff: MigrationCutoff | null;
  dataSha256: string;
  sanitizationPolicySha256: string;
  verification: string;
  shape?: BaselineShapeEvidence | null;
}): string =>
  [
    "REHEARSAL BASELINE",
    `Rehearsal: ${baseline.rehearsalVersion}`,
    `Generation: ${baseline.generationId}`,
    `Created: ${baseline.createdAt ?? "unknown"}`,
    `Format: ${baseline.formatVersion}`,
    ...(baseline.historicalFileChecksums === "unavailable"
      ? [
          `${isolatedCutoffLabel(baseline.migrationCutoff)} historical file checksums: unavailable. Current reviewed code is locked; originally applied bytes are not attested.`,
        ]
      : []),
    `Tables: ${baseline.tableCount}`,
    `Rows: ${baseline.rowCount}`,
    `Migrations: ${baseline.migrationCount} through ${baseline.migrationCutoff === null ? "an empty declared prefix" : describeMigrationCutoff(baseline.migrationCutoff)}`,
    `Data SHA-256: ${baseline.dataSha256}`,
    `Sanitization policy SHA-256: ${baseline.sanitizationPolicySha256}`,
    `Verification: ${baseline.verification}`,
    ...renderBaselineShape(baseline.shape),
    "Source rows and sensitive values are never printed by inspect.",
  ].join("\n");

export const renderMigrations = (
  inspection: {
    baselineGenerationId: string;
    baselineCutoff: MigrationCutoff | null;
    candidateSha256: string;
    /**
     * Present when the project has dependent targets; null when a target could
     * not be inspected.
     */
    combinedCandidateSha256?: string | null;
    migrations: readonly (RenderMigration & { status: string })[];
  },
  verbosity: Verbosity,
): string => {
  const entries = inspection.migrations.map((migration) => {
    const digest = verbosity === "normal" ? "" : ` (${migration.sha256})`;
    return `${migration.status.padEnd(28)} ${migration.filename}${digest}`;
  });
  return [
    "REHEARSAL MIGRATIONS",
    `Baseline: ${inspection.baselineGenerationId} through ${inspection.baselineCutoff === null ? "an empty declared prefix" : describeMigrationCutoff(inspection.baselineCutoff)}`,
    ...(inspection.combinedCandidateSha256 === undefined
      ? [`Candidate digest: ${inspection.candidateSha256}`]
      : [
          `Primary target candidate digest: ${inspection.candidateSha256}`,
          `${COMBINED_DIGEST_LABEL}: ${inspection.combinedCandidateSha256 ?? "unavailable until every target can be inspected; run rehearsal candidates to see why"}`,
        ]),
    "",
    ...entries,
  ].join("\n");
};

/**
 * Pending candidates, then any a run already applied to the current sandbox. Those are
 * not waiting, but the digest covers them because run restores the baseline first.
 */
export const renderCandidates = (
  summary: CandidateSummary,
  verbosity: Verbosity,
  applied: readonly { target: string; filename: string }[] = [],
): string => {
  const multipleTargets = (summary.targets?.length ?? 0) > 1;
  const entries = (
    candidates: readonly { filename: string; sha256: string }[],
    target: string | null,
  ) => {
    const done = applied.filter(
      (entry) => target === null || entry.target === target,
    );
    return candidates.length || done.length
      ? [
          ...candidates.map((migration) =>
            verbosity === "normal"
              ? `  → ${migration.filename}`
              : `  → ${migration.filename} (${migration.sha256})`,
          ),
          ...done.map(
            ({ filename }) =>
              `  ✓ ${filename} — already applied to the current sandbox`,
          ),
        ]
      : ["  ✓ No candidate migrations"];
  };
  return [
    "REHEARSAL CANDIDATES",
    ...(multipleTargets
      ? (summary.targets ?? []).flatMap((target) => [
          "",
          `${target.name} — baseline ${target.baselineGenerationId}`,
          ...entries(target.candidates, target.name),
        ])
      : [
          `Baseline: ${summary.baselineGenerationId}`,
          ...entries(summary.candidates, null),
        ]),
    "",
    `${multipleTargets ? COMBINED_DIGEST_LABEL : "Candidate digest"}: ${summary.candidateSha256}`,
    `${multipleTargets ? "Pending across all targets" : "Pending"}: ${summary.candidateCount}`,
    ...(applied.length
      ? [`Already applied to the current sandbox: ${applied.length}`]
      : []),
    "",
    summary.candidateCount
      ? "Next: run rehearsal run for a guided confirmation, or pass the full digest in automation."
      : applied.length
        ? `Next: run rehearsal verify to check the current sandbox, or rehearsal run to restore the baseline and rehearse ${applied.length === 1 ? "it" : "them"} again.`
        : "Next: run rehearsal run to verify the baseline and application proof.",
  ].join("\n");
};

export const renderInit = (result: {
  mode: RenderMode;
  destination: string;
  detected: {
    packageManager: string;
    hasSupabaseConfig: boolean;
    hasMigrations: boolean;
    /** Any supported migration layout, including Prisma and Drizzle folders. */
    migrationHistory?: boolean;
    sqliteDatabases?: readonly string[];
    sqliteTools?: readonly string[];
  };
  availableOptions?: readonly { path: string; summary: string }[];
  source?: string | null;
  nextAction: string;
}): string =>
  [
    `REHEARSAL INIT — ${result.mode.toUpperCase()}`,
    `Destination: ${result.destination}`,
    `Detected package manager: ${result.detected.packageManager}`,
    `Detected Supabase config: ${result.detected.hasSupabaseConfig ? "yes" : "no"}`,
    ...(result.detected.sqliteDatabases?.length ||
    result.detected.sqliteTools?.length
      ? [
          `Detected SQLite: ${[...(result.detected.sqliteDatabases ?? []), ...(result.detected.sqliteTools ?? []).map((tool) => `${tool === "prisma" ? "Prisma" : "Drizzle"} configuration`)].join(", ")}`,
        ]
      : []),
    `Detected migrations: ${(result.detected.migrationHistory ?? result.detected.hasMigrations) ? "yes" : "no"}`,
    ...(result.availableOptions?.length
      ? [
          "",
          "AVAILABLE BUT NOT ENABLED",
          ...result.availableOptions.map(
            (option) => `  → ${option.path}: ${option.summary}`,
          ),
        ]
      : []),
    ...(result.source ? ["", result.source] : []),
    result.nextAction,
  ].join("\n");

// Doctor reports a missing input as "<path> does not exist."; older or path-less
// failures still carry the raw ENOENT text.
const MISSING_INPUT_DETAIL = /ENOENT|no such file|does not exist\)?\.$/iu;

const summarizeSetupReadinessChecks = (
  readiness: ReadinessReport,
): string[] => {
  const failures = readiness.checks.filter((check) => check.status === "fail");
  const policyMissing = failures.some(
    (check) =>
      check.id === "sanitization-policy" &&
      MISSING_INPUT_DETAIL.test(check.detail),
  );
  const baselineMissing = failures.some(
    (check) =>
      check.id === "baseline" && MISSING_INPUT_DETAIL.test(check.detail),
  );
  const hidden = new Set([
    ...(policyMissing ? ["sanitization-policy"] : []),
    ...(baselineMissing
      ? ["baseline", "baseline-permissions", "migration-history"]
      : []),
  ]);
  if (
    policyMissing &&
    failures.some(
      (check) =>
        check.id === "paths" && /sanitization-policy/iu.test(check.detail),
    )
  ) {
    hidden.add("paths");
  }
  const passed = readiness.checks.filter(
    (check) => check.status === "pass",
  ).length;
  return [
    ...(passed ? [`  ✓ ${passed} environment and safety checks passed`] : []),
    ...failures
      .filter((check) => !hidden.has(check.id))
      .map((check) => `  ○ ${check.label}: ${check.detail}`),
    ...(policyMissing
      ? ["  ○ Baseline policy: not created yet (next guided step)"]
      : []),
    ...(baselineMissing
      ? ["  ○ Verified baseline: not created yet (after policy review)"]
      : []),
  ];
};

/** The detection facts the setup summary reads. */
interface SetupDetection {
  readonly sqliteDatabases?: readonly string[];
  readonly sqliteTools?: readonly string[];
  readonly migrationTools?: readonly {
    readonly name: string;
    readonly problem: string | null;
  }[];
  readonly migrationFormats?: readonly {
    readonly kind?: string;
    readonly name: string;
    readonly problem: string | null;
    readonly sqliteProblem?: string | null;
    readonly sqliteDriver?: string;
  }[];
  /** Prisma or Drizzle files for MySQL and MariaDB. */
  readonly mysqlMigrationFormat?: { readonly kind: "prisma" | "drizzle" };
  /** Knex or TypeORM through mysql2. */
  readonly mysqlMigrationTools?: readonly {
    readonly name: string;
    readonly problem: string | null;
  }[];
}

/** What setup did with a detected tool or format, from the same choice the MySQL config makes. */
const mysqlSetupMigrationToolLines = (detected?: SetupDetection): string[] => {
  const format = detected?.mysqlMigrationFormat;
  const tools = detected?.mysqlMigrationTools ?? [];
  const found = [
    ...(format
      ? [{ name: format.kind === "prisma" ? "Prisma" : "Drizzle" }]
      : []),
    ...tools,
  ];
  if (found.length === 0) return [];
  if (found.length > 1)
    return [
      `Migration tools: ${found.map(({ name }) => name).join(", ")} found; keep one in the configuration`,
    ];
  if (format) return [`Migration format: ${found[0]!.name}; settings added`];
  const [tool] = tools;
  return tool!.problem === null
    ? [
        `Migration tool: ${tool!.name}, supported versions installed; settings added`,
      ]
    : [
        `Migration tool: ${tool!.name}; settings left commented out until this is fixed:`,
        `  ${tool!.problem}`,
      ];
};

/** What setup did with a detected migration tool or format, only when it drafts a new config. */
const setupMigrationToolLines = (result: {
  target: "postgresql" | "supabase" | "sqlite" | "mysql" | "mariadb";
  configurationAction: "create" | "update" | "unchanged";
  detected?: SetupDetection;
}): string[] => {
  if (result.configurationAction !== "create") return [];
  // MySQL and MariaDB have their own detection; PostgreSQL's tools don't run there.
  if (result.target === "mysql" || result.target === "mariadb")
    return mysqlSetupMigrationToolLines(result.detected);
  const tools = result.detected?.migrationTools ?? [];
  const formats = result.detected?.migrationFormats ?? [];
  const found = [...tools, ...formats];
  if (found.length === 0) return [];
  const postgresqlOnly = [
    `Migration tool: ${found.map(({ name }) => name).join(", ")} found; it runs only with the PostgreSQL database choice`,
  ];
  // D1, and Drizzle or Prisma set up for SQLite, run on SQLite only.
  if (
    result.target !== "sqlite" &&
    found.length === 1 &&
    (formats[0]?.kind === "d1" ||
      formats[0]?.kind === "drizzle" ||
      formats[0]?.kind === "prisma")
  )
    return [
      formats[0].kind === "d1"
        ? "Migration format: Cloudflare D1 found; it runs only with the SQLite database choice"
        : `Migration format: ${formats[0].name} for SQLite found; it runs only with the SQLite database choice`,
    ];
  if (result.target === "supabase") return postgresqlOnly;
  if (found.length > 1)
    return [
      `Migration tools: ${found.map(({ name }) => name).join(", ")} found; keep one in the configuration`,
    ];
  const [format] = formats;
  // SQLite reads dbmate, Flyway, D1, Drizzle and Prisma files; every other tool needs PostgreSQL.
  if (
    result.target === "sqlite" &&
    format?.kind !== "dbmate" &&
    format?.kind !== "flyway" &&
    format?.kind !== "d1" &&
    format?.kind !== "drizzle" &&
    format?.kind !== "prisma"
  )
    return postgresqlOnly;
  if (format) {
    const problem =
      result.target === "sqlite"
        ? (format.sqliteProblem ?? null)
        : format.problem;
    // The driver setup chose for a SQLite Drizzle project, when it is not the default.
    const name =
      result.target === "sqlite" && format.sqliteDriver
        ? `${format.name} with the ${format.sqliteDriver} driver`
        : format.name;
    return problem === null
      ? [`Migration format: ${name}; settings added`]
      : [
          `Migration format: ${name}; settings added, but a rehearsal refuses these files as they are:`,
          `  ${problem}`,
        ];
  }
  const [tool] = tools;
  return tool!.problem === null
    ? [
        `Migration tool: ${tool!.name}, supported versions installed; settings added`,
      ]
    : [
        `Migration tool: ${tool!.name}; settings left commented out until this is fixed:`,
        `  ${tool!.problem}`,
      ];
};

export const renderSetup = (result: {
  containerEngines?: import("../../runtime/engines/engine_discovery.mjs").ContainerEngineDiscovery;
  mode: RenderMode;
  project: string;
  configurationPath: string;
  configurationAction: "create" | "update" | "unchanged";
  rootConfigGenerationSkipped?: boolean;
  target: "postgresql" | "supabase" | "sqlite" | "mysql" | "mariadb";
  projectId: string;
  applicationUrl: string;
  ports: Readonly<Record<string, number>>;
  detected?: SetupDetection;
  files: readonly {
    action: "create" | "update" | "unchanged";
    path: string;
  }[];
  safety: readonly string[];
  readiness?: ReadinessReport;
  nextAction: string;
}): string => {
  const actionMarker: Record<"create" | "update" | "unchanged", string> = {
    create: "+",
    update: "~",
    unchanged: "=",
  };
  return [
    `REHEARSAL SETUP — ${result.mode.toUpperCase()}`,
    `Project: ${result.project}`,
    `Configuration: ${result.configurationPath} (${
      result.configurationAction === "create"
        ? result.mode === "written"
          ? "created"
          : "will create"
        : "existing"
    })`,
    ...(result.rootConfigGenerationSkipped
      ? [
          "Root config: not created because the existing supported configuration remains active.",
        ]
      : []),
    `Database: ${runtimeTargetLabel(result.target)}`,
    ...(result.target === "sqlite" && result.detected
      ? [
          `Detected SQLite: ${
            [
              ...(result.detected.sqliteDatabases ?? []),
              ...(result.detected.sqliteTools ?? []).map(
                (tool) =>
                  `${tool === "prisma" ? "Prisma" : "Drizzle"} configuration`,
              ),
            ].join(", ") || "none; set the source file in the configuration"
          }`,
        ]
      : []),
    ...setupMigrationToolLines(result),
    `Runtime ID: ${result.projectId}`,
    `Application: ${result.applicationUrl}`,
    ...(result.target === "sqlite"
      ? ["Runtime: inside Node.js; no ports, container engine, or VM"]
      : [
          ...renderEngineOptions(result.containerEngines),
          result.target === "postgresql" ||
          result.target === "mysql" ||
          result.target === "mariadb"
            ? `Port: database ${result.ports.database}`
            : `Ports: API ${result.ports.api}, database ${result.ports.database}, Studio ${result.ports.studio}`,
        ]),
    "",
    "Files",
    ...result.files.map(
      (file) => `  ${actionMarker[file.action]} ${file.action} ${file.path}`,
    ),
    "",
    "Safety boundaries",
    ...result.safety.map((barrier) => `  ✓ ${barrier}`),
    ...(result.readiness
      ? [
          "",
          `Readiness — ${result.readiness.state}`,
          ...summarizeSetupReadinessChecks(result.readiness),
        ]
      : []),
    "",
    result.nextAction,
  ].join("\n");
};

export const renderBaselinePreparation = (
  result: {
    mode: RenderMode;
    destination: string;
    rowCount: number;
    recordsPath: string;
    migrationCount: number;
    migrationCutoff: MigrationCutoff;
    tables: readonly RenderTable[];
    nextAction: string;
  },
  flags: RenderFlags = {},
): string =>
  [
    `BASELINE POLICY — ${result.mode.toUpperCase()}`,
    `Destination: ${result.destination}`,
    `Records: ${formatCount(result.rowCount, "row")} from ${result.recordsPath}`,
    `Migrations: ${formatCount(result.migrationCount, "migration")} through ${describeMigrationCutoff(result.migrationCutoff)}`,
    "",
    "Detected shape (values are never printed)",
    ...result.tables.map(
      (table) =>
        `  ${terminalStyle(flags, "36", "→")} ${table.name}: ${formatCount(table.rowCount, "row")}; ${table.columns.join(", ")}`,
    ),
    "",
    "Every column is marked REVIEW REQUIRED for action, generated status, identity, and foreign key metadata.",
    "The draft cannot be activated until those decisions are completed.",
    "",
    result.nextAction,
  ].join("\n");

export const renderBaselineInputInspection = (
  result: {
    rowCount: number;
    recordsPath: string;
    migrationCount: number;
    migrationCutoff: MigrationCutoff;
    ledgerPath: string;
    assetsPath?: string;
    assetCount: number;
    tables: readonly RenderTable[];
  },
  flags: RenderFlags = {},
): string =>
  [
    "BASELINE INPUTS — READY",
    `Records: ${formatCount(result.rowCount, "row")} across ${formatCount(result.tables.length, "table")} from ${result.recordsPath}`,
    `Migrations: ${formatCount(result.migrationCount, "migration")} through ${describeMigrationCutoff(result.migrationCutoff)} from ${result.ledgerPath}`,
    result.assetsPath
      ? `Storage: ${formatCount(result.assetCount, "asset")} from ${result.assetsPath}`
      : "Storage: no asset manifest selected",
    "",
    "Detected tables (values are never printed)",
    ...result.tables.map(
      (table) =>
        `  ${terminalStyle(flags, "36", "→")} ${table.name}: ${formatCount(table.rowCount, "row")}`,
    ),
    "",
    "All inputs are project-local regular files and passed structural validation.",
  ].join("\n");

export const renderSupportReport = (report: {
  rehearsalVersion: string;
  system: {
    platform: string;
    architecture: string;
    release: string;
    node: string;
  };
  tools: Record<
    "npm" | "supabase" | "dockerClient" | "dockerServer",
    { status: string; version?: string }
  >;
  readiness: {
    state: string;
    checks: readonly Omit<ReadinessCheck, "detail">[];
    quarantinedHostedVariableCount: number;
  };
  supportUrl: string;
}): string => {
  const toolLine = (
    label: string,
    tool: { status: string; version?: string },
  ): string =>
    `${label}: ${tool.status === "available" ? tool.version : tool.status.replaceAll("_", " ")}`;
  return [
    "REHEARSAL SUPPORT REPORT",
    "",
    `Rehearsal: ${report.rehearsalVersion}`,
    `System: ${report.system.platform} ${report.system.architecture} (${report.system.release})`,
    `Node.js: ${report.system.node}`,
    toolLine("npm", report.tools.npm),
    toolLine("Supabase CLI", report.tools.supabase),
    toolLine("Docker client", report.tools.dockerClient),
    toolLine("Docker server", report.tools.dockerServer),
    "",
    `Readiness: ${report.readiness.state}`,
    ...report.readiness.checks.map((check) =>
      check.status === "pass"
        ? `  ✓ ${check.label}`
        : `  ✗ ${check.label}${check.remediation ? ` — ${check.remediation}` : ""}`,
    ),
    ...(report.readiness.quarantinedHostedVariableCount
      ? [
          `  ! ${formatCount(report.readiness.quarantinedHostedVariableCount, "ambient hosted variable")} detected and quarantined`,
        ]
      : []),
    "",
    "Privacy: no row values, credentials, project paths, migration SQL, or baseline identifiers are included.",
    "Review this report before sharing it.",
    `Report a reproducible issue: ${report.supportUrl}`,
  ].join("\n");
};

export const renderSourceAccessPlan = (plan: SourceAccessPlan): string =>
  [
    "SOURCE ACCESS — PREVIEW",
    "",
    `Target fingerprint: ${plan.review.targetFingerprint}`,
    plan.review.reader.mode === "managed"
      ? `Managed temporary reader: ${plan.review.reader.role} (${plan.review.reader.validForMinutes} minutes)`
      : `Externally managed reader: ${plan.review.reader.role} (maximum ${plan.review.reader.maximumValidForMinutes} minutes remaining)`,
    `Source changes by Rehearsal: ${plan.review.reader.sourceChanges ? "export views and temporary roles" : "none"}`,
    `Export schema: ${plan.review.exportSchema}`,
    ...plan.review.relations.map(
      (relation) =>
        `  → ${relation.source.schema}.${relation.source.table} → ${relation.view}: ${relation.columns.join(", ")} (${relation.rowScope.kind})`,
    ),
    ...(plan.review.assets.length
      ? plan.review.assets.map(
          (asset) =>
            `  → Storage ${asset.bucket}/${
              "prefix" in asset
                ? asset.prefix
                : `[private prefix from ${asset.prefixEnvironmentVariable}]`
            } (${asset.rights})`,
        )
      : ["  ○ No source assets declared"]),
    "",
    "Deny checks",
    ...plan.review.denyChecks.map((check) => `  ✓ ${check}`),
    "",
    "No source changes have been made.",
    `Exact confirmation: --confirm-source-access=${plan.digest}`,
  ].join("\n");

export const renderRefreshWorkflow = ({
  mode,
  plan,
  refreshed,
  runtime,
  cleanup,
}: {
  mode: RenderMode;
  plan: RefreshPlan;
  refreshed?: { generationId: string; shape?: BaselineShapeEvidence | null };
  runtime?: { targets?: readonly unknown[] };
  cleanup?:
    | { state: "complete"; removed: readonly string[] }
    | { state: string; remaining: number };
}): string => {
  const cleanupLine = cleanup
    ? "removed" in cleanup
      ? `Cleanup complete: ${formatCount(cleanup.removed.length, "old generation")} removed.`
      : `Cleanup incomplete: ${formatCount(cleanup.remaining, "old generation")} still eligible. Run rehearsal cleanup.`
    : "Cleanup status unavailable.";
  return [
    `DATABASE COPY REFRESH — ${mode.toUpperCase()}`,
    "",
    `Current baseline: ${plan.review.currentBaseline}`,
    `Source access expires: ${plan.review.source.readerExpiresAt}`,
    ...(plan.review.source.shape
      ? [
          `Reviewed sample: up to ${plan.review.source.shape.maximumRows} rows`,
          `Required shape goals: ${plan.review.source.shape.requiredGoals.join(", ") || "none"}`,
          `Advisory shape goals: ${plan.review.source.shape.advisoryGoals.join(", ") || "none"}`,
          `Shape policy SHA-256: ${plan.review.source.shape.policySha256}`,
          "Sampling still applies every reviewed privacy rule. Required losses refuse activation.",
        ]
      : []),
    `Runtime targets reset: ${plan.review.runtimeTargets.join(", ")}`,
    `Baseline retention: ${formatCount(plan.review.retention.generations, "generation")}`,
    ...(plan.review.retention.removeAfterReplacement.length
      ? [
          "Old generations removed after success:",
          ...plan.review.retention.removeAfterReplacement.map(
            (generation) => `  → ${generation}`,
          ),
        ]
      : ["Old generations removed after success: none"]),
    "",
    ...plan.review.steps.map((step, index) => `  ${index + 1}. ${step}`),
    "",
    ...(mode === "preview"
      ? [
          "Nothing has changed. The current baseline and runtime remain intact.",
          `Exact confirmation: --confirm-refresh=${plan.digest}`,
        ]
      : [
          `Activated baseline: ${refreshed?.generationId ?? "unknown"}`,
          ...(refreshed?.shape
            ? [
                `Reviewed shape: ${refreshed.shape.distributions.filter((goal) => goal.status === "passed").length}/${refreshed.shape.distributions.length} goal(s) proved; ${refreshed.shape.relationships.length} relationship(s) verified.`,
                ...refreshed.shape.warnings,
                "Detailed evidence: rehearsal inspect baseline",
              ]
            : []),
          `Runtime reset: ${runtime?.targets?.length ?? 1} target(s)`,
          cleanupLine,
          "",
          "Next: retire source access when no other refresh is needed, then run a rehearsal.",
        ]),
  ].join("\n");
};

export const renderSourceRetirement = ({
  mode,
  plan,
}: {
  mode: RenderMode;
  plan: SourceRetirementPlan;
}): string =>
  [
    `SOURCE ACCESS RETIREMENT — ${mode.toUpperCase()}`,
    `Target fingerprint: ${plan.review.targetFingerprint}`,
    `Reader: ${plan.review.readerRole}`,
    `Export schema: ${plan.review.exportSchema}`,
    ...(plan.review.accessMode === "managed"
      ? plan.review.views.map((view) => `  → remove view ${view}`)
      : [
          "  → remove only Rehearsal's local credential and receipt",
          "  ✓ preserve the provider-owned reader and export views",
        ]),
    "",
    ...(mode === "preview"
      ? [
          "Nothing has been removed.",
          `Exact confirmation: --confirm-source-retirement=${plan.digest}`,
        ]
      : [
          plan.review.accessMode === "managed"
            ? "The exact reader, export views, and local credential files were retired."
            : "Rehearsal's local credential and receipt were removed. Provider-owned database resources were preserved.",
        ]),
  ].join("\n");

export const renderIdentityPlan = ({
  mode,
  plan,
}: {
  mode: RenderMode;
  plan: IdentityClaimPlan;
}): string =>
  [
    `LOCAL IDENTITY — ${mode.toUpperCase()}`,
    `Identity: ${plan.review.name}`,
    `Matcher: ${plan.review.matcher.type}`,
    plan.review.matcher.type === "verified-email"
      ? `Providers: ${plan.review.matcher.providers.join(", ")}`
      : `Provider: ${plan.review.matcher.provider}`,
    plan.review.matcher.type === "verified-email"
      ? `Approved email receipt: ${plan.review.matcher.approvedEmailSha256}`
      : `Approved subject receipt: ${plan.review.matcher.approvedSubjectSha256}`,
    `Relational references: ${plan.review.references.length}`,
    `Nested JSON references: ${plan.review.jsonReferences.length}`,
    `Signup defaults: ${plan.review.signupDefaults.length}`,
    `Storage path references: ${plan.review.pathReferences.length}`,
    `Asset scopes: ${plan.review.assets.length}`,
    `Token hook assertion: ${plan.review.tokenHook ? "configured" : "not configured"}`,
    "",
    ...(mode === "preview"
      ? [
          "No local account was changed.",
          `Exact confirmation: --confirm-identity=${plan.digest}`,
        ]
      : ["The verified local identity now owns the declared copied graph."]),
  ].join("\n");

const discoveryValue = (value: DiscoveryValue): string =>
  Array.isArray(value)
    ? value.join(", ") || "none"
    : String(value as string | number | boolean);

/** Name every finding instead of counting them; `--json` keeps the evidence. */
export const renderDiscovery = (result: ProjectDiscoveryResult): string => {
  const section = (title: string, lines: readonly string[]) =>
    lines.length ? ["", title, ...lines.map((line) => `  ${line}`)] : [];
  const configuration = result.configuration;
  return [
    "PROJECT PROFILE — READ ONLY",
    ...section(
      "Detected",
      result.detected.map(
        (item) => `${item.label}: ${discoveryValue(item.value)}`,
      ),
    ),
    ...section(
      "Suggested (review before using)",
      result.suggested.map(
        (item) =>
          `${item.label}: ${discoveryValue(item.value)} (${item.confidence} confidence). ${item.review}`,
      ),
    ),
    ...section(
      "Your decision",
      result.decisions.map((item) => `${item.label}: ${item.question}`),
    ),
    "",
    `Configuration: ${configuration.state.replaceAll("_", " ")}${configuration.activePath ? ` (${configuration.activePath})` : ""}`,
    "",
    configuration.state === "missing"
      ? "Next: run rehearsal setup to preview a configuration for this project. Use rehearsal discover --json for the evidence behind each item."
      : configuration.state === "ambiguous"
        ? `Next: keep one of ${configuration.discoveredPaths.join(", ")}, then run rehearsal doctor.`
        : "Next: run rehearsal doctor to check this configuration. Use rehearsal discover --json for the evidence behind each item.",
  ].join("\n");
};
