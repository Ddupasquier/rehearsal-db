/** Linear application-space compiled history. SDK snapshot verification is an explicit extra boundary. */
import { createHash } from "node:crypto";
import {
  inspectPrisma8Migration,
  parsePrisma8ArtifactJson,
  type Prisma8MigrationReview,
} from "./prisma8_artifacts.mjs";
import {
  invalidPrisma8Inventory,
  PRISMA8_INVENTORY_LIMITS,
  readPrisma8CompiledFiles,
} from "./prisma8_inventory_files.mjs";
export {
  readPrisma8CompiledFiles,
  PRISMA8_INVENTORY_LIMITS,
} from "./prisma8_inventory_files.mjs";

export interface Prisma8MigrationEntry {
  readonly nativeIdentity: Readonly<{
    kind: "prisma8";
    migrationHash: string;
    to: string;
  }>;
  readonly name: string;
  readonly filename: string;
  readonly fileSha256: string;
  readonly directory: string;
  readonly manifestFilename: string;
  readonly operationsFilename: string;
  readonly manifestSha256: string;
  readonly operationsSha256: string;
  readonly snapshotSha256: string;
  readonly fromSnapshotSha256: string | null;
  readonly review: Prisma8MigrationReview;
}
export interface Prisma8HistoryBinding {
  readonly schemaVersion: 1;
  readonly kind: "prisma8";
  readonly ormVersion: "8.0.0-rc.25";
  readonly provider: "postgresql";
  readonly contractSha256: string;
  readonly storageHash: string;
  readonly profileHash: string;
  readonly historySha256: string;
}
export interface Prisma8ContractIdentity {
  readonly storageHash: string;
  readonly profileHash: string;
}
const sha = (value: Uint8Array | string) =>
  createHash("sha256").update(value).digest("hex");
const hash = /^[a-f0-9]{64}$/u;
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
function declaredContractIdentity(bytes: Uint8Array): Prisma8ContractIdentity {
  const value = parsePrisma8ArtifactJson(
    bytes,
    PRISMA8_INVENTORY_LIMITS.maximumFileBytes,
  );
  if (
    !plain(value) ||
    value.schemaVersion !== "1" ||
    value.target !== "postgres" ||
    value.targetFamily !== "sql" ||
    !plain(value.storage) ||
    typeof value.storage.storageHash !== "string" ||
    !hash.test(value.storage.storageHash) ||
    typeof value.profileHash !== "string" ||
    !hash.test(value.profileHash) ||
    !plain(value.extensions) ||
    Object.keys(value.extensions).length !== 0
  )
    throw invalidPrisma8Inventory();
  return {
    storageHash: value.storage.storageHash,
    profileHash: value.profileHash,
  };
}

/** This proves compiled attestations/raw receipts, not SDK semantic snapshot validity. */
export function parsePrisma8CompiledBundle(
  input: ReadonlyMap<string, Uint8Array>,
): {
  entries: Prisma8MigrationEntry[];
  binding: Prisma8HistoryBinding;
  files: ReadonlyMap<string, Buffer>;
} {
  try {
    if (
      !(input instanceof Map) ||
      input.size < 4 ||
      input.size > PRISMA8_INVENTORY_LIMITS.maximumDirectoryEntries
    )
      throw invalidPrisma8Inventory();
    const files = new Map<string, Buffer>();
    let total = 0;
    for (const [name, value] of input) {
      if (
        typeof name !== "string" ||
        !/^(?:contract\.json|app\/[A-Za-z0-9][A-Za-z0-9_-]{0,190}\/(?:migration|ops)\.json|app\/refs\/(?:head|db)\.json|snapshots\/[a-f0-9]{64}\/contract\.json)$/u.test(
          name,
        ) ||
        /\s$/u.test(name) ||
        !(value instanceof Uint8Array) ||
        value.byteLength > PRISMA8_INVENTORY_LIMITS.maximumFileBytes ||
        (total += value.byteLength) > PRISMA8_INVENTORY_LIMITS.maximumTotalBytes
      )
        throw invalidPrisma8Inventory();
      files.set(name, Buffer.from(value));
    }
    const contract = files.get("contract.json");
    if (!contract) throw invalidPrisma8Inventory();
    const head = declaredContractIdentity(contract);
    const names = [
      ...new Set(
        [...files.keys()]
          .filter(
            (name) => name.startsWith("app/") && !name.startsWith("app/refs/"),
          )
          .map((name) => name.split("/")[1]!),
      ),
    ];
    if (
      !names.length ||
      names.length > PRISMA8_INVENTORY_LIMITS.maximumMigrations
    )
      throw invalidPrisma8Inventory();
    const byFrom = new Map<string | null, Prisma8MigrationEntry>();
    const hashes = new Set<string>(),
      destinations = new Set<string>();
    for (const directory of names) {
      const manifestFilename = `app/${directory}/migration.json`,
        operationsFilename = `app/${directory}/ops.json`;
      const manifest = files.get(manifestFilename),
        operations = files.get(operationsFilename);
      if (!manifest || !operations) throw invalidPrisma8Inventory();
      const review = inspectPrisma8Migration({
        manifestBytes: manifest,
        operationsBytes: operations,
      });
      const metadata = parsePrisma8ArtifactJson(manifest, 64 * 1024);
      if (
        !plain(metadata) ||
        !Array.isArray(metadata.providedInvariants) ||
        metadata.providedInvariants.length !== 0
      )
        throw invalidPrisma8Inventory();
      if (
        review.operationCount === 0 ||
        review.from === review.to ||
        byFrom.has(review.from) ||
        hashes.has(review.migrationHash) ||
        destinations.has(review.to)
      )
        throw invalidPrisma8Inventory();
      const snapshot = files.get(`snapshots/${review.to}/contract.json`);
      const fromSnapshot =
        review.from === null
          ? null
          : files.get(`snapshots/${review.from}/contract.json`);
      if (!snapshot || fromSnapshot === undefined)
        throw invalidPrisma8Inventory();
      const entry: Prisma8MigrationEntry = Object.freeze({
        snapshotSha256: sha(snapshot),
        fromSnapshotSha256: fromSnapshot === null ? null : sha(fromSnapshot),
        nativeIdentity: Object.freeze({
          kind: "prisma8",
          migrationHash: review.migrationHash,
          to: review.to,
        }),
        name: directory,
        directory,
        filename: `app/${directory}`,
        fileSha256: review.migrationHash,
        manifestFilename,
        operationsFilename,
        manifestSha256: sha(manifest),
        operationsSha256: sha(operations),
        review,
      });
      byFrom.set(review.from, entry);
      hashes.add(review.migrationHash);
      destinations.add(review.to);
    }
    const entries: Prisma8MigrationEntry[] = [];
    let current: string | null = null;
    while (byFrom.has(current)) {
      const entry: Prisma8MigrationEntry = byFrom.get(current)!;
      if (entries.length >= names.length) throw invalidPrisma8Inventory();
      entries.push(entry);
      current = entry.review.to;
    }
    if (entries.length !== names.length || current !== head.storageHash)
      throw invalidPrisma8Inventory();
    for (const [name, bytes] of files) {
      if (name.startsWith("snapshots/")) {
        const identity = declaredContractIdentity(bytes);
        if (identity.storageHash !== name.split("/")[1])
          throw invalidPrisma8Inventory();
      } else if (name.startsWith("app/refs/")) {
        const ref = parsePrisma8ArtifactJson(bytes, 64 * 1024);
        if (
          !plain(ref) ||
          Object.keys(ref).length !== 2 ||
          !Object.hasOwn(ref, "hash") ||
          !Object.hasOwn(ref, "invariants") ||
          typeof ref.hash !== "string" ||
          (ref.hash !== "empty" && !destinations.has(ref.hash)) ||
          !Array.isArray(ref.invariants) ||
          ref.invariants.length !== 0 ||
          (name === "app/refs/head.json" && ref.hash !== head.storageHash)
        )
          throw invalidPrisma8Inventory();
      }
    }
    for (const entry of entries)
      if (
        !files.has(`snapshots/${entry.review.to}/contract.json`) ||
        (entry.review.from !== null &&
          !files.has(`snapshots/${entry.review.from}/contract.json`))
      )
        throw invalidPrisma8Inventory();
    const headSnapshot = declaredContractIdentity(
      files.get(`snapshots/${head.storageHash}/contract.json`)!,
    );
    if (headSnapshot.profileHash !== head.profileHash)
      throw invalidPrisma8Inventory();
    const receipts = [...files]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, bytes]) => ({
        path: name,
        sha256: sha(bytes),
        bytes: bytes.byteLength,
      }));
    return {
      entries,
      binding: Object.freeze({
        schemaVersion: 1,
        kind: "prisma8",
        ormVersion: "8.0.0-rc.25",
        provider: "postgresql",
        contractSha256: sha(contract),
        storageHash: head.storageHash,
        profileHash: head.profileHash,
        historySha256: sha(JSON.stringify(receipts)),
      }),
      files,
    };
  } catch {
    throw invalidPrisma8Inventory();
  }
}

export async function readPrisma8MigrationInventory(
  directory: URL,
  options: {
    contractFile: URL;
    inspectContract: (
      bytes: Uint8Array,
    ) => Promise<Prisma8ContractIdentity> | Prisma8ContractIdentity;
    onBytes?: (filename: string, bytes: Buffer) => void;
  },
) {
  try {
    if (typeof options.inspectContract !== "function")
      throw invalidPrisma8Inventory();
    const inventory = parsePrisma8CompiledBundle(
      await readPrisma8CompiledFiles(directory, {
        contractFile: options.contractFile,
      }),
    );
    for (const [name, bytes] of inventory.files) {
      if (name !== "contract.json" && !name.startsWith("snapshots/")) continue;
      const declared = declaredContractIdentity(bytes),
        inspected = await options.inspectContract(Buffer.from(bytes));
      if (
        !inspected ||
        inspected.storageHash !== declared.storageHash ||
        inspected.profileHash !== declared.profileHash
      )
        throw invalidPrisma8Inventory();
    }
    const after = await readPrisma8CompiledFiles(directory, {
      contractFile: options.contractFile,
    });
    if (
      after.size !== inventory.files.size ||
      [...inventory.files].some(
        ([name, bytes]) => !bytes.equals(after.get(name) ?? Buffer.alloc(0)),
      )
    )
      throw invalidPrisma8Inventory();
    for (const [name, bytes] of inventory.files)
      options.onBytes?.(name, Buffer.from(bytes));
    return inventory;
  } catch {
    throw invalidPrisma8Inventory();
  }
}
