/** A TypeORM baseline keeps reviewed compiled code, not a fabricated historical checksum ledger. */
import { createHash } from "node:crypto";
import type { TypeormVersion } from "../../../../project/configuration/configuration_migration_tool.mjs";
import {
  parseNativeMigrationBinding,
  type TypeormMigrationBinding,
} from "../native_migration_contract.mjs";
import { TYPEORM_WORKER_POLICY_SHA256 } from "./typeorm_isolation_contract.mjs";
import {
  parseTypeormCodeFiles,
  parseTypeormMigrationIdentity,
  verifyTypeormMigrationLedger,
  type TypeormCodeFile,
  type TypeormLedgerEntry,
  type TypeormMigrationEntry,
} from "./typeorm_history.mjs";

export interface TypeormBaselineHistory {
  readonly schemaVersion: 1;
  readonly entries: readonly TypeormMigrationEntry[];
  readonly files: readonly TypeormCodeFile[];
  readonly sourceLedger: readonly TypeormLedgerEntry[];
  readonly historicalFileChecksums: "unavailable";
}

/**
 * The reviewed TypeORM binding for one exact compiled bundle and installed toolchain,
 * on PostgreSQL unless a MySQL-family engine is named.
 */
export const typeormNativeBinding = ({
  version,
  codeFiles,
  toolchainSha256,
  provider = "postgresql",
}: {
  version: TypeormVersion;
  codeFiles: readonly TypeormCodeFile[];
  toolchainSha256: string;
  provider?: "postgresql" | "mysql" | "mariadb";
}) =>
  parseNativeMigrationBinding({
    schemaVersion: 1,
    kind: "typeorm",
    version,
    ...(provider === "postgresql"
      ? { driver: "pg", driverVersion: "8.23.1" }
      : { driver: "mysql2", driverVersion: "3.25.0" }),
    provider,
    bundleSha256: createHash("sha256")
      .update(JSON.stringify(codeFiles))
      .digest("hex"),
    codeFiles,
    toolchainSha256,
    isolationPolicySha256: TYPEORM_WORKER_POLICY_SHA256,
    historicalFileChecksums: "unavailable",
    ledger:
      provider === "postgresql"
        ? { schema: "public", table: "migrations" }
        : { table: "migrations" },
  }) as TypeormMigrationBinding;

const fail = () =>
  new Error(
    "TypeORM baseline reviewed code/history receipt is invalid; historical applied-file checksums are unavailable.",
  );
export const verifyTypeormBaselineHistory = ({
  binding,
  history,
  cutoff,
  migrations,
  historySha256,
}: {
  binding: unknown;
  history: unknown;
  cutoff: unknown;
  migrations: Readonly<Record<string, { sha256: string }>>;
  historySha256: string;
}): TypeormBaselineHistory => {
  const b = parseNativeMigrationBinding(binding);
  if (
    b.kind !== "typeorm" ||
    !history ||
    typeof history !== "object" ||
    Array.isArray(history)
  )
    throw fail();
  const h = history as Record<string, unknown>;
  if (
    Object.keys(h).length !== 5 ||
    ![
      "schemaVersion",
      "entries",
      "files",
      "sourceLedger",
      "historicalFileChecksums",
    ].every((k) => Object.hasOwn(h, k)) ||
    h.schemaVersion !== 1 ||
    h.historicalFileChecksums !== "unavailable" ||
    !Array.isArray(h.entries) ||
    !h.entries.length ||
    h.entries.length > 10000 ||
    !Array.isArray(h.files) ||
    h.files.length < h.entries.length ||
    h.files.length > 16000
  )
    throw fail();
  const entries = h.entries as TypeormMigrationEntry[],
    ledger = verifyTypeormMigrationLedger({ rows: h.sourceLedger, entries });
  if (
    ledger.length !== entries.length ||
    parseTypeormMigrationIdentity(cutoff).name !== entries.at(-1)!.filename ||
    Object.keys(migrations).length !== entries.length
  )
    throw fail();
  let files: TypeormCodeFile[];
  try {
    files = parseTypeormCodeFiles(h.files);
  } catch {
    throw fail();
  }
  for (const entry of entries)
    if (
      Object.keys(entry).length !== 4 ||
      entry.fileSha256 !== migrations[entry.filename]?.sha256 ||
      files.find((f) => f.filename === entry.filename)?.fileSha256 !==
        entry.fileSha256
    )
      throw fail();
  const modules = new Set(entries.map((x) => x.filename));
  if (
    files.some(
      (f) =>
        !f.filename.includes("/") &&
        /\.(?:c|m)?js$/u.test(f.filename) &&
        !modules.has(f.filename),
    ) ||
    createHash("sha256").update(JSON.stringify(files)).digest("hex") !==
      b.bundleSha256 ||
    createHash("sha256")
      .update(JSON.stringify({ binding: b, history: ledger }))
      .digest("hex") !== historySha256
  )
    throw fail();
  return {
    schemaVersion: 1,
    entries,
    files,
    sourceLedger: ledger,
    historicalFileChecksums: "unavailable",
  };
};
