/**
 * Compiled TypeORM migration files and TypeORM's own ledger. A migration's file name
 * starts with the 13-digit timestamp that ends its class name, so file order is
 * TypeORM's order and each ledger row belongs to one file. Nothing here loads code.
 */
import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { lstat, open, opendir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { holdPathAncestry } from "../../../../shared/held_path_ancestry.mjs";

export const TYPEORM_HISTORY_LIMITS = Object.freeze({
  maximumMigrations: 10000,
  maximumEntries: 16000,
  maximumFileBytes: 8 * 1024 * 1024,
  maximumTotalBytes: 64 * 1024 * 1024,
  maximumDepth: 16,
});
export interface TypeormMigrationIdentity {
  readonly kind: "typeorm";
  readonly name: string;
}
export interface TypeormMigrationEntry {
  readonly nativeIdentity: TypeormMigrationIdentity;
  readonly filename: string;
  readonly name: string;
  readonly fileSha256: string;
}
export interface TypeormCodeFile {
  readonly filename: string;
  readonly fileSha256: string;
  readonly bytes: number;
}
export interface TypeormLedgerEntry {
  readonly id: number;
  readonly timestamp: string;
  readonly name: string;
}
/** A migration module: `<timestamp>-<Name>.js`, `.cjs` or `.mjs`. */
export const TYPEORM_MIGRATION_FILE =
  /^(\d{13})-[A-Za-z0-9][A-Za-z0-9_-]{0,170}\.(?:c|m)?js$/u;
/** What `tsc` writes beside a compiled migration: source maps and declarations. */
const companionFile =
  /^\d{13}-[A-Za-z0-9][A-Za-z0-9_-]{0,170}\.(?:(?:c|m)?js\.map|d\.(?:c|m)?ts(?:\.map)?)$/u;
/** A TypeScript source file, not a declaration (`.d.ts`) that `tsc` writes. */
const typescriptSource = /(?<!\.d)\.(?:c|m)?ts$/u;
const segment = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,190}$/u;
/** TypeORM's migration name: a class name whose last 13 characters are its timestamp. */
const migrationName = /^[A-Za-z_$][A-Za-z0-9_$]{0,240}$/u;
const reserved = ["node_modules", "notes", "package.json"];

const fail = () =>
  new Error(
    "TypeORM native history or compiled migration files are unavailable, unsafe or divergent; historical file checksums are unavailable and no code was executed.",
  );
/** A `.ts` migration is the most likely mistake, so it gets its own answer. */
export const typeormSourceRefusal = () =>
  new Error(
    "TypeORM migrations are rehearsed from compiled JavaScript. Build your project, then point migrationDirectory at the built migrations (for example dist/migrations); .ts files are not loaded.",
  );
const isTypescriptSourceRefusal = (error: unknown) =>
  error instanceof Error && error.message === typeormSourceRefusal().message;

/** The migration's timestamp, as TypeORM stores it: the decimal value, no leading zeros. */
export const typeormFileTimestamp = (filename: string) => {
  const match = TYPEORM_MIGRATION_FILE.exec(filename);
  if (!match) throw fail();
  return String(Number.parseInt(match[1]!, 10));
};
/** The timestamp TypeORM derives from a migration name. */
export const typeormNameTimestamp = (name: string) => {
  if (!migrationName.test(name) || name.length < 14) throw fail();
  const value = Number.parseInt(name.slice(-13), 10);
  if (!Number.isSafeInteger(value) || value <= 0) throw fail();
  return String(value);
};

export const parseTypeormMigrationIdentity = (
  value: unknown,
): TypeormMigrationIdentity => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw fail();
  const x = value as Record<string, unknown>;
  if (
    Object.keys(x).length !== 2 ||
    x.kind !== "typeorm" ||
    typeof x.name !== "string" ||
    !TYPEORM_MIGRATION_FILE.test(x.name)
  )
    throw fail();
  return Object.freeze({ kind: "typeorm", name: x.name });
};

const topLevelFile = (name: string) =>
  TYPEORM_MIGRATION_FILE.test(name) || companionFile.test(name);

export const parseTypeormCodeFiles = (value: unknown): TypeormCodeFile[] => {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > TYPEORM_HISTORY_LIMITS.maximumEntries
  )
    throw fail();
  let previous = "",
    total = 0;
  return Array.from(value, (raw: unknown) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw fail();
    const f = raw as Record<string, unknown>;
    if (
      Object.keys(f).length !== 3 ||
      typeof f.filename !== "string" ||
      f.filename.length > 3072 ||
      f.filename.split("/").length > TYPEORM_HISTORY_LIMITS.maximumDepth + 1 ||
      (!f.filename.includes("/") && !topLevelFile(f.filename)) ||
      f.filename <= previous ||
      f.filename
        .split("/")
        .some((p) => !segment.test(p) || reserved.includes(p)) ||
      typeof f.fileSha256 !== "string" ||
      !/^[a-f0-9]{64}$/u.test(f.fileSha256) ||
      typeof f.bytes !== "number" ||
      !Number.isSafeInteger(f.bytes) ||
      f.bytes < 0 ||
      f.bytes > TYPEORM_HISTORY_LIMITS.maximumFileBytes ||
      (total += f.bytes) > TYPEORM_HISTORY_LIMITS.maximumTotalBytes
    )
      throw fail();
    previous = f.filename;
    return Object.freeze({
      filename: f.filename,
      fileSha256: f.fileSha256,
      bytes: f.bytes,
    });
  });
};

/** The TypeORM ledger rows, in ledger order, as one JSON array. */
export const TYPEORM_LEDGER_SQL = `select coalesce(json_agg(history), '[]'::json)::text from (select id,"timestamp"::text as timestamp,name from public.migrations order by id limit 10001) history;`;

const same = (a: BigIntStats, b: BigIntStats) =>
  a.dev === b.dev &&
  a.ino === b.ino &&
  a.size === b.size &&
  a.mtimeNs === b.mtimeNs &&
  a.ctimeNs === b.ctimeNs &&
  a.isFile() === b.isFile() &&
  a.isDirectory() === b.isDirectory() &&
  !b.isSymbolicLink();

/** Every file under the migration folder, hashed; only timestamped modules become migrations. */
export const readTypeormMigrationInventory = async (
  directory: URL,
  options: { onBytes?: (name: string, bytes: Buffer) => void } = {},
) => {
  try {
    if (directory.protocol !== "file:" || directory.hash || directory.search)
      throw fail();
    const held = await holdPathAncestry(fileURLToPath(directory));
    try {
      let count = 0,
        total = 0;
      const files: TypeormCodeFile[] = [],
        witnesses: Array<{ path: string; stat: BigIntStats }> = [];
      const walk = async (
        path: string,
        prefix: string,
        depth: number,
      ): Promise<void> => {
        if (depth > TYPEORM_HISTORY_LIMITS.maximumDepth) throw fail();
        const parent = await lstat(path, { bigint: true });
        if (!parent.isDirectory() || parent.isSymbolicLink()) throw fail();
        await held.assertUnchanged();
        for await (const entry of await opendir(path)) {
          if (!prefix && entry.isFile() && typescriptSource.test(entry.name))
            throw typeormSourceRefusal();
          if (
            ++count > TYPEORM_HISTORY_LIMITS.maximumEntries ||
            !segment.test(entry.name) ||
            reserved.includes(entry.name) ||
            entry.name.startsWith(".")
          )
            throw fail();
          const filename = prefix + entry.name,
            child = join(path, entry.name);
          if (entry.isDirectory() && !entry.isSymbolicLink()) {
            if (!prefix && topLevelFile(entry.name)) throw fail();
            await walk(child, filename + "/", depth + 1);
            continue;
          }
          if (
            !entry.isFile() ||
            entry.isSymbolicLink() ||
            (!prefix && !topLevelFile(entry.name))
          )
            throw fail();
          const leaf = await lstat(child, { bigint: true }),
            fd = await open(
              child,
              constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
            );
          try {
            const before = await fd.stat({ bigint: true });
            if (
              !before.isFile() ||
              !same(leaf, before) ||
              before.size > BigInt(TYPEORM_HISTORY_LIMITS.maximumFileBytes) ||
              BigInt(total) + before.size >
                BigInt(TYPEORM_HISTORY_LIMITS.maximumTotalBytes)
            )
              throw fail();
            const bytes = Buffer.alloc(Number(before.size) + 1);
            let offset = 0;
            while (offset < bytes.length) {
              const r = await fd.read(
                bytes,
                offset,
                bytes.length - offset,
                offset,
              );
              if (!r.bytesRead) break;
              offset += r.bytesRead;
            }
            if (
              offset !== Number(before.size) ||
              !same(before, await fd.stat({ bigint: true })) ||
              !same(before, await lstat(child, { bigint: true }))
            )
              throw fail();
            const content = bytes.subarray(0, offset);
            total += offset;
            // Migration modules must be valid UTF-8; support files remain raw bytes.
            if (!prefix && TYPEORM_MIGRATION_FILE.test(entry.name))
              new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
                content,
              );
            files.push(
              Object.freeze({
                filename,
                fileSha256: createHash("sha256").update(content).digest("hex"),
                bytes: offset,
              }),
            );
            witnesses.push({ path: child, stat: before });
            options.onBytes?.(filename, content);
          } finally {
            await fd.close();
          }
        }
        if (!same(parent, await lstat(path, { bigint: true }))) throw fail();
        witnesses.push({ path, stat: parent });
        await held.assertUnchanged();
      };
      await walk(held.path, "", 0);
      files.sort((a, b) =>
        a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0,
      );
      const entries: TypeormMigrationEntry[] = files
        .filter(
          (x) =>
            !x.filename.includes("/") &&
            TYPEORM_MIGRATION_FILE.test(x.filename),
        )
        .map((x) =>
          Object.freeze({
            nativeIdentity: parseTypeormMigrationIdentity({
              kind: "typeorm",
              name: x.filename,
            }),
            filename: x.filename,
            name: x.filename,
            fileSha256: x.fileSha256,
          }),
        );
      if (
        !entries.length ||
        entries.length > TYPEORM_HISTORY_LIMITS.maximumMigrations
      )
        throw fail();
      // One file per timestamp: TypeORM orders by timestamp, so a tie has no order.
      const stamps = entries.map((x) => typeormFileTimestamp(x.filename));
      if (new Set(stamps).size !== stamps.length) throw fail();
      for (const witness of witnesses)
        if (!same(witness.stat, await lstat(witness.path, { bigint: true })))
          throw fail();
      await held.assertUnchanged();
      return Object.freeze({
        entries,
        files,
        bundleSha256: createHash("sha256")
          .update(JSON.stringify(files))
          .digest("hex"),
        historicalFileChecksums: "unavailable" as const,
      });
    } finally {
      await held.close();
    }
  } catch (error) {
    if (isTypescriptSourceRefusal(error)) throw error;
    throw fail();
  }
};

export const normalizeTypeormMigrationLedger = (
  rows: unknown,
): TypeormLedgerEntry[] => {
  if (
    !Array.isArray(rows) ||
    rows.length > TYPEORM_HISTORY_LIMITS.maximumMigrations
  )
    throw fail();
  let id = 0;
  const names = new Set<string>(),
    stamps = new Set<string>();
  return Array.from(rows, (raw: unknown) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw fail();
    const r = raw as Record<string, unknown>;
    if (
      Object.keys(r).length !== 3 ||
      !["id", "timestamp", "name"].every((k) => Object.hasOwn(r, k)) ||
      typeof r.id !== "number" ||
      !Number.isSafeInteger(r.id) ||
      r.id <= id ||
      r.id > 2147483647 ||
      typeof r.timestamp !== "string" ||
      !/^[1-9]\d{0,12}$/u.test(r.timestamp) ||
      typeof r.name !== "string" ||
      names.has(r.name) ||
      stamps.has(r.timestamp) ||
      typeormNameTimestamp(r.name) !== r.timestamp
    )
      throw fail();
    id = r.id;
    names.add(r.name);
    stamps.add(r.timestamp);
    return Object.freeze({ id, timestamp: r.timestamp, name: r.name });
  });
};

/** The ledger must record the first files, in file order, and nothing else. */
export const verifyTypeormMigrationLedger = ({
  rows,
  entries,
}: {
  rows: unknown;
  entries: readonly TypeormMigrationEntry[];
}) => {
  if (
    !Array.isArray(entries) ||
    !entries.length ||
    entries.length > TYPEORM_HISTORY_LIMITS.maximumMigrations
  )
    throw fail();
  const ledger = normalizeTypeormMigrationLedger(rows);
  if (ledger.length > entries.length) throw fail();
  for (let i = 0; i < entries.length; i++) {
    const x = entries[i]!;
    parseTypeormMigrationIdentity(x.nativeIdentity);
    if (
      x.filename !== x.name ||
      x.nativeIdentity.name !== x.filename ||
      !/^[a-f0-9]{64}$/u.test(x.fileSha256) ||
      (i > 0 && entries[i - 1]!.filename >= x.filename) ||
      (i < ledger.length &&
        ledger[i]!.timestamp !== typeormFileTimestamp(x.filename))
    )
      throw fail();
  }
  return ledger;
};
