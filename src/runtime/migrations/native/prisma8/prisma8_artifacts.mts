/** Read-only integrity review of compiled Prisma 8 JSON; never executes an operation. */
import { createHash } from "node:crypto";

export const PRISMA8_ARTIFACT_LIMITS = Object.freeze({
  maximumManifestBytes: 64 * 1024,
  maximumOperationsBytes: 8 * 1024 * 1024,
  maximumOperations: 10000,
  maximumDepth: 64,
  maximumNodes: 100000,
});

const limitations = Object.freeze([
  "Integrity and shallow operation structure only; SQL semantics and execution safety are not validated.",
  "Contract snapshots, migration graph routing, database state and runtime compatibility are not verified.",
  "No project code, configuration, SQL or database operation was executed.",
]);
const operationClasses = [
  "additive",
  "widening",
  "destructive",
  "data",
] as const;
type OperationClass = (typeof operationClasses)[number];
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const refused = () =>
  new Error(
    "Prisma 8 compiled migration integrity review refused; no project code or database operation was executed.",
  );
const record = (value: Json): value is { [key: string]: Json } =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const hashPattern = /^[a-f0-9]{64}$/u;
const boundedString = (
  value: Json | undefined,
  maximum: number,
): value is string => typeof value === "string" && value.length <= maximum;
const invariant = (value: Json | undefined): value is string =>
  boundedString(value, 1024) &&
  value.length > 0 &&
  !/[\p{Cc}\p{White_Space}]/u.test(value);
const keysEqual = (value: { [key: string]: Json }, keys: readonly string[]) =>
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key));

export function parsePrisma8ArtifactJson(
  bytes: Uint8Array,
  maximum: number,
): Json {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength === 0 ||
    bytes.byteLength > maximum
  )
    throw refused();
  const value: Json = JSON.parse(
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
  );
  const pending: { value: Json; depth: number }[] = [{ value, depth: 0 }];
  let visited = 0;
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (
      ++visited > PRISMA8_ARTIFACT_LIMITS.maximumNodes ||
      current.depth > PRISMA8_ARTIFACT_LIMITS.maximumDepth
    )
      throw refused();
    if (typeof current.value === "number" && !Number.isFinite(current.value))
      throw refused();
    if (current.value !== null && typeof current.value === "object")
      for (const child of Object.values(current.value)) {
        if (pending.length + visited >= PRISMA8_ARTIFACT_LIMITS.maximumNodes)
          throw refused();
        pending.push({ value: child, depth: current.depth + 1 });
      }
  }
  return value;
}

/** Match the pinned upstream JSON canonicalization, including JS integer-key ordering. */
function ordered(value: Json): Json {
  if (Array.isArray(value)) return value.map(ordered);
  if (!record(value)) return value;
  const output = Object.create(null) as { [key: string]: Json };
  for (const key of Object.keys(value).sort())
    output[key] = ordered(value[key]!);
  return output;
}
const canonical = (value: Json) => JSON.stringify(ordered(value));
const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

function checkOperations(value: Json): {
  counts: Record<OperationClass, number>;
  invariants: string[];
  count: number;
} {
  if (
    !Array.isArray(value) ||
    value.length > PRISMA8_ARTIFACT_LIMITS.maximumOperations
  )
    throw refused();
  const counts: Record<OperationClass, number> = {
    additive: 0,
    widening: 0,
    destructive: 0,
    data: 0,
  };
  const invariants = new Set<string>();
  for (const operation of value) {
    if (
      !record(operation) ||
      !boundedString(operation.id, 1024) ||
      !boundedString(operation.label, 4096) ||
      !operationClasses.includes(operation.operationClass as OperationClass)
    )
      throw refused();
    counts[operation.operationClass as OperationClass] += 1;
    if (Object.hasOwn(operation, "invariantId")) {
      if (
        !invariant(operation.invariantId) ||
        invariants.has(operation.invariantId)
      )
        throw refused();
      invariants.add(operation.invariantId);
    }
    for (const phase of ["precheck", "postcheck"]) {
      if (!Object.hasOwn(operation, phase)) continue;
      const checks = operation[phase];
      if (!Array.isArray(checks)) throw refused();
      for (const check of checks) {
        if (!record(check)) throw refused();
        if (
          Object.hasOwn(check, "object") &&
          (!boundedString(check.object, 4096) || check.object.length === 0)
        )
          throw refused();
        if (!Object.hasOwn(check, "expectation")) continue;
        const expectation = check.expectation!;
        if (
          !record(expectation) ||
          !keysEqual(expectation, ["expects", "object"]) ||
          !["absent", "present"].includes(expectation.expects as string) ||
          !boundedString(expectation.object, 4096) ||
          expectation.object.length === 0
        )
          throw refused();
      }
    }
  }
  return { counts, invariants: [...invariants].sort(), count: value.length };
}

export interface Prisma8MigrationReview {
  readonly schemaVersion: 1;
  readonly ormVersion: "8.0.0-rc.25";
  readonly from: string | null;
  readonly to: string;
  readonly migrationHash: string;
  readonly operationCount: number;
  readonly operationClasses: Readonly<Record<OperationClass, number>>;
  readonly limitations: readonly string[];
}

/**
 * The hash algorithm follows prisma/orm v8.0.0-rc.25 migration/src/hash.ts:
 * separately hash canonical metadata (without migrationHash) and operations,
 * then hash the canonical array of those two digests. This is not a file checksum.
 */
export function inspectPrisma8Migration({
  manifestBytes,
  operationsBytes,
}: {
  manifestBytes: Uint8Array;
  operationsBytes: Uint8Array;
}): Prisma8MigrationReview {
  try {
    const metadata = parsePrisma8ArtifactJson(
      manifestBytes,
      PRISMA8_ARTIFACT_LIMITS.maximumManifestBytes,
    );
    const operations = parsePrisma8ArtifactJson(
      operationsBytes,
      PRISMA8_ARTIFACT_LIMITS.maximumOperationsBytes,
    );
    if (
      !record(metadata) ||
      !keysEqual(metadata, [
        "from",
        "to",
        "migrationHash",
        "providedInvariants",
        "createdAt",
      ])
    )
      throw refused();
    if (
      (metadata.from !== null &&
        (typeof metadata.from !== "string" ||
          !hashPattern.test(metadata.from))) ||
      typeof metadata.to !== "string" ||
      !hashPattern.test(metadata.to) ||
      typeof metadata.migrationHash !== "string" ||
      !hashPattern.test(metadata.migrationHash)
    )
      throw refused();
    if (
      !boundedString(metadata.createdAt, 24) ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(
        metadata.createdAt,
      ) ||
      new Date(metadata.createdAt).toISOString() !== metadata.createdAt
    )
      throw refused();
    if (
      !Array.isArray(metadata.providedInvariants) ||
      metadata.providedInvariants.length >
        PRISMA8_ARTIFACT_LIMITS.maximumOperations ||
      !metadata.providedInvariants.every(invariant)
    )
      throw refused();
    const checked = checkOperations(operations);
    if (
      JSON.stringify(metadata.providedInvariants) !==
      JSON.stringify(checked.invariants)
    )
      throw refused();
    const { migrationHash, ...envelope } = metadata;
    const computed = sha256(
      canonical([sha256(canonical(envelope)), sha256(canonical(operations))]),
    );
    if (computed !== migrationHash) throw refused();
    return Object.freeze({
      schemaVersion: 1,
      ormVersion: "8.0.0-rc.25",
      from: metadata.from,
      to: metadata.to,
      migrationHash,
      operationCount: checked.count,
      operationClasses: Object.freeze(checked.counts),
      limitations,
    });
  } catch {
    throw refused();
  }
}
