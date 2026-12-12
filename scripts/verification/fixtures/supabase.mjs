/**
 * Purpose: Prove the public Rehearsal CLI against a synthetic independent Supabase
 * project, including one valid and one deliberately invalid candidate migration.
 * Run: `npm run rehearsal:fixture:prove`. Uses only disposable local Docker state.
 */

import { spawn, spawnSync } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { createCleanProcessEnvironment } from "../../../dist/src/shared/process_environment.mjs";
import {
  readLocalSupabaseEnvironment,
  runLocalCommand,
} from "../../../dist/src/targets/supabase/supabase_environment.mjs";
import { removeBaselineArtifactRoot } from "../../../dist/src/baseline/artifact.mjs";
import { findAvailableRehearsalPorts } from "../../../dist/src/project/setup.mjs";
import {
  buildRehearsalPlan,
  inspectRehearsalMigrations,
} from "../../../dist/src/runtime/lifecycle/plan.mjs";
import { streamApprovedSupabaseAssets } from "../../../dist/src/source/asset_transfer.mjs";
import {
  installCandidateArtifact,
  prepareCandidateArtifact,
  sha256Value,
} from "../scenarios/artifact.mjs";
import { executeInstalledCli } from "../scenarios/process.mjs";
import { proveSupabaseMigrationImpact } from "./supabase_impact.mjs";
import { proveSupabaseBaselineDraft } from "./supabase_draft.mjs";
import {
  cancelIdentityTerminalSession,
  connectIdentityTerminalSession,
} from "../scenarios/application_session.mjs";

const repositoryRoot = fileURLToPath(new URL("../../..", import.meta.url));
const fixtureSource = join(repositoryRoot, "tests/fixtures/rehearsal-project");
let projectId = "rehearsal-fixture";

const prepareFixtureRuntimeIdentity = async ({ cwd }) => {
  const ports = await findAvailableRehearsalPorts();
  projectId = `rehearsal-fixture-${process.pid}`;
  const configPath = join(cwd, "rehearsal.config.mjs");
  const localConfigPath = join(cwd, "supabase/config.toml");
  const replacements = new Map([
    ["rehearsal-fixture", projectId],
    ["59320", String(ports.shadow)],
    ["59321", String(ports.api)],
    ["59322", String(ports.database)],
    ["59323", String(ports.studio)],
    ["59324", String(ports.smtp)],
    ["59329", String(ports.pooler)],
  ]);
  for (const path of [configPath, localConfigPath]) {
    let source = await readFile(path, "utf8");
    for (const [current, replacement] of replacements) {
      source = source.replaceAll(current, replacement);
    }
    await writeFile(path, source);
  }
  const legacyTemplate = await readFile(localConfigPath, "utf8");
  await writeFile(
    localConfigPath,
    `${legacyTemplate.trimEnd()}

[auth.external.google]
enabled = true
client_id = "env(LEGACY_GOOGLE_CLIENT_ID)"
secret = "env(LEGACY_GOOGLE_SECRET)"
redirect_uri = "http://127.0.0.1:54321/auth/v1/callback"
skip_nonce_check = true
email_optional = false
`,
  );
  const configSource = await readFile(configPath, "utf8");
  await writeFile(
    configPath,
    configSource.replace(
      'runtimeWorkdir: ".rehearsal/runtime",',
      `runtimeWorkdir: ".rehearsal/runtime",
    authentication: {
      enableLocalSignup: true,
      environmentFile: ".env.rehearsal-service.local",
      providers: [{
        name: "google",
        clientIdEnvironmentVariable: "REHEARSAL_GOOGLE_CLIENT_ID",
        clientSecretEnvironmentVariable: "REHEARSAL_GOOGLE_CLIENT_SECRET",
        skipNonceCheck: true,
        emailOptional: false,
      }],
    },`,
    ),
  );
  await writeFile(
    join(cwd, ".env.rehearsal-service.local"),
    "REHEARSAL_GOOGLE_CLIENT_ID=fixture-client-id\nREHEARSAL_GOOGLE_CLIENT_SECRET=fixture-client-secret\n",
    { mode: 0o600 },
  );
};

const findContainer = ({ cwd }) => {
  const output = runLocalCommand(
    "docker",
    [
      "ps",
      "--filter",
      `label=com.supabase.cli.project=${projectId}`,
      "--format",
      "{{.Names}}",
    ],
    { capture: true, cwd },
  );
  const names = output
    .split("\n")
    .map((value) => value.trim())
    .filter((value) => value.startsWith("supabase_db_"));
  if (names.length !== 1) {
    throw new Error(
      `Expected one fixture database container; found ${names.length}.`,
    );
  }
  return names[0];
};

const runPsql = ({ cwd, sql }) =>
  runLocalCommand(
    "docker",
    [
      "exec",
      "--interactive",
      findContainer({ cwd }),
      "psql",
      "--quiet",
      "--no-align",
      "--tuples-only",
      "--set",
      "ON_ERROR_STOP=1",
      "--username",
      "postgres",
      "--dbname",
      "postgres",
    ],
    { capture: true, cwd, input: sql },
  );

const executeCli = executeInstalledCli;

const executeCliOrThrow = ({ cwd, args, label, environment }) => {
  const result = executeCli({ cwd, args, environment });
  if (result.status !== 0) {
    throw new Error(
      `${label} failed: ${result.stdout || result.stderr || `exit ${result.status}`}`,
    );
  }
  return result;
};

// A completed default run closes its owned stack. Resume explicitly only for
// this fixture's next active SQL/Storage/identity proof phase; never reset here.
const resumeAfterDefaultRun = ({ cwd, runData, label }) => {
  const lifecycle = runData?.lifecycle;
  if (
    lifecycle?.mode !== "stop-after-run" ||
    lifecycle.runtimeState !== "stopped" ||
    lifecycle.dataState !== "preserved" ||
    lifecycle.stop?.action !== "stop"
  ) {
    throw new Error(
      `${label} did not report the data-preserving bounded default.`,
    );
  }
  const running = runLocalCommand(
    "docker",
    [
      "ps",
      "--filter",
      `label=com.supabase.cli.project=${projectId}`,
      "--format",
      "{{.ID}}",
    ],
    { capture: true, cwd },
  ).trim();
  if (running) {
    throw new Error(
      `${label} left an owned Supabase container running after completion.`,
    );
  }
  const volumes = runLocalCommand(
    "docker",
    [
      "volume",
      "ls",
      "--filter",
      `label=com.supabase.cli.project=${projectId}`,
      "--format",
      "{{.Name}}",
    ],
    { capture: true, cwd },
  ).trim();
  if (!volumes) {
    throw new Error(`${label} did not preserve its owned runtime volumes.`);
  }
  executeCliOrThrow({
    cwd,
    args: ["start", "--json"],
    label: `${label} resume for independent proofs`,
  });
};

const runtimeExists = (runtimeWorkdir) =>
  stat(runtimeWorkdir)
    .then(() => true)
    .catch((error) => {
      if (error?.code === "ENOENT") return false;
      throw error;
    });

const proveMigrationFailureRecovery = async ({
  cwd,
  temporaryRoot,
  runtimeWorkdir,
  invalidFilename,
}) => {
  const fail = (stage) => {
    throw new Error(`Supabase migration diagnosis proof failed: ${stage}.`);
  };
  const record = (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value);
  const cli = (args, stage, failed = false) => {
    const result = executeCli({ cwd, args });
    if (result.error || (failed ? result.status !== 6 : result.status !== 0))
      fail(`${stage} exit`);
    let envelope;
    try {
      envelope = JSON.parse(result.stdout);
    } catch {
      fail(`${stage} JSON`);
    }
    if (
      envelope?.schemaVersion !== 1 ||
      envelope.status !== (failed ? "error" : "success")
    )
      fail(`${stage} envelope`);
    const rendered = `${result.stdout}\n${result.stderr}`;
    if (
      /Synthetic Widget|this is not valid postgres|private_backfill_canary|alter table public\.widgets|At statement:|fixture-client-secret|postgres(?:ql)?:\/\//iu.test(
        rendered,
      )
    )
      fail(`${stage} private output`);
    const value = failed ? envelope.error : envelope.data;
    if (!record(value)) fail(`${stage} result shape`);
    return value;
  };
  const baseline = cli(["inspect", "baseline", "--json"], "baseline control");
  if (
    baseline.rowCount !== 1 ||
    baseline.tableCount !== 1 ||
    baseline.verification !== "checksums_verified"
  )
    fail("baseline counts");
  const sentinelPath = join(temporaryRoot, "migration-outside-sentinel.txt");
  const sentinel = "outside the fixture's runtime ownership\n";
  await writeFile(sentinelPath, sentinel);
  const inputs = await Promise.all(
    [
      "rehearsal.config.mjs",
      "rehearsal/sanitized-data.ndjson",
      "rehearsal/sanitization-policy.json",
      "supabase/migrations/20260101000000_create_widgets.sql",
      "supabase/migrations/20260101000100_add_widget_description.sql",
    ].map(async (path) => [path, await readFile(join(cwd, path))]),
  );
  const assertPreserved = async (stage) => {
    if (
      !isDeepStrictEqual(
        cli(["inspect", "baseline", "--json"], `${stage} baseline`),
        baseline,
      ) ||
      (await readFile(sentinelPath, "utf8")) !== sentinel
    )
      fail(`${stage} baseline or outside sentinel changed`);
    for (const [path, bytes] of inputs)
      if (!bytes.equals(await readFile(join(cwd, path))))
        fail(`${stage} reviewed input changed`);
  };
  const assertRuntimeAbsent = async (stage) => {
    let resources;
    try {
      resources = [
        runLocalCommand(
          "docker",
          [
            "ps",
            "--all",
            "--filter",
            `label=com.supabase.cli.project=${projectId}`,
            "--format",
            "{{.ID}}",
          ],
          { capture: true, cwd },
        ),
        runLocalCommand(
          "docker",
          [
            "volume",
            "ls",
            "--filter",
            `label=com.supabase.cli.project=${projectId}`,
            "--format",
            "{{.Name}}",
          ],
          { capture: true, cwd },
        ),
      ];
    } catch {
      fail(`${stage} cleanup inspection unavailable`);
    }
    if (
      (await runtimeExists(runtimeWorkdir)) ||
      resources.some((value) => value.trim())
    )
      fail(`${stage} owned runtime remains`);
  };
  const observedFailures = new Map();
  const assertActivity = (stage, expected) => {
    const activity = cli(["activity", "--json"], `${stage} activity`);
    if (
      !isDeepStrictEqual(Object.keys(activity).sort(), [
        "operation",
        "recent",
        "recentFailures",
        "schemaVersion",
        "state",
      ]) ||
      activity.schemaVersion !== 1 ||
      activity.state !== "idle" ||
      activity.operation !== null ||
      !Array.isArray(activity.recent) ||
      activity.recent.length > 20 ||
      !Array.isArray(activity.recentFailures) ||
      activity.recentFailures.length > 20 ||
      new Set(activity.recentFailures.map((entry) => entry?.operationId))
        .size !== activity.recentFailures.length
    )
      fail(`${stage} activity shape`);
    for (const entry of activity.recentFailures) {
      const receipt = activity.recent.find(
        (item) => item?.progress?.operationId === entry?.operationId,
      );
      if (
        !record(entry) ||
        !isDeepStrictEqual(Object.keys(entry).sort(), [
          "diagnostic",
          "operationId",
        ]) ||
        !/^[a-f0-9]{64}$/u.test(entry.operationId) ||
        !record(receipt) ||
        !isDeepStrictEqual(Object.keys(receipt).sort(), [
          "kind",
          "progress",
          "rehearsalVersion",
        ]) ||
        receipt.kind !== "run" ||
        !record(receipt.progress) ||
        !isDeepStrictEqual(Object.keys(receipt.progress).sort(), [
          "completedStages",
          "currentStage",
          "elapsedMilliseconds",
          "events",
          "operationId",
          "schemaVersion",
          "startedAt",
          "state",
          "truncated",
          "updatedAt",
        ]) ||
        receipt.progress.schemaVersion !== 1 ||
        receipt.progress.state !== "failed" ||
        !Array.isArray(receipt.progress.events) ||
        receipt.progress.events.at(-1)?.code !== "operation.failed"
      )
        fail(`${stage} failure receipt binding`);
      if (
        !isDeepStrictEqual(entry.diagnostic, expected) &&
        !isDeepStrictEqual(
          entry.diagnostic,
          observedFailures.get(entry.operationId),
        )
      )
        fail(`${stage} unexpected diagnosis fields`);
    }
    if (expected) {
      const matches = activity.recentFailures.filter(
        (entry) =>
          !observedFailures.has(entry.operationId) &&
          isDeepStrictEqual(entry.diagnostic, expected),
      );
      if (matches.length !== 1)
        fail(`${stage} native diagnosis was not retained`);
      observedFailures.set(matches[0].operationId, expected);
    }
    for (const [operationId, diagnostic] of observedFailures)
      if (
        !activity.recentFailures.some(
          (entry) =>
            entry.operationId === operationId &&
            isDeepStrictEqual(entry.diagnostic, diagnostic),
        )
      )
        fail(`${stage} retained diagnosis changed`);
  };
  const cases = [
    {
      label: "syntax",
      filename: invalidFilename,
      sqlState: "42601",
      classification: "syntax",
      summary: "The database reported a SQL syntax error.",
      suggestion:
        "Review the candidate SQL for missing keywords, punctuation or malformed statements; then review the new exact plan before retrying.",
      correctedSql: "select 1;\n",
    },
    {
      label: "existing-row NOT NULL",
      filename: "20260101000300_require_widget_description.sql",
      sqlState: "23502",
      classification: "constraint",
      summary: "Rows do not satisfy a NOT NULL requirement.",
      suggestion:
        "Review existing NULL values and any new writes. Backfill or transform incompatible rows before enforcing NOT NULL.",
      failingSql:
        "alter table public.widgets alter column description set not null;\n",
      correctedSql:
        "update public.widgets set description = 'private_backfill_canary' where description is null;\nalter table public.widgets alter column description set not null;\n",
    },
  ];
  for (const testCase of cases) {
    const path = join(cwd, "supabase/migrations", testCase.filename);
    if (testCase.failingSql) await writeFile(path, testCase.failingSql);
    const before = cli(["explain", "--json"], `${testCase.label} plan`);
    if (
      !/^[a-f0-9]{64}$/u.test(before.migrations.candidateSha256) ||
      before.migrations.candidates.find(
        (entry) => entry.filename === testCase.filename,
      )?.sha256 !== sha256Value(await readFile(path))
    )
      fail(`${testCase.label} reviewed candidate bytes`);
    const failure = cli(
      [
        "run",
        `--confirm-candidates=${before.migrations.candidateSha256}`,
        "--json",
      ],
      `${testCase.label} failure`,
      true,
    );
    const expected = {
      schemaVersion: 1,
      provider: "supabase",
      classification: testCase.classification,
      sqlState: testCase.sqlState,
      evidence: "provider_sqlstate",
      summary: testCase.summary,
      suggestions: [
        testCase.suggestion,
        "No automatic SQL change or retry was performed. The failure itself does not prove rollback or cleanup; inspect runtime status before retrying.",
      ],
    };
    if (
      failure?.category !== "migration_candidate_failure" ||
      failure.code !== "MANAGER_RUN_FAILED" ||
      !isDeepStrictEqual(failure.context?.migrationFailure, expected)
    )
      fail(`${testCase.label} native diagnosis`);
    // The Supabase CLI names the file it was applying and the failing statement.
    const located = failure.context?.failedMigration;
    if (
      located?.target !== "primary" ||
      located.filename !== testCase.filename ||
      located.sha256 !==
        before.migrations.candidates.find(
          (entry) => entry.filename === testCase.filename,
        )?.sha256 ||
      located.statement !== 1 ||
      located.line !== null ||
      !Number.isInteger(located.position) ||
      located.position < 1 ||
      located.position > located.count ||
      !failure.message.startsWith(
        `${testCase.filename} failed at statement 1 (migration ${located.position} of ${located.count} for primary). `,
      ) ||
      failure.refused !== undefined
    )
      fail(`${testCase.label} failed file and statement`);
    assertActivity(testCase.label, expected);
    await assertRuntimeAbsent(testCase.label);
    await assertPreserved(testCase.label);
    await writeFile(path, testCase.correctedSql);
    const corrected = cli(
      ["explain", "--json"],
      `${testCase.label} correction plan`,
    );
    if (
      !/^[a-f0-9]{64}$/u.test(corrected.migrations.candidateSha256) ||
      corrected.migrations.candidateSha256 ===
        before.migrations.candidateSha256 ||
      corrected.migrations.candidates.find(
        (entry) => entry.filename === testCase.filename,
      )?.sha256 !== sha256Value(testCase.correctedSql)
    )
      fail(`${testCase.label} correction digest`);
    const recovered = cli(
      [
        "run",
        `--confirm-candidates=${corrected.migrations.candidateSha256}`,
        "--json",
      ],
      `${testCase.label} correction run`,
    );
    if (
      !recovered.applicationProof?.output?.includes(
        "synthetic fixture proof passed",
      )
    )
      fail(`${testCase.label} application proof`);
    resumeAfterDefaultRun({
      cwd,
      runData: recovered,
      label: `${testCase.label} corrected run`,
    });
    cli(["verify", "--json"], `${testCase.label} correction verify`);
    assertActivity(`${testCase.label} correction`);
    await assertPreserved(`${testCase.label} correction`);
  }
  let physical;
  try {
    physical = runPsql({
      cwd,
      sql: `select count(*) = 1
and bool_and(id = 1 and name = 'Synthetic Widget' and created_at = timestamptz '2026-01-01T00:00:00Z' and description = 'private_backfill_canary')
and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'widgets' and column_name = 'description' and is_nullable = 'NO')
from public.widgets;`,
    }).trim();
  } catch {
    fail("corrected physical query");
  }
  if (physical !== "t") fail("corrected physical data or constraint");
  let assetMatches = false;
  try {
    const environment = readLocalSupabaseEnvironment({
      cwd,
      workdir: runtimeWorkdir,
    });
    const asset = await fetch(
      `${environment.apiUrl}/storage/v1/object/fixture-assets/proof/exact-byte.txt`,
      {
        headers: {
          apikey: environment.serviceRoleKey,
          authorization: `Bearer ${environment.serviceRoleKey}`,
        },
        signal: AbortSignal.timeout(10_000),
      },
    );
    assetMatches =
      asset.ok &&
      (await asset.text()) === "independent Rehearsal Storage proof\n";
  } catch {
    fail("corrected Storage query");
  }
  if (!assetMatches) fail("corrected exact Storage bytes");
  cli(["discard", "--json"], "final discard");
  await assertRuntimeAbsent("final discard");
  await assertPreserved("final discard");
  return {
    sqlStates: cases.map((entry) => entry.sqlState),
    retainedFailures: observedFailures.size,
  };
};

const promoteActiveBaselineWithSchemaSnapshot = ({ cwd }) => {
  const script = `
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createAndActivateBaseline,
  resolveActiveBaselinePaths,
  verifyActiveBaseline,
} from "@rehearsal-db/core/baseline";
import { captureLocalPublicSchema } from "@rehearsal-db/core/schema";

const artifactRoot = join(process.cwd(), ".rehearsal");
const [baseline, paths, schemaSql] = await Promise.all([
  verifyActiveBaseline({ artifactRoot }),
  resolveActiveBaselinePaths({ artifactRoot }),
  captureLocalPublicSchema({
    repositoryRoot: process.cwd(),
    artifactRoot,
    workdir: join(artifactRoot, "runtime"),
  }),
]);
const records = (await readFile(paths.dataPath, "utf8"))
  .split("\\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line));
const migrationFiles = await Promise.all(
  Object.entries(baseline.migrations).map(async ([filename, receipt]) => ({
    version: filename.slice(0, 14),
    name: filename.slice(15, -4),
    filename,
    fileSha256: receipt.sha256,
    content: await readFile(join(paths.migrationsDirectory, filename), "utf8"),
  })),
);
const assets = await Promise.all(
  Object.entries(baseline.storageAssets ?? {}).map(
    async ([relativePath, receipt]) => ({
      bucket: receipt.bucket,
      objectPath: receipt.objectPath,
      contentType: receipt.contentType,
      content: await readFile(join(paths.generationDirectory, relativePath)),
    }),
  ),
);
const {
  formatVersion,
  generationId,
  rowCount,
  tableCounts,
  files,
  storageAssets,
  migrations,
  ...metadata
} = baseline;
await createAndActivateBaseline({
  artifactRoot,
  records,
  metadata,
  expectedTables: Object.keys(tableCounts),
  migrationFiles,
  assets,
  schemaSql,
});
`;
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "--eval", script],
    {
      cwd,
      encoding: "utf8",
      env: createCleanProcessEnvironment(),
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (result.status !== 0) {
    throw new Error(
      `Schema-snapshot promotion failed: ${result.stderr || result.stdout}`,
    );
  }
};

const main = async () => {
  const temporaryRoot = await mkdtemp(
    join(tmpdir(), "rehearsal-fixture-proof-"),
  );
  const cwd = join(temporaryRoot, "project");
  const packageOutput = join(temporaryRoot, "packed");
  const runtimeWorkdir = join(cwd, ".rehearsal/runtime");
  const validFilename = "20260101000100_add_widget_description.sql";
  const slowFilename = "20260101000200_slow_candidate.sql";
  const invalidFilename = "20260101000200_invalid_candidate.sql";
  const timings = {};
  const commandsProven = [];
  let packageInstalled = false;
  try {
    await cp(fixtureSource, cwd, { recursive: true });
    await prepareFixtureRuntimeIdentity({ cwd });
    await mkdir(packageOutput, { recursive: true });
    const artifact = await prepareCandidateArtifact({
      repositoryRoot,
      outputDirectory: packageOutput,
    });
    installCandidateArtifact(cwd, artifact);
    packageInstalled = true;
    const fixtureConfigPath = join(cwd, "rehearsal.config.mjs");
    const fixtureConfig = await readFile(fixtureConfigPath);
    await rm(fixtureConfigPath);
    const setupPreview = executeCliOrThrow({
      cwd,
      args: ["setup", "--json"],
      label: "setup preview",
    });
    if (
      JSON.parse(setupPreview.stdout).data?.mode !== "preview" ||
      (await runtimeExists(fixtureConfigPath))
    ) {
      throw new Error("Setup preview unexpectedly mutated the fixture.");
    }
    const setupWrite = executeCliOrThrow({
      cwd,
      args: ["setup", "--write", "--json"],
      label: "setup write",
    });
    if (
      JSON.parse(setupWrite.stdout).data?.mode !== "written" ||
      !(await runtimeExists(
        join(cwd, "infrastructure/rehearsal/supabase/config.toml"),
      ))
    ) {
      throw new Error("Setup did not create its previewed local scaffolding.");
    }
    await writeFile(fixtureConfigPath, fixtureConfig);
    await rm(join(cwd, "infrastructure"), { recursive: true, force: true });
    commandsProven.push("setup");
    const publicImports = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "--eval",
        [
          'import { validateSanitizationCoverage } from "@rehearsal-db/core";',
          'import { createAndActivateBaseline } from "@rehearsal-db/core/baseline";',
          'import { createMigrationReplayReceipt } from "@rehearsal-db/core/migrations";',
          "if (![validateSanitizationCoverage, createAndActivateBaseline, createMigrationReplayReceipt].every((value) => typeof value === 'function')) process.exit(1);",
        ].join("\n"),
      ],
      {
        cwd,
        encoding: "utf8",
        env: createCleanProcessEnvironment(),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    if (publicImports.status !== 0) {
      throw new Error(
        `The installed package public exports failed: ${publicImports.stderr || publicImports.stdout}`,
      );
    }
    executeCliOrThrow({ cwd, args: ["init", "--json"], label: "init" });
    commandsProven.push("init");
    const support = JSON.parse(
      executeCliOrThrow({
        cwd,
        args: ["support", "--json"],
        label: "support",
      }).stdout,
    );
    if (
      support.data?.privacy?.reviewBeforeSharing !== true ||
      !support.data?.privacy?.omits?.includes("credentials") ||
      JSON.stringify(support).includes(cwd)
    ) {
      throw new Error(
        "The installed support report did not preserve its privacy contract.",
      );
    }
    commandsProven.push("support");
    let startedAt = performance.now();
    const policyPath = join(cwd, "rehearsal/sanitization-policy.json");
    const reviewedPolicy = await readFile(policyPath);
    await rm(policyPath);
    const preparationArguments = [
      "baseline",
      "prepare",
      "--records=rehearsal/sanitized-data.ndjson",
      "--ledger=rehearsal/migration-ledger.json",
      "--json",
    ];
    const preparationPreview = executeCliOrThrow({
      cwd,
      args: preparationArguments,
      label: "baseline prepare preview",
    });
    if (preparationPreview.stdout.includes("Synthetic Widget")) {
      throw new Error("Baseline preparation unexpectedly printed a row value.");
    }
    executeCliOrThrow({
      cwd,
      args: [...preparationArguments, "--write"],
      label: "baseline prepare write",
    });
    const draftFailure = executeCli({
      cwd,
      args: [
        "baseline",
        "create",
        "--records=rehearsal/sanitized-data.ndjson",
        "--ledger=rehearsal/migration-ledger.json",
        "--json",
      ],
    });
    if (draftFailure.status === 0 || !draftFailure.stdout.includes("draft")) {
      throw new Error(
        `The unreviewed policy draft was not refused: ${draftFailure.stdout || draftFailure.stderr}`,
      );
    }
    await writeFile(policyPath, reviewedPolicy);
    commandsProven.push("baseline prepare");
    const baselineCreate = executeCliOrThrow({
      cwd,
      args: [
        "baseline",
        "create",
        "--records=rehearsal/sanitized-data.ndjson",
        "--ledger=rehearsal/migration-ledger.json",
        "--assets=rehearsal/assets.json",
        "--json",
      ],
      label: "baseline create",
    });
    const baselineResult = JSON.parse(baselineCreate.stdout);
    if (
      baselineResult.data?.rowCount !== 1 ||
      baselineResult.data?.tableCount !== 1 ||
      baselineResult.data?.migrationCount !== 1
    ) {
      throw new Error(
        `The baseline-create result did not report its exact counts: ${baselineCreate.stdout}`,
      );
    }
    commandsProven.push("baseline create");

    const alternateConfigPath = join(cwd, "rehearsal.alternate.config.mjs");
    const alternateArtifactDirectory = "alternate/.rehearsal";
    const alternateConfig = fixtureConfig
      .toString("utf8")
      .replaceAll(projectId, `${projectId}-alternate`)
      .replace(
        'runtimeWorkdir: ".rehearsal/runtime"',
        `runtimeWorkdir: "${alternateArtifactDirectory}/runtime"`,
      )
      .replace(
        'artifactDirectory: ".rehearsal"',
        `artifactDirectory: "${alternateArtifactDirectory}"`,
      )
      .replace(
        'proofCommand: "npm run proof",',
        `proofCommand: "npm run proof",\n    environmentFile: "${alternateArtifactDirectory}/runtime.env",`,
      );
    await writeFile(alternateConfigPath, alternateConfig);
    const primaryStatus = executeCliOrThrow({
      cwd,
      args: ["status", "--config=rehearsal.config.mjs", "--json"],
      label: "primary config status control",
    });
    const primaryRuntime = JSON.parse(primaryStatus.stdout).data.runtimeStatus;
    if (
      primaryRuntime?.projectId !== projectId ||
      primaryRuntime?.baselineGenerationId !== baselineResult.data.generationId
    )
      throw new Error(
        "The primary status control did not identify its verified baseline and configured runtime.",
      );
    const alternateStatus = executeCli({
      cwd,
      args: ["status", "--config=rehearsal.alternate.config.mjs", "--json"],
    });
    if (
      alternateStatus.status === 0 ||
      JSON.parse(alternateStatus.stdout).status !== "error"
    ) {
      throw new Error(
        `A lifecycle command did not stay isolated to its explicitly selected config: ${alternateStatus.stdout || alternateStatus.stderr}`,
      );
    }
    // Diagnostics intentionally omit private filesystem paths. Prove selection by
    // a successful primary control and refusal for the isolated, baseline-less
    // alternate instead of requiring an absolute-path leak in its error message.
    const primaryAfter = executeCliOrThrow({
      cwd,
      args: ["status", "--config=rehearsal.config.mjs", "--json"],
      label: "primary config preservation control",
    });
    const primaryAfterRuntime = JSON.parse(primaryAfter.stdout).data
      .runtimeStatus;
    if (
      primaryAfterRuntime?.projectId !== projectId ||
      primaryAfterRuntime?.baselineGenerationId !==
        primaryRuntime.baselineGenerationId
    )
      throw new Error(
        "Inspecting the alternate config changed the primary baseline identity.",
      );
    commandsProven.push("alternate config isolation");

    executeCliOrThrow({
      cwd,
      args: ["reset", "--json"],
      label: "format-1 prerequisite reset",
    });
    const runtimeAuthConfig = await readFile(
      join(runtimeWorkdir, "supabase/config.toml"),
      "utf8",
    );
    if (
      !runtimeAuthConfig.includes("[auth.external.google]") ||
      !runtimeAuthConfig.includes("enable_signup = true") ||
      !runtimeAuthConfig.includes(
        'client_id = "env(REHEARSAL_GOOGLE_CLIENT_ID)"',
      ) ||
      !runtimeAuthConfig.includes(
        `redirect_uri = "http://127.0.0.1:${
          new URL(
            readLocalSupabaseEnvironment({ cwd, workdir: runtimeWorkdir })
              .apiUrl,
          ).port
        }/auth/v1/callback"`,
      ) ||
      !runtimeAuthConfig.includes("skip_nonce_check = true") ||
      runtimeAuthConfig.includes("fixture-client-secret")
    ) {
      throw new Error(
        "The installed package did not generate the declared local OAuth provider safely.",
      );
    }
    if (
      runtimeAuthConfig.includes("LEGACY_GOOGLE_CLIENT_ID") ||
      runtimeAuthConfig.match(/\[auth\.external\.google\]/gu)?.length !== 1
    ) {
      throw new Error(
        "The installed package did not replace the compatible legacy provider only in the generated runtime.",
      );
    }
    commandsProven.push("declarative local OAuth provider");
    promoteActiveBaselineWithSchemaSnapshot({ cwd });
    executeCliOrThrow({
      cwd,
      args: ["reset", "--json"],
      label: "format-2 prerequisite reset",
    });
    const prerequisiteProof = runPsql({
      cwd,
      sql: `select
        exists (
          select 1
          from pg_extension extension_record
          join pg_namespace namespace_record
            on namespace_record.oid = extension_record.extnamespace
          where extension_record.extname = 'pg_trgm'
            and namespace_record.nspname = 'public'
        )
        and to_regclass('public.widgets_name_trgm_idx') is not null;`,
    }).trim();
    if (prerequisiteProof !== "t") {
      throw new Error(
        "The installed package did not restore extension-dependent schema objects in prerequisite order.",
      );
    }
    commandsProven.push("schema prerequisite ordering");

    const validPlan = await buildRehearsalPlan({ projectRoot: cwd });
    timings.baselineAndPlanMs = Math.round(performance.now() - startedAt);

    for (const [label, args] of [
      ["doctor", ["doctor", "--json"]],
      ["explain", ["explain", "--json"]],
      ["run --dry-run", ["run", "--dry-run", "--json"]],
      ["candidates", ["candidates", "--json"]],
      ["inspect baseline", ["inspect", "baseline", "--json"]],
      ["inspect migrations", ["inspect", "migrations", "--json"]],
      ["status", ["status", "--json"]],
    ]) {
      executeCliOrThrow({ cwd, args, label });
      commandsProven.push(label);
    }

    startedAt = performance.now();
    const validRun = executeCliOrThrow({
      cwd,
      label: "run",
      args: [
        "run",
        `--confirm-candidates=${validPlan.migrations.candidateSha256}`,
        "--json",
        "--debug",
      ],
    });
    resumeAfterDefaultRun({
      cwd,
      runData: JSON.parse(validRun.stdout).data,
      label: "default run",
    });
    commandsProven.push(
      "run",
      "default run stops owned containers and preserves volumes",
      "start resumes before independent SQL proof",
    );
    const validProof = runPsql({
      cwd,
      sql: `select count(*) = 1
and exists (
	select 1 from information_schema.columns
	where table_schema = 'public'
		and table_name = 'widgets'
		and column_name = 'description'
)
from public.widgets;`,
    }).trim();
    if (validProof !== "t") {
      throw new Error(
        `The valid fixture migration did not preserve data and add its column; proof returned ${JSON.stringify(validProof)}.`,
      );
    }
    const migrationImpact = await proveSupabaseMigrationImpact({
      cwd,
      artifact,
      runSql: (sql) => runPsql({ cwd, sql }),
      runtimeIdentity: () =>
        sha256Value(
          runLocalCommand(
            "docker",
            [
              "inspect",
              "--format",
              '{"id":{{json .Id}},"image":{{json .Image}},"started":{{json .State.StartedAt}},"mounts":{{json .Mounts}},"ports":{{json .NetworkSettings.Ports}}}',
              findContainer({ cwd }),
            ],
            { capture: true, cwd },
          ),
        ),
    });
    commandsProven.push(
      "bounded Supabase current-sandbox impact and refusal controls",
    );
    const fixtureEnvironment = readLocalSupabaseEnvironment({
      cwd,
      workdir: runtimeWorkdir,
    });
    const generatedRuntimeEnvironment = await readFile(
      join(cwd, ".rehearsal/runtime.env"),
      "utf8",
    );
    if (
      !generatedRuntimeEnvironment.includes(
        `DATABASE_URL=${fixtureEnvironment.databaseUrl}`,
      ) ||
      !generatedRuntimeEnvironment.includes(
        `PGPORT=${fixtureEnvironment.databasePort}`,
      )
    ) {
      throw new Error(
        "The Supabase runtime environment omitted its validated local database connection.",
      );
    }
    const assetResponse = await fetch(
      `${fixtureEnvironment.apiUrl}/storage/v1/object/fixture-assets/proof/exact-byte.txt`,
      {
        headers: {
          apikey: fixtureEnvironment.serviceRoleKey,
          authorization: `Bearer ${fixtureEnvironment.serviceRoleKey}`,
        },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (
      !assetResponse.ok ||
      (await assetResponse.text()) !== "independent Rehearsal Storage proof\n"
    ) {
      throw new Error(
        "The installed package did not restore the fixture Storage byte exactly.",
      );
    }
    const approvedEmail = "owner@example.com";
    const serviceHeaders = {
      apikey: fixtureEnvironment.serviceRoleKey,
      authorization: `Bearer ${fixtureEnvironment.serviceRoleKey}`,
    };
    const nestedFixtureAsset = await fetch(
      `${fixtureEnvironment.apiUrl}/storage/v1/object/copy`,
      {
        method: "POST",
        headers: { ...serviceHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          bucketId: "fixture-assets",
          sourceKey: "proof/exact-byte.txt",
          destinationKey: "proof/nested/deeper/exact-byte.txt",
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!nestedFixtureAsset.ok) {
      throw new Error(
        `The nested Storage fixture copy failed with HTTP ${nestedFixtureAsset.status}.`,
      );
    }
    const recursivelyInventoriedAssets = [];
    for await (const asset of streamApprovedSupabaseAssets({
      baseUrl: fixtureEnvironment.apiUrl,
      token: fixtureEnvironment.serviceRoleKey,
      declarations: [{ bucket: "fixture-assets", prefix: "proof/" }],
    })) {
      const chunks = [];
      for await (const chunk of asset.content) chunks.push(chunk);
      recursivelyInventoriedAssets.push({
        path: asset.objectPath,
        content: Buffer.concat(chunks).toString("utf8"),
      });
    }
    if (
      recursivelyInventoriedAssets.length !== 2 ||
      !recursivelyInventoriedAssets.some(
        ({ path }) => path === "proof/exact-byte.txt",
      ) ||
      !recursivelyInventoriedAssets.some(
        ({ path }) => path === "proof/nested/deeper/exact-byte.txt",
      ) ||
      recursivelyInventoriedAssets.some(
        ({ content }) => content !== "independent Rehearsal Storage proof\n",
      )
    ) {
      throw new Error(
        "The real Supabase Storage inventory did not recursively stream both exact fixture objects.",
      );
    }
    commandsProven.push("recursive Supabase Storage inventory");
    const identityEnvironment = {
      REHEARSAL_APPROVED_OWNER_EMAIL: approvedEmail,
    };
    await cancelIdentityTerminalSession({
      cwd,
      url: "http://127.0.0.1:5275",
      environment: identityEnvironment,
      control: "z",
    });
    await cancelIdentityTerminalSession({
      cwd,
      url: "http://127.0.0.1:5275",
      environment: identityEnvironment,
      control: "c",
    });
    const cancelledClaimState = runPsql({
      cwd,
      sql: "select to_regclass('rehearsal_internal.identity_claims') is null;",
    }).trim();
    if (cancelledClaimState !== "t") {
      throw new Error(
        "Ctrl+Z during guided sign-in changed identity association state.",
      );
    }
    const signupResponse = await fetch(
      `${fixtureEnvironment.apiUrl}/auth/v1/admin/users`,
      {
        method: "POST",
        headers: {
          apikey: fixtureEnvironment.serviceRoleKey,
          authorization: `Bearer ${fixtureEnvironment.serviceRoleKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: approvedEmail,
          password: "Rehearsal-local-proof-2026!",
          email_confirm: true,
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!signupResponse.ok) {
      throw new Error(
        `The local identity signup failed with HTTP ${signupResponse.status}.`,
      );
    }
    const localUserId = runPsql({
      cwd,
      sql: `select id::text from auth.users where lower(email) = '${approvedEmail}';`,
    }).trim();
    if (!/^[a-f0-9-]{36}$/u.test(localUserId)) {
      throw new Error("The local identity signup did not create one user.");
    }
    const copiedAssetResponse = await fetch(
      `${fixtureEnvironment.apiUrl}/storage/v1/object/copy`,
      {
        method: "POST",
        headers: { ...serviceHeaders, "content-type": "application/json" },
        body: JSON.stringify({
          bucketId: "fixture-assets",
          sourceKey: "proof/exact-byte.txt",
          destinationKey: "11111111-1111-4111-8111-111111111111/avatar.txt",
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!copiedAssetResponse.ok) {
      throw new Error(
        `The identity fixture asset copy failed with HTTP ${copiedAssetResponse.status}.`,
      );
    }
    runPsql({
      cwd,
      sql: `insert into auth.users (
  instance_id, id, aud, role, email, confirmation_token, recovery_token,
  email_change_token_new, email_change, email_change_token_current,
  phone_change, phone_change_token, reauthentication_token,
  raw_app_meta_data, raw_user_meta_data, is_sso_user, is_anonymous,
  created_at, updated_at
)
values (
  '00000000-0000-0000-0000-000000000000',
  '11111111-1111-4111-8111-111111111111',
  'authenticated', 'authenticated', 'rehearsal-owner@rehearsal.invalid',
  '', '', '', '', '', '', '', '',
  '{"provider":"email","providers":["email"]}', '{"rehearsal":true}',
  false, false, now(), now()
);
insert into public.profiles (id, display_name, avatar_path)
values
  ('11111111-1111-4111-8111-111111111111', 'Synthetic owner', '11111111-1111-4111-8111-111111111111/avatar.txt'),
  ('${localUserId}', 'New account', null);
insert into public.food_compatibility_feedback (decision, reviewed_by)
values ('approved synthetic decision', '11111111-1111-4111-8111-111111111111');`,
    });
    const restoredAssetOwner = runPsql({
      cwd,
      sql: `select owner_id is null
from storage.objects
where bucket_id = 'fixture-assets'
  and name = '11111111-1111-4111-8111-111111111111/avatar.txt';`,
    }).trim();
    if (restoredAssetOwner !== "t") {
      throw new Error(
        "The identity fixture did not preserve the restored NULL Storage owner case.",
      );
    }
    const identityPlan = JSON.parse(
      executeCliOrThrow({
        cwd,
        label: "identity plan",
        args: ["identity", "plan", "--identity=approved-owner", "--json"],
        environment: identityEnvironment,
      }).stdout,
    ).data.plan;
    if (
      JSON.stringify(identityPlan).includes(approvedEmail) ||
      identityPlan.review?.matcher?.type !== "verified-email"
    ) {
      throw new Error(
        "The installed legacy email policy exposed or misclassified its matcher value.",
      );
    }
    const declinedOutput = await connectIdentityTerminalSession({
      cwd,
      url: "http://127.0.0.1:5275",
      environment: identityEnvironment,
      confirm: false,
    });
    const declinedClaimState = runPsql({
      cwd,
      sql: `select
  to_regclass('rehearsal_internal.identity_claims') is null
  and exists (
    select 1 from public.profiles
    where id = '11111111-1111-4111-8111-111111111111'
      and display_name = 'Synthetic owner'
  )
  and exists (
    select 1 from public.profiles
    where id = '${localUserId}'
      and display_name = 'New account'
  );`,
    }).trim();
    if (
      declinedClaimState !== "t" ||
      !declinedOutput.includes("Nothing was changed")
    ) {
      throw new Error(
        "Declining the installed guided identity connection changed account state.",
      );
    }
    const connectedOutput = await connectIdentityTerminalSession({
      cwd,
      url: "http://127.0.0.1:5275",
      environment: identityEnvironment,
    });
    if (
      connectedOutput.includes(approvedEmail) ||
      !connectedOutput.includes("Transferred images: 1") ||
      !connectedOutput.includes("Immutable history: 1 reference group")
    ) {
      throw new Error(
        "The installed guided identity connection exposed private identity data or omitted a safe transfer receipt.",
      );
    }
    const repeatedOutput = await connectIdentityTerminalSession({
      cwd,
      url: "http://127.0.0.1:5275",
      environment: identityEnvironment,
      alreadyConnected: true,
    });
    if (!repeatedOutput.includes("No transfer was repeated.")) {
      throw new Error(
        "The installed guided identity connection did not recognize its local receipt.",
      );
    }
    const transferredAsset = await fetch(
      `${fixtureEnvironment.apiUrl}/storage/v1/object/fixture-assets/${localUserId}/avatar.txt`,
      {
        headers: serviceHeaders,
        signal: AbortSignal.timeout(10_000),
      },
    );
    const retiredAsset = await fetch(
      `${fixtureEnvironment.apiUrl}/storage/v1/object/fixture-assets/11111111-1111-4111-8111-111111111111/avatar.txt`,
      {
        headers: serviceHeaders,
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (
      !transferredAsset.ok ||
      (await transferredAsset.text()) !==
        "independent Rehearsal Storage proof\n" ||
      retiredAsset.ok
    ) {
      throw new Error(
        "The installed identity claim did not move the physical Storage byte exactly.",
      );
    }
    const identityProof = runPsql({
      cwd,
      sql: `select
  exists (
    select 1 from public.profiles
    where id = '${localUserId}'
      and display_name = 'Synthetic owner'
      and avatar_path = '${localUserId}/avatar.txt'
  )
  and exists (
    select 1 from public.food_compatibility_feedback
    where reviewed_by = '11111111-1111-4111-8111-111111111111'
  )
  and exists (
    select 1 from auth.users
    where id = '11111111-1111-4111-8111-111111111111'
  )
  and exists (
    select 1 from storage.objects
    where bucket_id = 'fixture-assets'
      and name = '${localUserId}/avatar.txt'
      and owner_id = '${localUserId}'
  );`,
    }).trim();
    if (identityProof !== "t") {
      throw new Error(
        "The installed identity claim did not preserve its database invariants.",
      );
    }
    commandsProven.push(
      "guided identity connection with physical Storage transfer",
    );
    const appliedInspection = await inspectRehearsalMigrations({
      projectRoot: cwd,
    });
    if (
      appliedInspection.migrations.at(-1)?.status !==
      "applied_to_current_runtime"
    ) {
      throw new Error(
        "Migration inspection did not recognize the verified runtime receipt.",
      );
    }
    executeCliOrThrow({ cwd, args: ["verify", "--json"], label: "verify" });
    commandsProven.push("verify");
    executeCliOrThrow({
      cwd,
      args: [
        "migrate",
        `--confirm-candidates=${validPlan.migrations.candidateSha256}`,
        "--json",
      ],
      label: "migrate",
    });
    commandsProven.push("migrate");

    const slowMigrationPath = join(cwd, "supabase/migrations", slowFilename);
    await writeFile(slowMigrationPath, "select pg_sleep(30);\n");
    const cancellationPlan = await buildRehearsalPlan({ projectRoot: cwd });
    const cancellationChild = spawn(
      join(cwd, "node_modules/.bin/rehearsal"),
      [
        "migrate",
        `--confirm-candidates=${cancellationPlan.migrations.candidateSha256}`,
        "--json",
      ],
      {
        cwd,
        env: createCleanProcessEnvironment(),
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let cancellationStdout = "";
    let cancellationStderr = "";
    cancellationChild.stdout.on("data", (chunk) => {
      cancellationStdout += chunk;
    });
    cancellationChild.stderr.on("data", (chunk) => {
      cancellationStderr += chunk;
    });
    const cancellationExit = new Promise((resolve) =>
      cancellationChild.once("exit", (status, signal) =>
        resolve({ status, signal }),
      ),
    );
    let slowMigrationObserved = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (cancellationChild.exitCode !== null) break;
      const activity = JSON.parse(
        executeCliOrThrow({
          cwd,
          args: ["activity", "--json"],
          label: "Supabase cancellable migration activity",
        }).stdout,
      ).data;
      if (activity.state === "busy" && activity.operation?.kind === "migrate") {
        const active = runPsql({
          cwd,
          sql: "select exists(select 1 from pg_stat_activity where pid <> pg_backend_pid() and state = 'active' and query ilike '%pg_sleep(30)%');",
        }).trim();
        if (active === "t") {
          slowMigrationObserved = true;
          break;
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!slowMigrationObserved) {
      cancellationChild.kill("SIGTERM");
      await cancellationExit;
      throw new Error(
        `The Supabase migration did not reach its controlled wait: ${cancellationStdout || cancellationStderr}`,
      );
    }
    const cancellationRequestedAt = performance.now();
    cancellationChild.kill("SIGTSTP");
    cancellationChild.kill("SIGTSTP");
    const cancelled = await cancellationExit;
    const cancellationLatencyMs = performance.now() - cancellationRequestedAt;
    if (cancelled.status !== 130 || cancellationLatencyMs > 10_000) {
      throw new Error(
        `The Supabase cancellation exited ${cancelled.status ?? cancelled.signal} after ${Math.round(cancellationLatencyMs)}ms: ${cancellationStdout || cancellationStderr}`,
      );
    }
    const cancellationFailure = JSON.parse(cancellationStdout).error;
    if (
      cancellationFailure?.category !== "operation_cancelled" ||
      cancellationFailure?.code !== "OPERATION_CANCELLED" ||
      cancellationFailure?.context?.signal !== "SIGTSTP"
    ) {
      throw new Error(
        `The Supabase migration returned an invalid cancellation envelope: ${cancellationStdout}`,
      );
    }
    const postCancellationActivity = JSON.parse(
      executeCliOrThrow({
        cwd,
        args: ["activity", "--json"],
        label: "post-cancellation activity",
      }).stdout,
    ).data;
    if (postCancellationActivity.state !== "idle") {
      throw new Error(
        "The cancelled Supabase migration did not release its operation lock.",
      );
    }
    const remainingContainers = runLocalCommand(
      "docker",
      [
        "ps",
        "--all",
        "--filter",
        `label=com.supabase.cli.project=${projectId}`,
        "--format",
        "{{.Names}}",
      ],
      { capture: true, cwd },
    ).trim();
    const remainingVolumes = runLocalCommand(
      "docker",
      [
        "volume",
        "ls",
        "--filter",
        `label=com.supabase.cli.project=${projectId}`,
        "--format",
        "{{.Name}}",
      ],
      { capture: true, cwd },
    ).trim();
    if (remainingContainers || remainingVolumes) {
      throw new Error(
        "The cancelled Supabase migration left disposable runtime resources behind.",
      );
    }
    await rm(slowMigrationPath);
    commandsProven.push("prompt Supabase mutation cancellation");
    timings.validCliRunAndProofMs = Math.round(performance.now() - startedAt);

    startedAt = performance.now();
    executeCliOrThrow({ cwd, args: ["reset", "--json"], label: "reset" });
    commandsProven.push("reset");
    const recoveredEnvironment = readLocalSupabaseEnvironment({
      cwd,
      workdir: runtimeWorkdir,
    });
    const recoveredAsset = await fetch(
      `${recoveredEnvironment.apiUrl}/storage/v1/object/fixture-assets/proof/exact-byte.txt`,
      {
        headers: {
          apikey: recoveredEnvironment.serviceRoleKey,
          authorization: `Bearer ${recoveredEnvironment.serviceRoleKey}`,
        },
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (
      !recoveredAsset.ok ||
      (await recoveredAsset.text()) !== "independent Rehearsal Storage proof\n"
    ) {
      throw new Error(
        "The reset after cancellation did not restore the verified Storage baseline.",
      );
    }
    executeCliOrThrow({ cwd, args: ["stop", "--json"], label: "stop" });
    commandsProven.push("stop");
    executeCliOrThrow({ cwd, args: ["start", "--json"], label: "start" });
    commandsProven.push("start");
    executeCliOrThrow({
      cwd,
      args: ["stop", "--json"],
      label: "second stop",
    });
    const cleanupPlan = JSON.parse(
      executeCliOrThrow({
        cwd,
        args: ["cleanup", "--include-runtime", "--json"],
        label: "cleanup preview",
      }).stdout,
    ).data.plan;
    commandsProven.push("cleanup");
    executeCliOrThrow({
      cwd,
      args: [
        "cleanup",
        "--include-runtime",
        "--write",
        `--confirm-cleanup=${cleanupPlan.digest}`,
        "--json",
      ],
      label: "cleanup apply",
    });
    executeCliOrThrow({
      cwd,
      args: ["discard", "--json"],
      label: "discard",
    });
    commandsProven.push("discard");
    timings.resetAndStopMs = Math.round(performance.now() - startedAt);

    await cp(
      join(cwd, "broken", invalidFilename),
      join(cwd, "supabase/migrations", invalidFilename),
    );
    startedAt = performance.now();
    const migrationFailureRecovery = await proveMigrationFailureRecovery({
      cwd,
      temporaryRoot,
      runtimeWorkdir,
      invalidFilename,
    });
    commandsProven.push(
      "native Supabase syntax and existing-row constraint diagnosis",
      "persisted strict migration explanations",
      "reviewed migration corrections and preservation",
    );
    timings.migrationFailureRecoveryMs = Math.round(
      performance.now() - startedAt,
    );

    // One local stack at a time: stop the fixture's runtime before the draft starts its own.
    executeCliOrThrow({
      cwd,
      args: ["discard", "--json"],
      label: "discard before the baseline draft",
    });
    startedAt = performance.now();
    const baselineDraft = await proveSupabaseBaselineDraft({
      artifact,
      fixtureSource,
      temporaryRoot,
      projectId,
    });
    commandsProven.push("baseline draft from a throwaway local stack");
    timings.baselineDraftMs = Math.round(performance.now() - startedAt);

    console.log(
      JSON.stringify(
        {
          status: "passed",
          fixture: "rehearsal-project",
          installedPackage: `${artifact.name}@${artifact.version}`,
          artifactSha256: artifact.sha256,
          artifactSource: artifact.source,
          validCandidate: validFilename,
          invalidCandidate: invalidFilename,
          migrationFailureRecovery,
          baselineDraft,
          migrationImpact,
          commandsProven,
          timings,
        },
        null,
        2,
      ),
    );
  } finally {
    if (packageInstalled) {
      executeCli({ cwd, args: ["discard"] });
    }
    await removeBaselineArtifactRoot({
      artifactRoot: join(cwd, ".rehearsal"),
    }).catch(() => undefined);
    await rm(temporaryRoot, { recursive: true, force: true });
  }
};

await main();
