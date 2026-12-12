import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { holdPathAncestry } from "../../shared/held_path_ancestry.mjs";
import { parsePrisma8ArtifactJson } from "../../runtime/migrations/native/prisma8/prisma8_artifacts.mjs";
/** Reviewed Prisma 8 app-space ledger; never reinterprets the Prisma 7 ledger. */
const hash = (x: unknown): x is string =>
  typeof x === "string" && /^[a-f0-9]{64}$/u.test(x);
const object = (
  x: unknown,
  keys: readonly string[],
): Record<string, unknown> => {
  if (
    !x ||
    typeof x !== "object" ||
    Array.isArray(x) ||
    Object.keys(x).length !== keys.length ||
    Object.keys(x).some((k) => !keys.includes(k))
  )
    throw invalid();
  return x as Record<string, unknown>;
};
const invalid = () =>
  new Error(
    "Prisma 8 marker or migration ledger is malformed, divergent or outside the reviewed app-space history; provider output is withheld.",
  );
export interface Prisma8LedgerRow {
  readonly space: "app";
  readonly migration_name: string;
  readonly migration_hash: string;
  readonly origin_core_hash: string | null;
  readonly destination_core_hash: string;
}
export interface Prisma8Ledger {
  readonly marker: Readonly<{
    space: "app";
    core_hash: string;
    profile_hash: string;
    invariants: readonly [];
    meta: null | Readonly<Record<string, never>>;
  }>;
  readonly ledger: readonly Prisma8LedgerRow[];
}
export const normalizePrisma8Ledger = (value: unknown): Prisma8Ledger => {
  const x = object(value, ["marker", "ledger"]),
    marker = object(x.marker, [
      "space",
      "core_hash",
      "profile_hash",
      "invariants",
      "meta",
    ]);
  if (
    marker.space !== "app" ||
    (marker.meta !== null &&
      (!marker.meta ||
        typeof marker.meta !== "object" ||
        Array.isArray(marker.meta) ||
        Object.keys(marker.meta).length !== 0)) ||
    !Array.isArray(marker.invariants) ||
    marker.invariants.length !== 0 ||
    !hash(marker.core_hash) ||
    !hash(marker.profile_hash) ||
    !Array.isArray(x.ledger) ||
    x.ledger.length < 1 ||
    x.ledger.length > 10000
  )
    throw invalid();
  const seen = new Set<string>();
  const ledger = x.ledger.map((raw) => {
    const row = object(raw, [
      "space",
      "migration_name",
      "migration_hash",
      "origin_core_hash",
      "destination_core_hash",
    ]);
    // The pinned PostgreSQL writer stores the empty graph origin as "empty";
    // its public ledger API normalizes that one sentinel to null.
    const origin =
      row.origin_core_hash === "empty" ? null : row.origin_core_hash;
    if (
      row.space !== "app" ||
      typeof row.migration_name !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]{0,190}$/u.test(row.migration_name) ||
      !hash(row.migration_hash) ||
      (origin !== null && !hash(origin)) ||
      !hash(row.destination_core_hash) ||
      seen.has(row.migration_hash)
    )
      throw invalid();
    seen.add(row.migration_hash);
    return Object.freeze({
      space: "app" as const,
      migration_name: row.migration_name,
      migration_hash: row.migration_hash,
      origin_core_hash: origin,
      destination_core_hash: row.destination_core_hash,
    });
  });
  for (let i = 0; i < ledger.length; i++)
    if (
      ledger[i]!.origin_core_hash !==
      (i === 0 ? null : ledger[i - 1]!.destination_core_hash)
    )
      throw invalid();
  if (marker.core_hash !== ledger.at(-1)!.destination_core_hash)
    throw invalid();
  return Object.freeze({
    marker: Object.freeze({
      space: "app",
      core_hash: marker.core_hash,
      profile_hash: marker.profile_hash,
      invariants: Object.freeze([]) as readonly [],
      meta: marker.meta === null ? null : Object.freeze({}),
    }),
    ledger: Object.freeze(ledger),
  });
};
export const verifyPrisma8Ledger = ({
  value,
  entries,
  profileHash,
  complete = false,
}: {
  value: unknown;
  entries: readonly {
    name: string;
    nativeIdentity: { migrationHash: string; to: string };
    review: { from: string | null };
  }[];
  profileHash: string;
  complete?: boolean;
}): Prisma8Ledger => {
  const result = normalizePrisma8Ledger(value);
  if (
    result.marker.profile_hash !== profileHash ||
    result.ledger.length > entries.length ||
    (complete && result.ledger.length !== entries.length)
  )
    throw invalid();
  for (let i = 0; i < result.ledger.length; i++) {
    const actual = result.ledger[i]!,
      expected = entries[i]!;
    if (
      actual.migration_name !== expected.name ||
      actual.migration_hash !== expected.nativeIdentity.migrationHash ||
      actual.origin_core_hash !== expected.review.from ||
      actual.destination_core_hash !== expected.nativeIdentity.to
    )
      throw invalid();
  }
  return result;
};

/**
 * A Prisma 8 baseline holds the whole compiled graph: its head contract and refs
 * name the newest migration, and Rehearsal does not rewrite them to stop earlier.
 */
export const assertCompletePrisma8Ledger = (
  ledger: Prisma8Ledger,
  migrationCount: number,
): Prisma8Ledger => {
  const pending = migrationCount - ledger.ledger.length;
  if (pending > 0)
    throw new Error(
      `Prisma 8 baseline requires every migration in the graph applied, and the ledger leaves ${pending === 1 ? "1 migration" : `${pending} migrations`} pending. The compiled head contract and refs name the newest migration, and Rehearsal does not rewrite them to stop earlier.`,
    );
  return ledger;
};

/** Read an explicitly reviewed local ledger without following links or consuming unbounded JSON. */
export async function readPrisma8LedgerFile(
  path: string,
  projectRoot: string,
): Promise<Prisma8Ledger> {
  try {
    const root = resolve(projectRoot),
      file = resolve(path),
      local = relative(root, file);
    if (
      !local ||
      isAbsolute(local) ||
      local === ".." ||
      local.startsWith(`..${sep}`) ||
      (await realpath(root)) !== root
    )
      throw new Error("invalid");
    const held = await holdPathAncestry(dirname(file), { projectRoot: root });
    try {
      await held.assertUnchanged();
      const leaf = await lstat(file, { bigint: true });
      if (!leaf.isFile() || leaf.isSymbolicLink()) throw new Error("invalid");
      const handle = await open(
        file,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      try {
        const before = await handle.stat({ bigint: true });
        const same = (a: typeof before, b: typeof before) =>
          b.isFile() &&
          !b.isSymbolicLink() &&
          a.dev === b.dev &&
          a.ino === b.ino &&
          a.size === b.size &&
          a.mtimeNs === b.mtimeNs &&
          a.ctimeNs === b.ctimeNs;
        if (!same(leaf, before) || before.size > 8n * 1024n * 1024n)
          throw new Error("invalid");
        const bytes = Buffer.alloc(Number(before.size) + 1);
        let length = 0;
        while (length < bytes.length) {
          const part = await handle.read(
            bytes,
            length,
            bytes.length - length,
            length,
          );
          if (!part.bytesRead) break;
          length += part.bytesRead;
        }
        if (
          length !== Number(before.size) ||
          !same(before, await handle.stat({ bigint: true })) ||
          !same(before, await lstat(file, { bigint: true }))
        )
          throw new Error("invalid");
        await held.assertUnchanged();
        return normalizePrisma8Ledger(
          parsePrisma8ArtifactJson(bytes.subarray(0, length), 8 * 1024 * 1024),
        );
      } finally {
        await handle.close();
      }
    } finally {
      await held.close();
    }
  } catch {
    throw new Error(
      "Prisma 8 reviewed ledger must be bounded, unchanged JSON inside its project; provider output is withheld.",
    );
  }
}
