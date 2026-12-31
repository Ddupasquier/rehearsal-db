/** Public, privacy-safe runtime status shared by runtime drivers and the CLI. */

import { isLoopbackUrl } from "../../shared/process_environment.mjs";
import {
  isMysqlFamilyTarget,
  runtimeTargetLabel,
} from "../../targets/target.mjs";
import type { RehearsalRuntimeTargetId } from "../../targets/target.mjs";

export const RUNTIME_STATUS_SCHEMA_VERSION = 1 as const;

export type RuntimeState = "running" | "stopped" | "unavailable" | "unhealthy";

export type RuntimeStateReason =
  | "container_engine_unavailable"
  | "sqlite_backend_unavailable"
  | "runtime_not_running"
  | "health_check_failed";

export interface RuntimeStatusSnapshot {
  readonly schemaVersion: typeof RUNTIME_STATUS_SCHEMA_VERSION | 2;
  readonly state: RuntimeState;
  readonly reason: RuntimeStateReason | null;
  readonly runtimeTarget: RehearsalRuntimeTargetId;
  readonly projectId: string;
  /** Whether a current, verified runtime receipt exists for the active baseline. */
  readonly verifiedRuntimeAvailable: boolean;
  /**
   * Whether a migration tool's failed or interrupted run kept its volume and
   * failure receipt for review. Core refuses the sandbox until it is reset, so
   * it is never verified meanwhile.
   */
  readonly migrationFailureKept: boolean;
  readonly endpoint:
    | Readonly<{ kind: "http"; url: string }>
    | Readonly<{
        kind: "postgresql" | "mysql";
        host: "127.0.0.1" | "localhost" | "::1";
        port: number;
        database: string;
      }>
    | Readonly<{ kind: "embedded-file"; bindingSha256: string }>
    | null;
  readonly baselineGenerationId: string;
  readonly candidateSha256: string;
  readonly candidates: readonly string[];
}

const STATES = new Set<RuntimeState>([
  "running",
  "stopped",
  "unavailable",
  "unhealthy",
]);
const REASONS = new Set<RuntimeStateReason>([
  "container_engine_unavailable",
  "sqlite_backend_unavailable",
  "runtime_not_running",
  "health_check_failed",
]);
const TARGETS = new Set<RehearsalRuntimeTargetId>([
  "supabase",
  "postgresql",
  "sqlite",
  "mysql",
  "mariadb",
]);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const requiredString = (
  record: Record<string, unknown>,
  key: string,
): string => {
  const value = record[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Runtime status ${key} must be a non-empty string.`);
  }
  return value;
};

const parseEndpoint = (value: unknown): RuntimeStatusSnapshot["endpoint"] => {
  if (value === null) return null;
  if (!isRecord(value)) {
    throw new Error("Runtime status endpoint must be an object or null.");
  }
  if (value.kind === "http") {
    const url = requiredString(value, "url");
    if (!isLoopbackUrl(url)) {
      throw new Error("Runtime status refused a non-loopback HTTP endpoint.");
    }
    return { kind: "http", url };
  }
  if (value.kind === "postgresql" || value.kind === "mysql") {
    const engine = value.kind === "mysql" ? "MySQL" : "PostgreSQL";
    const host = requiredString(value, "host");
    const database = requiredString(value, "database");
    const port = value.port;
    if (!LOOPBACK_HOSTS.has(host)) {
      throw new Error(`Runtime status refused a non-loopback ${engine} host.`);
    }
    if (!Number.isInteger(port) || Number(port) < 1 || Number(port) > 65_535) {
      throw new Error(`Runtime status ${engine} port is invalid.`);
    }
    return {
      kind: value.kind,
      host: host as "127.0.0.1" | "localhost" | "::1",
      port: Number(port),
      database,
    };
  }
  if (
    value.kind === "embedded-file" &&
    typeof value.bindingSha256 === "string" &&
    SHA256_PATTERN.test(value.bindingSha256)
  )
    return { kind: "embedded-file", bindingSha256: value.bindingSha256 };
  throw new Error("Runtime status endpoint kind is unsupported.");
};

export const parseRuntimeStatusSnapshot = (
  value: unknown,
): RuntimeStatusSnapshot => {
  if (!isRecord(value)) throw new Error("Runtime status must be an object.");
  if (
    value.runtimeTarget === "sqlite"
      ? value.schemaVersion !== 2
      : value.schemaVersion !== RUNTIME_STATUS_SCHEMA_VERSION
  ) {
    throw new Error("Runtime status schema version is unsupported.");
  }
  if (
    typeof value.state !== "string" ||
    !STATES.has(value.state as RuntimeState)
  ) {
    throw new Error("Runtime status state is unsupported.");
  }
  if (
    value.reason !== null &&
    (typeof value.reason !== "string" ||
      !REASONS.has(value.reason as RuntimeStateReason))
  ) {
    throw new Error("Runtime status reason is unsupported.");
  }
  if (
    typeof value.runtimeTarget !== "string" ||
    !TARGETS.has(value.runtimeTarget as RehearsalRuntimeTargetId)
  ) {
    throw new Error("Runtime status target is unsupported.");
  }
  if (typeof value.verifiedRuntimeAvailable !== "boolean") {
    throw new Error(
      "Runtime status verifiedRuntimeAvailable must be a boolean.",
    );
  }
  if (typeof value.migrationFailureKept !== "boolean") {
    throw new Error("Runtime status migrationFailureKept must be a boolean.");
  }
  if (value.migrationFailureKept && value.verifiedRuntimeAvailable) {
    throw new Error(
      "A runtime that keeps a failed migration cannot be reported as verified.",
    );
  }
  const candidateSha256 = requiredString(value, "candidateSha256");
  if (!SHA256_PATTERN.test(candidateSha256)) {
    throw new Error("Runtime status candidate digest is invalid.");
  }
  if (
    !Array.isArray(value.candidates) ||
    !value.candidates.every(
      (candidate) => typeof candidate === "string" && candidate.length > 0,
    )
  ) {
    throw new Error("Runtime status candidates must be non-empty strings.");
  }
  const endpoint = parseEndpoint(value.endpoint);
  const expectedReason: RuntimeStateReason | null =
    value.state === "running"
      ? null
      : value.state === "stopped"
        ? "runtime_not_running"
        : value.state === "unavailable"
          ? value.runtimeTarget === "sqlite"
            ? "sqlite_backend_unavailable"
            : "container_engine_unavailable"
          : "health_check_failed";
  if (value.reason !== expectedReason) {
    throw new Error("Runtime status reason does not match its state.");
  }
  if (value.state === "running" && endpoint === null) {
    throw new Error(
      "A running runtime status must include its local endpoint.",
    );
  }
  if (value.state !== "running" && endpoint !== null) {
    throw new Error("Only a running runtime status may include an endpoint.");
  }
  if (
    endpoint !== null &&
    ((value.runtimeTarget === "supabase" && endpoint.kind !== "http") ||
      (value.runtimeTarget === "postgresql" &&
        endpoint.kind !== "postgresql") ||
      (isMysqlFamilyTarget(value.runtimeTarget) && endpoint.kind !== "mysql") ||
      (value.runtimeTarget === "sqlite" && endpoint.kind !== "embedded-file"))
  ) {
    throw new Error("Runtime status endpoint does not match its target.");
  }
  return Object.freeze({
    schemaVersion: value.schemaVersion as 1 | 2,
    state: value.state as RuntimeState,
    reason: value.reason as RuntimeStateReason | null,
    runtimeTarget: value.runtimeTarget as RehearsalRuntimeTargetId,
    projectId: requiredString(value, "projectId"),
    verifiedRuntimeAvailable: value.verifiedRuntimeAvailable,
    migrationFailureKept: value.migrationFailureKept,
    endpoint,
    baselineGenerationId: requiredString(value, "baselineGenerationId"),
    candidateSha256,
    candidates: Object.freeze([...value.candidates] as string[]),
  });
};

// `start`, `verify` and `migrate` refuse a sandbox that keeps a failed
// migration, so the text says that only a reset clears it.
const receiptLines = (status: RuntimeStatusSnapshot): string[] => [
  `Verified runtime receipt: ${status.verifiedRuntimeAvailable ? "available" : "not available"}`,
  ...(status.migrationFailureKept
    ? [
        "A failed or interrupted migration is kept for review. Run rehearsal reset before you use this sandbox again.",
      ]
    : []),
];

/**
 * The SQLite availability caveat answers "is it running?", so only `status` prints it;
 * other actions print the same block after their work without repeating it.
 */
export const renderRuntimeStatusSnapshot = (
  status: RuntimeStatusSnapshot,
  { availabilityNote = true }: { readonly availabilityNote?: boolean } = {},
): string => {
  if (status.runtimeTarget === "sqlite")
    return [
      `Local Rehearsal SQLite: ${status.state === "running" ? "owned file available" : status.state}`,
      ...(availabilityNote
        ? [
            "File availability is not a database daemon or a count of application connections.",
          ]
        : []),
      ...receiptLines(status),
      `Active sanitized baseline: ${status.baselineGenerationId}`,
      `Candidate migrations (${status.candidateSha256}): ${status.candidates.join(", ") || "none"}`,
    ].join("\n");
  const label = runtimeTargetLabel(status.runtimeTarget);
  const location =
    status.endpoint?.kind === "http"
      ? status.endpoint.url
      : status.endpoint?.kind === "postgresql" ||
          status.endpoint?.kind === "mysql"
        ? `${status.endpoint.host}:${status.endpoint.port}`
        : null;
  const state =
    status.state === "running" && location
      ? `running ${status.runtimeTarget === "supabase" ? "at" : "on"} ${location}`
      : status.state === "unavailable"
        ? "unavailable (the container engine is not available)"
        : status.state === "unhealthy"
          ? "unhealthy (the runtime health check did not pass)"
          : "stopped";
  return [
    `Local Rehearsal ${label}: ${state}`,
    ...receiptLines(status),
    `Active sanitized baseline: ${status.baselineGenerationId}`,
    `Candidate migrations (${status.candidateSha256}): ${status.candidates.join(", ") || "none"}`,
  ].join("\n");
};

export const emitRuntimeStatusSnapshot = ({
  status,
  structured,
  action,
}: {
  status: RuntimeStatusSnapshot;
  structured: boolean;
  /** The manager action that produced the snapshot; omitted means `status`. */
  action?: string;
}): void => {
  console.log(
    structured
      ? JSON.stringify(status)
      : renderRuntimeStatusSnapshot(status, {
          availabilityNote: action === undefined || action === "status",
        }),
  );
};
