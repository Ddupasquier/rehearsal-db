/**
 * The package-manager links Rehearsal follows while it verifies a native
 * migration tool, and nothing else.
 *
 * pnpm, Bun's isolated installs and Yarn's pnpm linker keep every package once
 * in a store folder inside `node_modules` (`.pnpm`, `.bun` or `.store`) and
 * link it in by name. Node follows those links to the real folder before it
 * loads a package and resolves that package's dependencies from there, so
 * Rehearsal does the same and verifies the real folders. It accepts a link only
 * when all of these hold:
 *
 * - the link is an entry of a real `node_modules` folder, or of a scope folder
 *   such as `@prisma` in one, inside the project;
 * - its text is a relative path that names a real directory in one step: no
 *   further link is followed on the way;
 * - that directory is inside the project, below a `node_modules/.pnpm`,
 *   `node_modules/.bun` or `node_modules/.store` folder.
 *
 * Links to anywhere else are refused, including a store outside the project
 * (pnpm's global virtual store or a workspace root above the project) and links
 * people make by hand. Each accepted link is part of the toolchain fingerprint,
 * and its identity is checked again with the package files, so replacing a link
 * during a run refuses it the same way a changed file does. Like the file
 * checks, this detects drift. It is not an atomic snapshot or a sandbox against
 * a malicious local owner.
 */
import type { Stats } from "node:fs";
import { lstat, readlink, realpath } from "node:fs/promises";
import { createRequire, isBuiltin } from "node:module";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";

/** Store folders, directly inside a `node_modules` folder, that links may point into. */
export const PACKAGE_STORE_FOLDERS: readonly string[] = Object.freeze([
  ".pnpm",
  ".bun",
  ".store",
]);
const MAXIMUM_LINK_TEXT = 1024;
const MAXIMUM_LOOKUP_PATHS = 128;

export interface PackageLink {
  /** Canonical path of the link itself. */
  readonly path: string;
  /** The link's relative text, exactly as stored. */
  readonly text: string;
  /** The canonical directory the link names. */
  readonly target: string;
}

export interface ObservedPackageLink {
  readonly link: PackageLink;
  /** The link's own metadata, for later identity checks. */
  readonly stat: Stats;
}

/** True when `path` is strictly below `root`. */
export const insideProject = (root: string, path: string): boolean => {
  const local = relative(root, path);
  return (
    !!local &&
    local !== ".." &&
    !local.startsWith(`..${sep}`) &&
    !isAbsolute(local)
  );
};

/** True when `path` is below a package-manager store folder inside `root`. */
const inStore = (root: string, path: string): boolean => {
  const parts = relative(root, path).split(sep);
  // The store folder itself does not count: at least one entry lies below it.
  for (let index = 0; index + 2 < parts.length; index++)
    if (
      parts[index] === "node_modules" &&
      PACKAGE_STORE_FOLDERS.includes(parts[index + 1]!)
    )
      return true;
  return false;
};

/** Same link object: replacing a link, even with the same text, changes these. */
export const samePackageLink = (before: Stats, after: Stats): boolean =>
  before.isSymbolicLink() &&
  after.isSymbolicLink() &&
  before.dev === after.dev &&
  before.ino === after.ino &&
  before.size === after.size &&
  before.mtimeMs === after.mtimeMs &&
  before.ctimeMs === after.ctimeMs;

/**
 * Check a link found where Node looks for a package. `observed` is its lstat.
 * Throws `invalid()` unless the link meets every rule in this module's header.
 */
export const acceptPackageLink = async (
  root: string,
  path: string,
  observed: Stats,
  invalid: () => Error,
): Promise<ObservedPackageLink> => {
  if (!observed.isSymbolicLink() || !insideProject(root, path)) throw invalid();
  const parent = dirname(path);
  const folder = basename(parent);
  const container = folder.startsWith("@") ? basename(dirname(parent)) : folder;
  if (container !== "node_modules" || (await realpath(parent)) !== parent)
    throw invalid();
  const text = await readlink(path);
  if (
    !text ||
    text.length > MAXIMUM_LINK_TEXT ||
    isAbsolute(text) ||
    text.includes("\0")
  )
    throw invalid();
  const target = resolve(parent, text);
  if (
    !insideProject(root, target) ||
    !inStore(root, target) ||
    (await realpath(path)) !== target
  )
    throw invalid();
  const directory = await lstat(target);
  if (!directory.isDirectory() || directory.isSymbolicLink()) throw invalid();
  if (!samePackageLink(observed, await lstat(path))) throw invalid();
  return { link: Object.freeze({ path, text, target }), stat: observed };
};

/**
 * The canonical folder for a configured package path inside the project. The
 * path itself may be an accepted link; every folder above it must be real.
 */
export const canonicalPackageDirectory = async (
  root: string,
  directory: string,
  invalid: () => Error,
): Promise<{ directory: string; link: ObservedPackageLink | null }> => {
  if (!insideProject(root, directory)) throw invalid();
  const observed = await lstat(directory);
  if (observed.isSymbolicLink()) {
    const accepted = await acceptPackageLink(
      root,
      directory,
      observed,
      invalid,
    );
    return { directory: accepted.link.target, link: accepted };
  }
  if (!observed.isDirectory() || (await realpath(directory)) !== directory)
    throw invalid();
  return { directory, link: null };
};

/**
 * The folder Node selects for package `name` when code in the canonical folder
 * `from` requires it: the first entry on Node's lookup path, followed through an
 * accepted link. Null when no lookup path holds the package. Anything else at
 * the first entry, or a selection outside the project, refuses.
 */
export const selectPackageDirectory = async (
  root: string,
  from: string,
  name: string,
  invalid: () => Error,
): Promise<{ directory: string; link: ObservedPackageLink | null } | null> => {
  const resolver = createRequire(join(from, "package.json")).resolve;
  // A package named like a Node built-in, such as npm's `buffer`: a bare request
  // loads the built-in, `name/` loads the package, so look it up as `name/` does.
  const search =
    resolver.paths(name) ??
    (isBuiltin(name) ? resolver.paths(`${name}/`) : null);
  if (!search || search.length > MAXIMUM_LOOKUP_PATHS) throw invalid();
  for (const parent of search) {
    const candidate = join(parent, name);
    let observed: Stats;
    try {
      observed = await lstat(candidate);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (observed.isSymbolicLink()) {
      const accepted = await acceptPackageLink(
        root,
        candidate,
        observed,
        invalid,
      );
      return { directory: accepted.link.target, link: accepted };
    }
    if (!observed.isDirectory() || !insideProject(root, candidate))
      throw invalid();
    return { directory: candidate, link: null };
  }
  return null;
};
