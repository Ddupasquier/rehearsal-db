/** Native migration identities stay explicit; provider hashes and ordinals are never timestamp versions. */
import type { MigrationFileEntry } from "./migration_history.mjs";
import type { DrizzleMigrationEntry } from "./native/drizzle/drizzle_history.mjs";
import {
  parseKnexMigrationIdentity,
  type KnexMigrationIdentity,
  type KnexMigrationEntry,
} from "./native/knex/knex_history.mjs";
import {
  parseTypeormMigrationIdentity,
  type TypeormMigrationIdentity,
  type TypeormMigrationEntry,
} from "./native/typeorm/typeorm_history.mjs";
export interface DrizzleMigrationIdentity {
  readonly kind: "drizzle";
  readonly idx: number;
  readonly when: number;
  readonly tag: string;
}
export interface Prisma8MigrationIdentity {
  readonly kind: "prisma8";
  readonly migrationHash: string;
  readonly to: string;
}
export type MigrationCutoff =
  | string
  | DrizzleMigrationIdentity
  | Prisma8MigrationIdentity
  | KnexMigrationIdentity
  | TypeormMigrationIdentity;
export interface Prisma8MigrationFileEntry {
  readonly nativeIdentity: Prisma8MigrationIdentity;
  readonly name: string;
  /** Semantic migration edge; compiled file receipts are recorded separately. */
  readonly filename: string;
  readonly fileSha256: string;
  readonly manifestSha256: string;
  readonly operationsSha256: string;
  readonly snapshotSha256: string;
  readonly fromSnapshotSha256: string | null;
  readonly review: Readonly<{ from: string | null }>;
}
export interface DrizzleMigrationFileEntry {
  readonly nativeIdentity: DrizzleMigrationIdentity;
  readonly name: string;
  readonly filename: string;
  readonly fileSha256: string;
  readonly breakpoints: boolean;
}
export type AnyMigrationFileEntry =
  | MigrationFileEntry
  | DrizzleMigrationFileEntry
  | Prisma8MigrationFileEntry
  | KnexMigrationEntry
  | TypeormMigrationEntry;
export const parseDrizzleMigrationIdentity = (
  value: unknown,
): DrizzleMigrationIdentity => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid native Drizzle cutoff.");
  const x = value as Record<string, unknown>;
  if (
    Object.keys(x).length !== 4 ||
    Object.keys(x).some(
      (key) => !["kind", "idx", "when", "tag"].includes(key),
    ) ||
    x.kind !== "drizzle" ||
    typeof x.idx !== "number" ||
    !Number.isSafeInteger(x.idx) ||
    x.idx < 0 ||
    x.idx >= 10000 ||
    typeof x.when !== "number" ||
    !Number.isSafeInteger(x.when) ||
    x.when <= 0 ||
    typeof x.tag !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,190}$/u.test(x.tag)
  )
    throw new Error("Invalid native Drizzle cutoff.");
  return Object.freeze({
    kind: "drizzle",
    idx: x.idx,
    when: x.when,
    tag: x.tag,
  });
};
export const parsePrisma8MigrationIdentity = (
  value: unknown,
): Prisma8MigrationIdentity => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid native Prisma 8 cutoff.");
  const x = value as Record<string, unknown>;
  if (
    Object.keys(x).length !== 3 ||
    Object.keys(x).some(
      (key) => !["kind", "migrationHash", "to"].includes(key),
    ) ||
    x.kind !== "prisma8" ||
    typeof x.migrationHash !== "string" ||
    !/^[a-f0-9]{64}$/u.test(x.migrationHash) ||
    typeof x.to !== "string" ||
    !/^[a-f0-9]{64}$/u.test(x.to)
  )
    throw new Error("Invalid native Prisma 8 cutoff.");
  return Object.freeze({
    kind: "prisma8",
    migrationHash: x.migrationHash,
    to: x.to,
  });
};
export const parseMigrationCutoff = (value: unknown): MigrationCutoff => {
  if (typeof value === "string" && /^\d{14}$/u.test(value)) return value;
  if (value && typeof value === "object" && "kind" in value) {
    if (value.kind === "prisma8") return parsePrisma8MigrationIdentity(value);
    if (value.kind === "knex") return parseKnexMigrationIdentity(value);
    if (value.kind === "typeorm") return parseTypeormMigrationIdentity(value);
  }
  return parseDrizzleMigrationIdentity(value);
};
export const sameMigrationCutoff = (a: MigrationCutoff, b: MigrationCutoff) => {
  if (typeof a === "string" || typeof b === "string") return a === b;
  if (a.kind === "prisma8" && b.kind === "prisma8")
    return a.migrationHash === b.migrationHash && a.to === b.to;
  if (a.kind === "knex" && b.kind === "knex") return a.name === b.name;
  if (a.kind === "typeorm" || b.kind === "typeorm")
    return a.kind === "typeorm" && b.kind === "typeorm" && a.name === b.name;
  return (
    a.kind === "drizzle" &&
    b.kind === "drizzle" &&
    a.idx === b.idx &&
    a.when === b.when &&
    a.tag === b.tag
  );
};
export const describeMigrationCutoff = (value: MigrationCutoff) =>
  typeof value === "string"
    ? value
    : value.kind === "prisma8"
      ? `Prisma 8 ${value.migrationHash} → ${value.to}`
      : value.kind === "knex"
        ? `Knex ${value.name}`
        : value.kind === "typeorm"
          ? `TypeORM ${value.name}`
          : `Drizzle #${value.idx} (${value.when}, ${value.tag})`;
/** The isolated tool a baseline's cutoff names, for its code-checksum notice. */
export const isolatedCutoffLabel = (
  value: MigrationCutoff | null | undefined,
): "Knex" | "TypeORM" =>
  value && typeof value === "object" && value.kind === "typeorm"
    ? "TypeORM"
    : "Knex";
export const isNativeMigrationFile = (
  entry: AnyMigrationFileEntry,
): entry is
  | DrizzleMigrationFileEntry
  | Prisma8MigrationFileEntry
  | KnexMigrationEntry
  | TypeormMigrationEntry => "nativeIdentity" in entry;
export const isDrizzleMigrationFile = (
  entry: AnyMigrationFileEntry,
): entry is DrizzleMigrationFileEntry =>
  isNativeMigrationFile(entry) && entry.nativeIdentity.kind === "drizzle";
export const isPrisma8MigrationFile = (
  entry: AnyMigrationFileEntry,
): entry is Prisma8MigrationFileEntry =>
  isNativeMigrationFile(entry) && entry.nativeIdentity.kind === "prisma8";
export const isKnexMigrationFile = (
  entry: AnyMigrationFileEntry,
): entry is KnexMigrationEntry =>
  isNativeMigrationFile(entry) && entry.nativeIdentity.kind === "knex";
export const isTypeormMigrationFile = (
  entry: AnyMigrationFileEntry,
): entry is TypeormMigrationEntry =>
  isNativeMigrationFile(entry) && entry.nativeIdentity.kind === "typeorm";
/** Knex and TypeORM migrations: project code that runs only in the isolated worker. */
export const isIsolatedMigrationFile = (
  entry: AnyMigrationFileEntry,
): entry is KnexMigrationEntry | TypeormMigrationEntry =>
  isKnexMigrationFile(entry) || isTypeormMigrationFile(entry);
export const drizzleMigrationFiles = (
  entries: readonly DrizzleMigrationEntry[],
): DrizzleMigrationFileEntry[] =>
  entries.map((entry) => ({
    nativeIdentity: {
      kind: "drizzle",
      idx: entry.idx,
      when: entry.when,
      tag: entry.tag,
    },
    name: entry.tag,
    filename: entry.filename,
    fileSha256: entry.hash,
    breakpoints: entry.breakpoints,
  }));
export const drizzleNativeEntries = (
  entries: readonly AnyMigrationFileEntry[],
): DrizzleMigrationEntry[] =>
  entries.map((entry) => {
    if (!isDrizzleMigrationFile(entry))
      throw new Error("Drizzle history requires explicit native identities.");
    const id = parseDrizzleMigrationIdentity(entry.nativeIdentity);
    return {
      idx: id.idx,
      version: "7",
      when: id.when,
      tag: id.tag,
      breakpoints: entry.breakpoints,
      filename: entry.filename,
      hash: entry.fileSha256,
    };
  });

/** Legacy consumers must refuse explicit native identities rather than fabricate versions. */
export const requireTimestampMigrationFiles = (
  entries: readonly AnyMigrationFileEntry[],
): MigrationFileEntry[] => {
  if (entries.length > 10000)
    throw new Error("Timestamped migration inventory exceeds its bound.");
  return entries.map((entry) => {
    if (isNativeMigrationFile(entry))
      throw new Error(
        "This consumer requires timestamped SQL or Prisma migration identities.",
      );
    return entry;
  });
};
