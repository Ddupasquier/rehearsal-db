/**
 * Timestamp-based concurrent-change guard for a canonical directory ancestry.
 * This is not atomic openat resolution or a sandbox: it cannot prevent every
 * transient access or privileged timestamp manipulation. Callers retain their
 * own project-containment, regular-file and exact-input identity checks, use
 * only `path` for reads, assert before/after those reads, and close in finally.
 *
 * The project folder and every directory below it must keep their device,
 * inode, change time and modification time. Directories above the project
 * folder must stay the same directories (device and inode) on the same path,
 * but unrelated entries in them may change: a home folder or a shared parent
 * changes constantly, and comparing its timestamps refused native checks at
 * random. A directory above the project folder that is swapped out and
 * restored between two observations therefore goes unnoticed.
 *
 * Core runs in its project folder, so the canonical working directory is the
 * project folder unless the caller names one. A held directory outside that
 * folder keeps timestamp checks from the filesystem root.
 */
import { constants } from "node:fs";
import type { BigIntStats } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";

export const HELD_PATH_ANCESTRY_MAXIMUM_DIRECTORIES = 128;

interface DirectoryIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
  readonly ctimeNs: bigint;
  readonly mtimeNs: bigint;
}

export interface HeldPathAncestry {
  readonly path: string;
  assertUnchanged(): Promise<void>;
  close(): Promise<void>;
}

export interface HoldPathAncestryOptions {
  /**
   * Canonical project folder containing the held directory. When omitted, the
   * canonical working directory is used if it contains the held directory.
   */
  readonly projectRoot?: string;
}

const unavailable = (): Error =>
  new Error("Path ancestry is unavailable, unsafe or changed.");

const identity = (details: BigIntStats): DirectoryIdentity => {
  if (
    !details.isDirectory() ||
    details.isSymbolicLink() ||
    typeof details.dev !== "bigint" ||
    typeof details.ino !== "bigint" ||
    typeof details.ctimeNs !== "bigint" ||
    typeof details.mtimeNs !== "bigint"
  )
    throw unavailable();
  return {
    dev: details.dev,
    ino: details.ino,
    ctimeNs: details.ctimeNs,
    mtimeNs: details.mtimeNs,
  };
};

/** Timestamps count only for the project folder and the directories below it. */
const same = (
  left: DirectoryIdentity,
  right: DirectoryIdentity,
  timestamps: boolean,
): boolean =>
  left.dev === right.dev &&
  left.ino === right.ino &&
  (!timestamps ||
    (left.ctimeNs === right.ctimeNs && left.mtimeNs === right.mtimeNs));

const contains = (parent: string, child: string): boolean => {
  const local = relative(parent, child);
  return (
    local === "" ||
    (local !== ".." && !local.startsWith(`..${sep}`) && !isAbsolute(local))
  );
};

/** The highest directory whose timestamps are held. */
const timestampBoundary = async (
  path: string,
  root: string,
  projectRoot: string | undefined,
): Promise<string> => {
  if (projectRoot !== undefined) {
    if (
      typeof projectRoot !== "string" ||
      !isAbsolute(projectRoot) ||
      resolve(projectRoot) !== projectRoot ||
      (await realpath(projectRoot)) !== projectRoot ||
      !contains(projectRoot, path)
    )
      throw unavailable();
    return projectRoot;
  }
  let workingDirectory: string;
  try {
    workingDirectory = await realpath(process.cwd());
  } catch {
    return root;
  }
  return contains(workingDirectory, path) ? workingDirectory : root;
};

export const holdPathAncestry = async (
  directory: string,
  options: HoldPathAncestryOptions = {},
): Promise<HeldPathAncestry> => {
  const handles: FileHandle[] = [];
  const entries: Array<{
    readonly path: string;
    readonly handle: FileHandle;
    readonly identity: DirectoryIdentity;
    readonly timestamps: boolean;
  }> = [];
  let closed = false;
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closing) return closing;
    closed = true;
    closing = (async () => {
      let failed = false;
      for (const handle of handles.splice(0).reverse()) {
        try {
          await handle.close();
        } catch {
          failed = true;
        }
      }
      if (failed) throw unavailable();
    })();
    return closing;
  };
  try {
    if (!isAbsolute(directory)) throw unavailable();
    const path = resolve(directory);
    const root = parse(path).root;
    const segments = relative(root, path).split(sep).filter(Boolean);
    if (segments.length + 1 > HELD_PATH_ANCESTRY_MAXIMUM_DIRECTORIES)
      throw unavailable();
    // Reject aliases and all symlink ancestors, including ancestors above the
    // caller's project root. Root aliases must be canonicalized by the caller.
    if ((await realpath(path)) !== path) throw unavailable();
    const boundary = await timestampBoundary(path, root, options.projectRoot);
    const paths = [root];
    for (const segment of segments) paths.push(join(paths.at(-1)!, segment));
    for (const current of paths) {
      const timestamps = contains(boundary, current);
      const before = identity(await lstat(current, { bigint: true }));
      const handle = await open(
        current,
        constants.O_RDONLY |
          constants.O_DIRECTORY |
          constants.O_NOFOLLOW |
          constants.O_NONBLOCK,
      );
      // Retain immediately: a later stat failure must still close this handle.
      handles.push(handle);
      const opened = identity(await handle.stat({ bigint: true }));
      const after = identity(await lstat(current, { bigint: true }));
      if (!same(before, opened, timestamps) || !same(before, after, timestamps))
        throw unavailable();
      entries.push({ path: current, handle, identity: before, timestamps });
    }
    const assertUnchanged = async (): Promise<void> => {
      try {
        if (closed || (await realpath(path)) !== path) throw unavailable();
        for (const entry of entries) {
          const held = identity(await entry.handle.stat({ bigint: true }));
          const lexical = identity(await lstat(entry.path, { bigint: true }));
          if (
            !same(entry.identity, held, entry.timestamps) ||
            !same(entry.identity, lexical, entry.timestamps)
          )
            throw unavailable();
        }
        if ((await realpath(path)) !== path) throw unavailable();
      } catch {
        await close().catch(() => {});
        throw unavailable();
      }
    };
    await assertUnchanged();
    return Object.freeze({ path, assertUnchanged, close });
  } catch {
    await close().catch(() => {});
    throw unavailable();
  }
};
