/** Own the native child, absolute deadline and private bounded stdin. */
import { spawn } from "node:child_process";
import { monitorSqliteWorkerMemory } from "./sqlite_worker_memory.mjs";
import type { SqliteMemoryFailure } from "./sqlite_worker_memory.mjs";
import { fileURLToPath } from "node:url";
import { runOwnedProcess } from "../../shared/owned_process.mjs";
import { createCleanProcessEnvironment } from "../../shared/process_environment.mjs";
import { isQualifiedSqliteVersion } from "./sqlite_qualification.mjs";
import {
  SQLITE_CONSTRAINT_NAMES,
  SQLITE_MIGRATION_FAILURE_REASONS,
  SQLITE_WORKER_MAXIMUM_INPUT_BYTES,
} from "./sqlite_worker_contract.mjs";
import type {
  SqliteWorkerJob,
  SqliteWorkerRefusal,
  SqliteWorkerResult,
  SqliteHistoryEntry,
} from "./sqlite_worker_contract.mjs";
export type {
  SQLitePrivacyPolicy,
  SqliteWorkerJob,
  SqliteWorkerResult,
  SqliteHistoryEntry,
} from "./sqlite_worker_contract.mjs";
export type SqliteWorkerFailureKind =
  | "memory-observation"
  | "memory-limit"
  | "backend-unavailable"
  | "cleanup-unconfirmed"
  | "cancelled"
  | "deadline"
  | "transport"
  | "output-limit"
  | "operation"
  | "migration"
  | "policy-constraint"
  | "result"
  | "input";
const failureCodes = {
  "memory-observation": "SQLITE_WORKER_MEMORY_OBSERVATION_FAILED",
  "memory-limit": "SQLITE_WORKER_MEMORY_LIMIT",
  "backend-unavailable": "SQLITE_BACKEND_UNAVAILABLE",
  "cleanup-unconfirmed": "SQLITE_WORKER_CLEANUP_UNCONFIRMED",
  cancelled: "SQLITE_WORKER_CANCELLED",
  deadline: "SQLITE_WORKER_DEADLINE",
  transport: "SQLITE_WORKER_TRANSPORT_FAILED",
  "output-limit": "SQLITE_WORKER_OUTPUT_LIMIT",
  operation: "SQLITE_OPERATION_FAILED",
  migration: "SQLITE_MIGRATION_FAILED",
  "policy-constraint": "SQLITE_POLICY_CONSTRAINT",
  result: "SQLITE_WORKER_RESULT_INVALID",
  input: "SQLITE_WORKER_INPUT_INVALID",
} as const;
export class SqliteWorkerFailure extends Error {
  readonly code: string;
  readonly cleanupUnconfirmed: boolean;
  constructor(
    readonly kind: SqliteWorkerFailureKind,
    readonly cancelled = false,
    readonly deadlineExceeded = false,
    /** For `migration` and `policy-constraint`: checked against the job that ran. */
    readonly refusal?: SqliteWorkerRefusal,
  ) {
    super(
      kind === "operation"
        ? "SQLite worker refused or failed; private diagnostics withheld; recovery retained."
        : kind === "migration"
          ? "A SQLite migration statement failed; the transaction was rolled back."
          : kind === "policy-constraint"
            ? "The SQLite privacy policy breaks a constraint in the copied baseline."
            : kind === "cancelled"
              ? "SQLite worker cancelled; recovery retained."
              : kind === "deadline"
                ? "SQLite worker interrupted by its deadline; recovery retained."
                : kind === "input"
                  ? "Invalid SQLite worker deadline or bounded input."
                  : `SQLite worker ${kind}; private diagnostics withheld; recovery retained.`,
    );
    this.name = "SqliteWorkerFailure";
    this.code = failureCodes[kind];
    this.cleanupUnconfirmed = kind === "cleanup-unconfirmed";
  }
}
const MIGRATION_REFUSAL_KEYS =
  "errorCode,filename,line,reason,sha256,sqliteWorkerFailure,statement";
const POLICY_REFUSAL_KEYS = "columns,errorCode,sqliteWorkerFailure,table";
const positiveCount = (value: unknown, maximum: number) =>
  Number.isSafeInteger(value) && Number(value) >= 1 && Number(value) <= maximum;

/** Accept a worker refusal only when every name in it came from this job. */
export const readSqliteWorkerRefusal = (
  job: SqliteWorkerJob,
  stdout: string,
): SqliteWorkerRefusal | undefined => {
  if (stdout.length > 16 * 1024) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  const report = value as Record<string, unknown>;
  const keys = Object.keys(report).sort().join(",");
  if (
    (job.operation === "migrate" || job.operation === "draft") &&
    report.sqliteWorkerFailure === "migration" &&
    keys === MIGRATION_REFUSAL_KEYS &&
    job.migrations.some(
      (migration) =>
        migration.filename === report.filename &&
        migration.sha256 === report.sha256,
    ) &&
    positiveCount(report.statement, 1_000_000) &&
    positiveCount(report.line, 10_000_000) &&
    Number.isSafeInteger(report.errorCode) &&
    Number(report.errorCode) >= 0 &&
    Number(report.errorCode) <= 0xffff &&
    (SQLITE_MIGRATION_FAILURE_REASONS as readonly unknown[]).includes(
      report.reason,
    )
  )
    return report as SqliteWorkerRefusal;
  const rule =
    job.operation === "snapshot"
      ? job.policy.tables.find((table) => table.name === report.table)
      : undefined;
  if (
    rule &&
    report.sqliteWorkerFailure === "policy-constraint" &&
    keys === POLICY_REFUSAL_KEYS &&
    Array.isArray(report.columns) &&
    report.columns.length <= 16 &&
    report.columns.every((column) =>
      rule.columns.some((declared) => declared.name === column),
    ) &&
    typeof report.errorCode === "number" &&
    Object.hasOwn(SQLITE_CONSTRAINT_NAMES, report.errorCode)
  )
    return report as SqliteWorkerRefusal;
  return undefined;
};

const validCell = (cell: unknown) =>
  cell === null ||
  (typeof cell === "number" && Number.isFinite(cell)) ||
  (typeof cell === "string" && cell.length <= 128);
/** A draft preview: at most 256 tables, their column names and up to three short rows. */
const validDraftPreview = (value: object) => {
  const draft = "draft" in value ? value.draft : undefined;
  if (
    typeof draft !== "object" ||
    draft === null ||
    Object.keys(draft).join(",") !== "tables" ||
    !("tables" in draft) ||
    !Array.isArray(draft.tables) ||
    draft.tables.length > 256
  )
    return false;
  return draft.tables.every(
    (table: unknown) =>
      typeof table === "object" &&
      table !== null &&
      Object.keys(table).sort().join(",") ===
        "columns,name,rowCount,rows,seeded" &&
      "seeded" in table &&
      typeof table.seeded === "boolean" &&
      "name" in table &&
      typeof table.name === "string" &&
      table.name.length > 0 &&
      table.name.length <= 512 &&
      "columns" in table &&
      Array.isArray(table.columns) &&
      table.columns.length <= 1024 &&
      table.columns.every(
        (column: unknown) => typeof column === "string" && column.length <= 512,
      ) &&
      "rowCount" in table &&
      Number.isSafeInteger(table.rowCount) &&
      Number(table.rowCount) >= 0 &&
      "rows" in table &&
      Array.isArray(table.rows) &&
      table.rows.length <= 3 &&
      table.rows.every(
        (row: unknown) =>
          Array.isArray(row) &&
          row.length === (table.columns as unknown[]).length &&
          row.every(validCell),
      ),
  );
};

export const runSqliteWorkerJob = async (
  job: SqliteWorkerJob,
  {
    timeoutMs = 120_000,
    signal,
  }: { timeoutMs?: number; signal?: AbortSignal } = {},
  processRunner: typeof runOwnedProcess = runOwnedProcess,
): Promise<SqliteWorkerResult> => {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000)
    throw new SqliteWorkerFailure("input");
  let input: string;
  try {
    input = JSON.stringify(job);
  } catch {
    throw new SqliteWorkerFailure("input");
  }
  if (Buffer.byteLength(input) > SQLITE_WORKER_MAXIMUM_INPUT_BYTES)
    throw new SqliteWorkerFailure("input");
  if (signal?.aborted) throw new SqliteWorkerFailure("cancelled", true);
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (
    major === undefined ||
    minor === undefined ||
    major < 24 ||
    (major === 24 && minor < 12)
  )
    throw new SqliteWorkerFailure("backend-unavailable");
  const controller = new AbortController();
  let deadlineExceeded = false;
  let memoryFailure: SqliteMemoryFailure | undefined;
  let memoryMonitor: ReturnType<typeof monitorSqliteWorkerMemory> | undefined;
  const stopSampling = () => {
    void memoryMonitor?.stop();
  };
  controller.signal.addEventListener("abort", stopSampling, { once: true });
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const timer = setTimeout(() => {
    deadlineExceeded = true;
    abort();
  }, timeoutMs);
  try {
    const failure = (kind: SqliteWorkerFailureKind) =>
      new SqliteWorkerFailure(kind, signal?.aborted === true, deadlineExceeded);
    const interrupted = () =>
      failure(signal?.aborted ? "cancelled" : "deadline");
    const result = await processRunner({
      spawnImplementation: ((...args: Parameters<typeof spawn>) => {
        const child = spawn(...args);
        memoryMonitor = monitorSqliteWorkerMemory(child, (kind) => {
          if (kind === "cleanup-unconfirmed") memoryFailure = kind;
          else memoryFailure ??= kind;
          controller.abort();
        });
        return child;
      }) as typeof spawn,
      command: process.execPath,
      args: [
        "--max-old-space-size=128",
        "--disable-warning=ExperimentalWarning",
        fileURLToPath(new URL("./sqlite_worker.mjs", import.meta.url)),
      ],
      cwd: process.cwd(),
      env: createCleanProcessEnvironment({
        overrides:
          process.env.ELECTRON_RUN_AS_NODE === "1"
            ? { ELECTRON_RUN_AS_NODE: "1" }
            : {},
      }),
      input,
      stdin: "ignore",
      signal: controller.signal,
      cancellationGraceMs: 1_000,
      closeTimeoutMilliseconds: 1_000,
      maxOutputBytes: 512 * 1024,
    }).catch((error: unknown) => {
      if (error instanceof AggregateError) throw failure("cleanup-unconfirmed");
      if (
        error instanceof Error &&
        error.message === "Owned process output exceeded the safe byte limit."
      )
        throw failure("output-limit");
      // An arbitrary rejection carries no closure receipt; retain uncertainty.
      throw failure("cleanup-unconfirmed");
    });
    await memoryMonitor?.stop();
    if (result.error instanceof AggregateError)
      throw failure("cleanup-unconfirmed");
    if (memoryFailure) throw failure(memoryFailure);
    if (controller.signal.aborted || signal?.aborted) throw interrupted();
    if (result.error || result.signal) throw failure("transport");
    if (
      result.status === 1 &&
      result.stderrByteCount === 0 &&
      result.stdout === '{"sqliteWorkerFailure":"backend-unavailable"}'
    )
      throw failure("backend-unavailable");
    if (
      result.status === 1 &&
      result.stderrByteCount === 0 &&
      result.stdout === '{"sqliteWorkerFailure":"memory-limit"}'
    )
      throw failure("memory-limit");
    const refusal =
      result.status === 1 && result.stderrByteCount === 0
        ? readSqliteWorkerRefusal(job, result.stdout)
        : undefined;
    if (refusal)
      throw new SqliteWorkerFailure(
        refusal.sqliteWorkerFailure,
        false,
        false,
        refusal,
      );
    if (
      result.error ||
      result.status !== 0 ||
      result.signal ||
      result.stderrByteCount
    )
      throw failure("operation");
    let value: unknown;
    try {
      value = JSON.parse(result.stdout);
    } catch {
      throw failure("result");
    }
    const format = "migrationFormat" in job ? job.migrationFormat : undefined;
    if (
      typeof value !== "object" ||
      value === null ||
      Object.keys(value).sort().join(",") !==
        `${job.operation === "draft" ? "draft," : ""}history,rowCount,schemaSha256,sqliteVersion,tableCount${format ? ",toolHistory" : ""}` ||
      !("sqliteVersion" in value) ||
      !isQualifiedSqliteVersion(value.sqliteVersion) ||
      !("tableCount" in value) ||
      !Number.isSafeInteger(value.tableCount) ||
      Number(value.tableCount) < 0 ||
      Number(value.tableCount) > 256 ||
      !("rowCount" in value) ||
      !Number.isSafeInteger(value.rowCount) ||
      Number(value.rowCount) < 0 ||
      Number(value.rowCount) > 100_000 ||
      !("schemaSha256" in value) ||
      typeof value.schemaSha256 !== "string" ||
      !/^[a-f0-9]{64}$/u.test(value.schemaSha256)
    )
      throw failure("result");
    if (
      !("history" in value) ||
      !Array.isArray(value.history) ||
      value.history.length > 1000 ||
      value.history.some(
        (entry: unknown) =>
          typeof entry !== "object" ||
          entry === null ||
          Object.keys(entry).sort().join(",") !== "filename,sha256" ||
          !("filename" in entry) ||
          typeof entry.filename !== "string" ||
          !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,250}\.sql$/u.test(entry.filename) ||
          !("sha256" in entry) ||
          typeof entry.sha256 !== "string" ||
          !/^[a-f0-9]{64}$/u.test(entry.sha256),
      )
    )
      throw failure("result");
    if (
      new Set(value.history.map((entry: SqliteHistoryEntry) => entry.filename))
        .size !== value.history.length
    )
      throw failure("result");
    if (job.operation === "draft" && !validDraftPreview(value))
      throw failure("result");
    // Versions only; the parent compares them and never prints them.
    if (
      format &&
      (!("toolHistory" in value) ||
        !Array.isArray(value.toolHistory) ||
        value.toolHistory.length > 1001 ||
        value.toolHistory.some(
          (version: unknown) =>
            typeof version !== "string" || version.length > 128,
        ))
    )
      throw failure("result");
    return value as SqliteWorkerResult;
  } finally {
    await memoryMonitor?.stop();
    controller.signal.removeEventListener("abort", stopSampling);
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    if (memoryFailure === "cleanup-unconfirmed")
      throw new SqliteWorkerFailure(
        "cleanup-unconfirmed",
        signal?.aborted === true,
        deadlineExceeded,
      );
  }
};
