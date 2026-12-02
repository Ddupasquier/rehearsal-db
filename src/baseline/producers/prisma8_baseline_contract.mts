/** Portable Prisma 8 baseline receipts, separate from timestamp and Prisma 7 formats. */
import { createHash } from "node:crypto";
import { mkdir, chmod } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  parsePrisma8CompiledBundle,
  type Prisma8MigrationEntry,
} from "../../runtime/migrations/native/prisma8/prisma8_inventory.mjs";
import {
  parseNativeMigrationBinding,
  sameNativeMigrationHistory,
} from "../../runtime/migrations/native/native_migration_contract.mjs";
import {
  parsePrisma8MigrationIdentity,
  sameMigrationCutoff,
  type MigrationCutoff,
} from "../../runtime/migrations/migration_identity.mjs";
import { verifyPrisma8Ledger, type Prisma8Ledger } from "./prisma8_ledger.mjs";
export interface Prisma8BaselineHistory {
  readonly schemaVersion: 1;
  readonly entries: readonly Prisma8MigrationEntry[];
  readonly sourceLedger: Prisma8Ledger;
  readonly files: Readonly<
    Record<string, { readonly sha256: string; readonly bytes: number }>
  >;
}
const invalid = () =>
  new Error(
    "Prisma 8 baseline compiled history, graph, cutoff or ledger receipt is inconsistent.",
  );
const digest = (x: Uint8Array | string) =>
  createHash("sha256").update(x).digest("hex");
export const prisma8FileReceipts = (files: ReadonlyMap<string, Buffer>) =>
  Object.fromEntries(
    [...files]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([path, bytes]) => [
        path,
        { sha256: digest(bytes), bytes: bytes.length },
      ]),
  );
export const verifyPrisma8BaselineHistory = ({
  binding,
  history,
  cutoff,
  migrations,
  files,
  historySha256,
}: {
  binding: unknown;
  history: unknown;
  cutoff: MigrationCutoff;
  migrations: Readonly<Record<string, { sha256: string }>>;
  files: ReadonlyMap<string, Buffer>;
  historySha256: string;
}) => {
  const native = parseNativeMigrationBinding(binding);
  if (
    native.kind !== "prisma8" ||
    !history ||
    typeof history !== "object" ||
    Array.isArray(history)
  )
    throw invalid();
  const h = history as Prisma8BaselineHistory;
  if (
    Object.keys(h).length !== 4 ||
    Object.keys(h).some(
      (k) => !["schemaVersion", "entries", "sourceLedger", "files"].includes(k),
    ) ||
    h.schemaVersion !== 1
  )
    throw invalid();
  const inventory = parsePrisma8CompiledBundle(files);
  if (
    !sameNativeMigrationHistory(
      { ...inventory.binding, toolchainSha256: native.toolchainSha256 },
      native,
    ) ||
    JSON.stringify(inventory.entries) !== JSON.stringify(h.entries) ||
    JSON.stringify(prisma8FileReceipts(files)) !== JSON.stringify(h.files)
  )
    throw invalid();
  const last = inventory.entries.at(-1);
  if (
    !last ||
    !sameMigrationCutoff(
      parsePrisma8MigrationIdentity(cutoff),
      last.nativeIdentity,
    ) ||
    Object.keys(migrations).length !== inventory.entries.length ||
    inventory.entries.some(
      (e) => migrations[e.filename]?.sha256 !== e.fileSha256,
    )
  )
    throw invalid();
  const ledger = verifyPrisma8Ledger({
    value: h.sourceLedger,
    entries: inventory.entries,
    profileHash: native.profileHash,
    complete: true,
  });
  if (
    digest(JSON.stringify({ binding: native, history: ledger })) !==
    historySha256
  )
    throw invalid();
  return inventory;
};
export const writePrisma8BaselineFiles = async (
  directory: string,
  files: ReadonlyMap<string, Buffer>,
  write: (path: string, bytes: Buffer) => Promise<void>,
) => {
  // The pure parser closes the permitted path grammar and bounds before any write.
  parsePrisma8CompiledBundle(files);
  const directories = new Set<string>();
  for (const [name, bytes] of files) {
    const parent = dirname(join(directory, name));
    await mkdir(parent, { recursive: true, mode: 0o700 });
    for (
      let current = parent;
      current !== directory;
      current = dirname(current)
    )
      directories.add(current);
    await write(join(directory, name), bytes);
  }
  for (const path of [...directories].sort((a, b) => b.length - a.length))
    await chmod(path, 0o500);
};
