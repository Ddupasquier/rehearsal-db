/** Closed, versioned outcome summary for run, verify and reset; never data values or raw output. */
import {
  REHEARSAL_EXIT_CODES,
  REHEARSAL_VERSION,
  type RehearsalErrorCategory,
} from "../../shared/diagnostics.mjs";
import { formatDuration } from "../presentation/terminal.mjs";
import { MIGRATION_FAILURE_NO_RETRY_NOTE } from "../../runtime/migrations/migration_failure.mjs";

export const RUN_RESULT_SCHEMA_VERSION = 1;
export const RUN_RESULT_COMMANDS = Object.freeze([
  "run",
  "verify",
  "reset",
] as const);
export type RunResultCommand = (typeof RUN_RESULT_COMMANDS)[number];
export type RunResultOutcome = "passed" | "failed" | "cancelled";
export type RunResultProofKind =
  "preparation" | "dependent" | "application" | "http";

export interface RunResultMigration {
  readonly target: string;
  readonly filename: string;
  readonly sha256: string;
}

export interface RunResultProof {
  readonly kind: RunResultProofKind;
  readonly target: string;
  readonly command: string;
  readonly outcome: "passed" | "failed";
  readonly exitCode: number | null;
}

/**
 * The file a failed run stopped on. `position` counts from 1 within its target's
 * `migrations`; `statement` and `line` are what the provider reported. Results saved
 * before these fields existed keep only `filename` and `sha256`.
 */
export type RunResultFailedMigration =
  | Readonly<{
      target: string;
      filename: string;
      sha256: string;
      position: number | null;
      statement: number | null;
      line: number | null;
    }>
  | Readonly<{ filename: string; sha256: string }>;

export interface RunResultFailure {
  readonly category: RehearsalErrorCategory;
  readonly code: string;
  readonly exitCode: number;
  readonly diagnosticId: string;
  readonly message: string;
  readonly suggestions: readonly string[];
  readonly migration: RunResultFailedMigration | null;
}

export interface RunResult {
  readonly schemaVersion: typeof RUN_RESULT_SCHEMA_VERSION;
  readonly rehearsalVersion: string;
  readonly resultId: string;
  readonly command: RunResultCommand;
  readonly outcome: RunResultOutcome;
  readonly line: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly durationMs: number;
  readonly runtimeDurationMs: number | null;
  readonly operationId: string | null;
  readonly targets: readonly string[];
  readonly candidateSha256: string | null;
  readonly migrations: readonly RunResultMigration[];
  readonly proofs: readonly RunResultProof[];
  readonly failure: RunResultFailure | null;
}

export type RunResultInput = Omit<
  RunResult,
  "schemaVersion" | "rehearsalVersion" | "line"
>;

export const isRunResultCommand = (
  command: string,
): command is RunResultCommand =>
  (RUN_RESULT_COMMANDS as readonly string[]).includes(command);

const CATEGORY_LABELS: Readonly<Record<RehearsalErrorCategory, string>> = {
  success: "success",
  configuration_invalid: "invalid configuration",
  unsafe_environment: "unsafe environment",
  baseline_invalid: "invalid baseline",
  baseline_checksum_mismatch: "baseline checksum mismatch",
  migration_candidate_failure: "candidate migration failure",
  migration_verification_failure: "migration verification failure",
  application_proof_failure: "application proof failure",
  runtime_dependency_failure: "runtime dependency failure",
  internal_failure: "internal failure",
  operation_in_progress: "another operation in progress",
  operation_cancelled: "cancelled",
};

const PROOF_LABELS: Readonly<Record<RunResultProofKind, string>> = {
  preparation: "Preparation",
  dependent: "Dependent proof",
  application: "Proof",
  http: "HTTP proof",
};

const count = (value: number, noun: string): string =>
  `${value} ${noun}${value === 1 ? "" : "s"}`;

/** "x.sql at statement 1"; older results name only the file. */
export const failedMigrationLocation = (
  migration: RunResultFailedMigration,
): string =>
  !("target" in migration)
    ? migration.filename
    : migration.statement !== null
      ? `${migration.filename} at statement ${migration.statement}`
      : migration.line !== null
        ? `${migration.filename} at line ${migration.line}`
        : migration.filename;

/** "x.sql at statement 1 (migration 14 of 14 for primary)"; older results name only the file. */
export const describeFailedMigration = (
  migration: RunResultFailedMigration,
  migrations: readonly RunResultMigration[],
): string => {
  if (!("target" in migration)) return migration.filename;
  const total = migrations.filter(
    ({ target }) => target === migration.target,
  ).length;
  return `${failedMigrationLocation(migration)} (${
    migration.position === null
      ? `for ${migration.target}`
      : `migration ${migration.position} of ${total} for ${migration.target}`
  })`;
};

/** The plain final line. `saved` names the summary file or why it could not be written. */
export const renderRunResultLine = (
  result: Pick<
    RunResult,
    "command" | "outcome" | "durationMs" | "migrations" | "proofs" | "failure"
  >,
  saved: Readonly<{ location: string } | { notSaved: string }>,
): string => {
  const unsaved = "notSaved" in saved ? saved.notSaved : null;
  if (result.outcome === "passed") {
    const proofs = result.proofs.filter(({ kind }) => kind !== "preparation");
    const subject =
      result.command === "run"
        ? `Rehearsed ${count(result.migrations.length, "migration")} · ${
            proofs.length === 1
              ? `proof passed (${proofs[0]!.command})`
              : `${count(proofs.length, "proof")} passed`
          }`
        : result.command === "verify"
          ? "Verification passed"
          : "Baseline restored and verified";
    return `✓ ${subject} · ${formatDuration(result.durationMs)}${
      unsaved === null ? "" : ` · result not saved (${unsaved})`
    }`;
  }
  const failedProof = result.proofs.find(({ outcome }) => outcome === "failed");
  const subject =
    result.outcome === "cancelled"
      ? `Rehearsal ${result.command} was cancelled`
      : result.failure?.migration
        ? `${result.failure.migration.filename} failed`
        : failedProof
          ? `${PROOF_LABELS[failedProof.kind]} failed (${failedProof.command}${
              failedProof.exitCode === null
                ? ""
                : `, exit ${failedProof.exitCode}`
            })`
          : result.failure?.code === "APPLICATION_READINESS_TIMEOUT"
            ? "Application did not become ready"
            : result.failure?.code === "APPLICATION_EXITED_BEFORE_READY"
              ? "Application exited before it was ready"
              : `Rehearsal ${result.command} failed (${
                  CATEGORY_LABELS[
                    result.failure?.category ?? "internal_failure"
                  ]
                })`;
  return `✗ ${subject} · ${
    unsaved === null
      ? `details in ${(saved as { location: string }).location}`
      : `result not saved (${unsaved})`
  }`;
};

export const createRunResult = (
  input: RunResultInput,
  saved: Parameters<typeof renderRunResultLine>[1],
): RunResult =>
  parseRunResult({
    schemaVersion: RUN_RESULT_SCHEMA_VERSION,
    rehearsalVersion: REHEARSAL_VERSION,
    ...input,
    line: renderRunResultLine(input, saved),
  });

/** Human report for `rehearsal result`; `--json` returns the same closed summary. */
export const renderRunResultReport = ({
  path,
  result,
}: {
  readonly path: string | null;
  readonly result: RunResult | null;
}): string => {
  if (!result)
    return "No saved Rehearsal result yet. Run rehearsal run, verify or reset to create one.";
  const several = result.targets.length > 1;
  return [
    "LAST REHEARSAL RESULT — READ ONLY",
    result.line,
    `Command: ${result.command} · finished ${result.finishedAt}`,
    result.migrations.length
      ? `Migrations: ${result.migrations
          .map(({ target, filename }) =>
            several ? `${target}: ${filename}` : filename,
          )
          .join(", ")}`
      : null,
    ...result.proofs.map(
      (proof) =>
        `${PROOF_LABELS[proof.kind]} ${proof.outcome}: ${proof.command}${
          proof.exitCode === null ? "" : ` (exit ${proof.exitCode})`
        }`,
    ),
    result.failure
      ? `Failure: ${result.failure.code} (${CATEGORY_LABELS[result.failure.category]}) · diagnostic ${result.failure.diagnosticId}`
      : null,
    result.failure?.migration
      ? `Failed migration: ${describeFailedMigration(result.failure.migration, result.migrations)}`
      : null,
    result.failure?.message ?? null,
    ...(result.failure?.suggestions ?? []).map((value) =>
      value === MIGRATION_FAILURE_NO_RETRY_NOTE
        ? `Note: ${value}`
        : `Try: ${value}`,
    ),
    path ? `Saved: ${path}` : null,
  ]
    .filter((entry) => entry !== null)
    .join("\n");
};

const fail = (field: string): never => {
  throw new Error(`The Rehearsal run result is invalid: ${field}.`);
};
const record = (value: unknown, field: string): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : fail(field);
const closed = (
  value: Record<string, unknown>,
  keys: readonly string[],
  field: string,
): void => {
  if (
    Object.keys(value).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(value, key))
  )
    fail(field);
};
const text = (value: unknown, field: string, maximum = 512): string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= maximum &&
  !/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(value)
    ? value
    : fail(field);
const nullable = <Value,>(
  value: unknown,
  parse: (entry: unknown) => Value,
): Value | null => (value === null ? null : parse(value));
const integer = (value: unknown, field: string): number =>
  Number.isSafeInteger(value) && (value as number) >= 0
    ? (value as number)
    : fail(field);
const ordinal = (value: unknown, field: string): number | null =>
  value === null
    ? null
    : Number.isSafeInteger(value) &&
        (value as number) >= 1 &&
        (value as number) <= 1_000_000
      ? (value as number)
      : fail(field);
const timestamp = (value: unknown, field: string): string =>
  typeof value === "string" &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(value) &&
  !Number.isNaN(Date.parse(value))
    ? value
    : fail(field);
const sha256 = (value: unknown, field: string): string =>
  typeof value === "string" && /^[a-f0-9]{64}$/u.test(value)
    ? value
    : fail(field);
const oneOf = <Value extends string>(
  value: unknown,
  values: readonly Value[],
  field: string,
): Value => (values.includes(value as Value) ? (value as Value) : fail(field));
const list = <Value,>(
  value: unknown,
  parse: (entry: unknown) => Value,
  field: string,
  maximum = 256,
): readonly Value[] =>
  Array.isArray(value) && value.length <= maximum
    ? Object.freeze(value.map(parse))
    : fail(field);

const parseMigration = (value: unknown): RunResultMigration => {
  const entry = record(value, "migrations");
  closed(entry, ["target", "filename", "sha256"], "migrations");
  return Object.freeze({
    target: text(entry.target, "migrations.target", 64),
    filename: text(entry.filename, "migrations.filename", 255),
    sha256: sha256(entry.sha256, "migrations.sha256"),
  });
};

const parseProof = (value: unknown): RunResultProof => {
  const entry = record(value, "proofs");
  closed(entry, ["kind", "target", "command", "outcome", "exitCode"], "proofs");
  return Object.freeze({
    kind: oneOf(
      entry.kind,
      ["preparation", "dependent", "application", "http"],
      "proofs.kind",
    ),
    target: text(entry.target, "proofs.target", 64),
    command: text(entry.command, "proofs.command", 1024),
    outcome: oneOf(entry.outcome, ["passed", "failed"], "proofs.outcome"),
    exitCode: nullable(entry.exitCode, (code) =>
      Number.isSafeInteger(code) ? (code as number) : fail("proofs.exitCode"),
    ),
  });
};

const parseFailedMigration = (value: unknown): RunResultFailedMigration => {
  const source = record(value, "failure.migration");
  const file = {
    filename: text(source.filename, "failure.migration.filename", 255),
    sha256: sha256(source.sha256, "failure.migration.sha256"),
  };
  if (Object.keys(source).length === 2) {
    closed(source, ["filename", "sha256"], "failure.migration");
    return Object.freeze(file);
  }
  closed(
    source,
    ["target", "filename", "sha256", "position", "statement", "line"],
    "failure.migration",
  );
  return Object.freeze({
    target: text(source.target, "failure.migration.target", 64),
    ...file,
    position: ordinal(source.position, "failure.migration.position"),
    statement: ordinal(source.statement, "failure.migration.statement"),
    line: ordinal(source.line, "failure.migration.line"),
  });
};

const parseFailure = (value: unknown): RunResultFailure => {
  const entry = record(value, "failure");
  closed(
    entry,
    [
      "category",
      "code",
      "exitCode",
      "diagnosticId",
      "message",
      "suggestions",
      "migration",
    ],
    "failure",
  );
  const category = oneOf(
    entry.category,
    Object.keys(REHEARSAL_EXIT_CODES) as RehearsalErrorCategory[],
    "failure.category",
  );
  if (entry.exitCode !== REHEARSAL_EXIT_CODES[category])
    fail("failure.exitCode");
  return Object.freeze({
    category,
    code: text(entry.code, "failure.code", 128),
    exitCode: REHEARSAL_EXIT_CODES[category],
    diagnosticId: /^[a-f0-9]{12}$/u.test(String(entry.diagnosticId))
      ? String(entry.diagnosticId)
      : fail("failure.diagnosticId"),
    message: text(entry.message, "failure.message", 1024),
    suggestions: list(
      entry.suggestions,
      (suggestion) => text(suggestion, "failure.suggestions", 1024),
      "failure.suggestions",
      8,
    ),
    migration: nullable(entry.migration, parseFailedMigration),
  });
};

/** Strictly validate a stored or newly built summary; unknown fields are refused. */
export const parseRunResult = (value: unknown): RunResult => {
  const result = record(value, "summary");
  closed(
    result,
    [
      "schemaVersion",
      "rehearsalVersion",
      "resultId",
      "command",
      "outcome",
      "line",
      "startedAt",
      "finishedAt",
      "durationMs",
      "runtimeDurationMs",
      "operationId",
      "targets",
      "candidateSha256",
      "migrations",
      "proofs",
      "failure",
    ],
    "fields",
  );
  if (result.schemaVersion !== RUN_RESULT_SCHEMA_VERSION) fail("schemaVersion");
  const command = oneOf(result.command, RUN_RESULT_COMMANDS, "command");
  const outcome = oneOf(
    result.outcome,
    ["passed", "failed", "cancelled"],
    "outcome",
  );
  const failure = nullable(result.failure, parseFailure);
  if ((outcome === "passed") !== (failure === null)) fail("failure");
  const resultId = text(result.resultId, "resultId", 64);
  if (
    !new RegExp(`^\\d{8}T\\d{6}Z-${command}-[a-f0-9]{8}$`, "u").test(resultId)
  )
    fail("resultId");
  return Object.freeze({
    schemaVersion: RUN_RESULT_SCHEMA_VERSION,
    rehearsalVersion: text(result.rehearsalVersion, "rehearsalVersion", 64),
    resultId,
    command,
    outcome,
    line: /\n/u.test(String(result.line))
      ? fail("line")
      : text(result.line, "line", 1024),
    startedAt: timestamp(result.startedAt, "startedAt"),
    finishedAt: timestamp(result.finishedAt, "finishedAt"),
    durationMs: integer(result.durationMs, "durationMs"),
    runtimeDurationMs: nullable(result.runtimeDurationMs, (duration) =>
      integer(duration, "runtimeDurationMs"),
    ),
    operationId: nullable(result.operationId, (id) =>
      text(id, "operationId", 64),
    ),
    targets: list(
      result.targets,
      (target) => text(target, "targets", 64),
      "targets",
      32,
    ),
    candidateSha256: nullable(result.candidateSha256, (digest) =>
      sha256(digest, "candidateSha256"),
    ),
    migrations: list(result.migrations, parseMigration, "migrations", 1024),
    proofs: list(result.proofs, parseProof, "proofs", 64),
    failure,
  });
};
