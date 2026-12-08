/** Bounded compiled-file reads. Author TypeScript and declarations are never read or copied. */
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, opendir } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { holdPathAncestry } from "../../../../shared/held_path_ancestry.mjs";

export const PRISMA8_INVENTORY_LIMITS = Object.freeze({
  maximumMigrations: 10000,
  maximumDirectoryEntries: 50000,
  maximumFileBytes: 8 * 1024 * 1024,
  maximumTotalBytes: 64 * 1024 * 1024,
});
export const invalidPrisma8Inventory = () =>
  new Error(
    "Prisma 8 compiled migration history is unavailable, unsafe, unsupported or changed; no project code or SQL was executed.",
  );
const sameFile = (a: BigIntStats, b: BigIntStats) =>
  b.isFile() &&
  !b.isSymbolicLink() &&
  a.dev === b.dev &&
  a.ino === b.ino &&
  a.size === b.size &&
  a.mtimeNs === b.mtimeNs &&
  a.ctimeNs === b.ctimeNs;
const sameDirectory = (a: BigIntStats, b: BigIntStats) =>
  b.isDirectory() &&
  !b.isSymbolicLink() &&
  a.dev === b.dev &&
  a.ino === b.ino &&
  a.mtimeNs === b.mtimeNs &&
  a.ctimeNs === b.ctimeNs;
const hash = /^[a-f0-9]{64}$/u;
const directoryName = /^[A-Za-z0-9][A-Za-z0-9_-]{0,190}$/u;

/** Paths are configuration-owned canonical URLs; the caller owns project containment. */
async function readCompiledFiles(
  directory: URL,
  options: {
    contractFile?: URL;
    onBytes?: (filename: string, bytes: Buffer) => void;
  } = {},
): Promise<ReadonlyMap<string, Buffer>> {
  const root = fileURLToPath(directory);
  const ancestry = await holdPathAncestry(root);
  const files = new Map<string, Buffer>();
  const witnesses: { path: string; stat: BigIntStats }[] = [];
  const directories: { path: string; stat: BigIntStats }[] = [];
  let total = 0,
    visited = 0;
  const read = async (path: string, filename: string) => {
    const held = await holdPathAncestry(dirname(path));
    try {
      await ancestry.assertUnchanged();
      const leaf = await lstat(path, { bigint: true });
      if (!leaf.isFile() || leaf.isSymbolicLink())
        throw invalidPrisma8Inventory();
      const handle = await open(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const before = await handle.stat({ bigint: true });
        if (
          !sameFile(leaf, before) ||
          before.size > BigInt(PRISMA8_INVENTORY_LIMITS.maximumFileBytes) ||
          BigInt(total) + before.size >
            BigInt(PRISMA8_INVENTORY_LIMITS.maximumTotalBytes)
        )
          throw invalidPrisma8Inventory();
        const bytes = Buffer.alloc(Number(before.size) + 1);
        let offset = 0;
        while (offset < bytes.length) {
          const { bytesRead } = await handle.read(
            bytes,
            offset,
            bytes.length - offset,
            offset,
          );
          if (!bytesRead) break;
          offset += bytesRead;
        }
        if (
          offset !== Number(before.size) ||
          !sameFile(before, await handle.stat({ bigint: true })) ||
          !sameFile(before, await lstat(path, { bigint: true }))
        )
          throw invalidPrisma8Inventory();
        await held.assertUnchanged();
        await ancestry.assertUnchanged();
        witnesses.push({ path, stat: before });
        total += offset;
        files.set(filename, Buffer.from(bytes.subarray(0, offset)));
      } finally {
        await handle.close();
      }
    } finally {
      await held.close();
    }
  };
  const enumerate = async (local: string): Promise<void> => {
    const path = local ? join(root, local) : root;
    const held = await holdPathAncestry(path);
    try {
      directories.push({ path, stat: await lstat(path, { bigint: true }) });
      for await (const entry of await opendir(path)) {
        if (
          ++visited > PRISMA8_INVENTORY_LIMITS.maximumDirectoryEntries ||
          entry.isSymbolicLink()
        )
          throw invalidPrisma8Inventory();
        const child = local ? `${local}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          const permitted =
            (!local && ["app", "snapshots"].includes(entry.name)) ||
            (local === "app" &&
              (entry.name === "refs" ||
                (directoryName.test(entry.name) &&
                  entry.name.trim() === entry.name))) ||
            (local === "snapshots" &&
              hash.test(entry.name) &&
              entry.name.length === 64);
          if (!permitted) throw invalidPrisma8Inventory();
          await enumerate(child);
        } else if (entry.isFile()) {
          const parts = child.split("/");
          if (!local && entry.name === "contract.json") {
            if (
              !options.contractFile ||
              resolve(fileURLToPath(options.contractFile)) ===
                resolve(join(root, child))
            )
              continue;
            throw invalidPrisma8Inventory();
          }
          const compiled =
            (parts[0] === "app" &&
              parts.length === 3 &&
              parts[1] !== "refs" &&
              ["migration.json", "ops.json"].includes(entry.name)) ||
            (local === "app/refs" &&
              ["head.json", "db.json"].includes(entry.name)) ||
            (parts[0] === "snapshots" &&
              parts.length === 3 &&
              entry.name === "contract.json");
          if (compiled) await read(join(root, child), child);
          else if (
            (parts[0] === "app" &&
              parts.length === 3 &&
              parts[1] !== "refs" &&
              entry.name === "migration.ts") ||
            (parts[0] === "snapshots" &&
              parts.length === 3 &&
              entry.name === "contract.d.ts")
          ) {
            // Presence is checked, but executable author input is not part of the compiled copy.
            const stat = await lstat(join(root, child), { bigint: true });
            if (!stat.isFile() || stat.isSymbolicLink())
              throw invalidPrisma8Inventory();
            witnesses.push({ path: join(root, child), stat });
          } else throw invalidPrisma8Inventory();
        } else throw invalidPrisma8Inventory();
      }
      await held.assertUnchanged();
    } finally {
      await held.close();
    }
  };
  try {
    await enumerate("");
    await read(
      fileURLToPath(
        options.contractFile ?? new URL("contract.json", directory),
      ),
      "contract.json",
    );
    await ancestry.assertUnchanged();
    for (const witness of witnesses)
      if (!sameFile(witness.stat, await lstat(witness.path, { bigint: true })))
        throw invalidPrisma8Inventory();
    for (const witness of directories)
      if (
        !sameDirectory(
          witness.stat,
          await lstat(witness.path, { bigint: true }),
        )
      )
        throw invalidPrisma8Inventory();
    // No file may be staged under an absolute or traversing receipt key.
    for (const name of files.keys())
      if (
        name.includes("\\") ||
        relative(root, join(root, name)).split(sep).includes("..")
      )
        throw invalidPrisma8Inventory();
  } catch {
    throw invalidPrisma8Inventory();
  } finally {
    await ancestry.close();
  }
  for (const [name, bytes] of files)
    options.onBytes?.(name, Buffer.from(bytes));
  return files;
}

/** Redact ancestry and filesystem errors, including failures before handles open. */
export async function readPrisma8CompiledFiles(
  directory: URL,
  options: {
    contractFile?: URL;
    onBytes?: (filename: string, bytes: Buffer) => void;
  } = {},
): Promise<ReadonlyMap<string, Buffer>> {
  try {
    return await readCompiledFiles(directory, options);
  } catch {
    throw invalidPrisma8Inventory();
  }
}
