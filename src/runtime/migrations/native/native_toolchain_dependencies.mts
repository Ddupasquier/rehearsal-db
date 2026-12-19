/** Resolve installed runtime package metadata only; never imports or evaluates package code. */
import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";
import { holdPathAncestry } from "../../../shared/held_path_ancestry.mjs";
import {
  insideProject,
  selectPackageDirectory,
  type ObservedPackageLink,
  type PackageLink,
} from "./native_package_links.mjs";
export const NATIVE_TOOLCHAIN_LIMITS = Object.freeze({
  maximumPackages: 256,
  maximumWorkers: 4,
  maximumInflightBytes: 64 * 1024 * 1024,
  maximumEntries: 20480,
  maximumFiles: 16384,
  maximumFileBytes: 64 * 1024 * 1024,
  maximumTotalBytes: 384 * 1024 * 1024,
  maximumManifestBytes: 1024 * 1024,
});
/** Bound actual read buffers, including their growth sentinels, across fixed workers. */
export function createNativeReadBudget() {
  let inflight = 0;
  const waiters: Array<() => void> = [];
  return async (size: number): Promise<() => void> => {
    if (
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      size > NATIVE_TOOLCHAIN_LIMITS.maximumInflightBytes
    )
      throw invalidNativeToolchain();
    while (inflight + size > NATIVE_TOOLCHAIN_LIMITS.maximumInflightBytes)
      await new Promise<void>((done) => waiters.push(done));
    inflight += size;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      inflight -= size;
      for (const wake of waiters.splice(0)) wake();
    };
  };
}
export const invalidNativeToolchain = () =>
  new Error(
    "Native migration execution requires an unchanged, bounded, regular project-local resolved runtime dependency closure; no installation or fallback was attempted.",
  );
/**
 * The closure declares required packages that nobody installed, such as peer
 * dependencies a package manager leaves out (Yarn installs none). Refused like
 * any incomplete closure; the names only make the refusal actionable.
 */
export class MissingNativePackages extends Error {
  constructor(
    readonly packages: readonly {
      readonly name: string;
      readonly spec: string;
    }[],
  ) {
    super(invalidNativeToolchain().message);
    this.name = "MissingNativePackages";
  }
}
const packageName = /^(?:@[a-zA-Z0-9_.-]+\/)?[a-zA-Z0-9_.-]+$/u;
async function manifestAt(root: string, directory: string) {
  if (
    !insideProject(root, directory) ||
    (await realpath(directory)) !== directory
  )
    throw invalidNativeToolchain();
  const held = await holdPathAncestry(directory, { projectRoot: root });
  try {
    const path = join(directory, "package.json"),
      before = await lstat(path);
    if (
      !before.isFile() ||
      before.isSymbolicLink() ||
      before.size > NATIVE_TOOLCHAIN_LIMITS.maximumManifestBytes
    )
      throw invalidNativeToolchain();
    const fd = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const opened = await fd.stat();
      if (
        opened.dev !== before.dev ||
        opened.ino !== before.ino ||
        opened.size !== before.size ||
        opened.ctimeMs !== before.ctimeMs
      )
        throw invalidNativeToolchain();
      const bytes = Buffer.alloc(before.size + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const part = await fd.read(
          bytes,
          offset,
          bytes.length - offset,
          offset,
        );
        if (!part.bytesRead) break;
        offset += part.bytesRead;
      }
      const after = await fd.stat(),
        leaf = await lstat(path);
      if (
        offset !== before.size ||
        after.size !== before.size ||
        after.mtimeMs !== before.mtimeMs ||
        after.ctimeMs !== before.ctimeMs ||
        leaf.isSymbolicLink() ||
        leaf.dev !== before.dev ||
        leaf.ino !== before.ino ||
        leaf.ctimeMs !== before.ctimeMs
      )
        throw invalidNativeToolchain();
      await held.assertUnchanged();
      const content = bytes.subarray(0, offset);
      let value: unknown;
      try {
        value = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(content),
        );
      } catch {
        throw invalidNativeToolchain();
      }
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw invalidNativeToolchain();
      const manifest = value as Record<string, unknown>;
      if (
        typeof manifest.name !== "string" ||
        !packageName.test(manifest.name) ||
        typeof manifest.version !== "string" ||
        !manifest.version ||
        manifest.version.length > 128
      )
        throw invalidNativeToolchain();
      return {
        manifest,
        manifestSha256: createHash("sha256").update(content).digest("hex"),
      };
    } finally {
      await fd.close();
    }
  } finally {
    await held.close();
  }
}
function map(value: unknown): Record<string, unknown> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw invalidNativeToolchain();
  return value as Record<string, unknown>;
}
/**
 * Every package Node can load from `roots` through declared dependencies, and
 * every accepted package-manager link on the way. Roots must be canonical.
 */
export async function resolveNativeRuntimeClosure(
  root: string,
  roots: readonly string[],
): Promise<{
  packages: Array<{ directory: string; name: string; manifestSha256: string }>;
  links: PackageLink[];
  linkStats: Map<string, ObservedPackageLink["stat"]>;
}> {
  const queue = [...roots],
    found = new Map<
      string,
      { directory: string; name: string; manifestSha256: string }
    >(),
    links = new Map<string, ObservedPackageLink>(),
    // Required names found nowhere, with the first declaring spec. The walk still
    // refuses; it finishes first so the refusal can name every missing package.
    missing = new Map<string, string>();
  // A package can be reached by many declaring parents. Read its exact metadata
  // once per observation; the caller re-observes the complete resolution after hashing.
  const metadata = new Map<string, Awaited<ReturnType<typeof manifestAt>>>();
  const readManifest = async (directory: string) => {
    const prior = metadata.get(directory);
    if (prior) return prior;
    const value = await manifestAt(root, directory);
    metadata.set(directory, value);
    return value;
  };
  while (queue.length) {
    const directory = queue.shift()!;
    if (found.has(directory)) continue;
    if (found.size >= NATIVE_TOOLCHAIN_LIMITS.maximumPackages)
      throw invalidNativeToolchain();
    const { manifest, manifestSha256 } = await readManifest(directory);
    found.set(directory, {
      directory,
      name: manifest.name as string,
      manifestSha256,
    });
    const required = map(manifest.dependencies),
      optional = map(manifest.optionalDependencies),
      peers = map(manifest.peerDependencies),
      peerMeta = map(manifest.peerDependenciesMeta);
    const names = [
      ...new Set([
        ...Object.keys(required),
        ...Object.keys(optional),
        ...Object.keys(peers),
      ]),
    ].sort();
    if (names.length > NATIVE_TOOLCHAIN_LIMITS.maximumPackages)
      throw invalidNativeToolchain();
    for (const name of names) {
      if (!packageName.test(name) || name === "." || name === "..")
        throw invalidNativeToolchain();
      const spec = optional[name] ?? required[name] ?? peers[name];
      if (typeof spec !== "string" || !spec || spec.length > 1024)
        throw invalidNativeToolchain();
      const absentAllowed =
        Object.hasOwn(optional, name) ||
        (!Object.hasOwn(required, name) &&
          map(peerMeta[name]).optional === true);
      const selection = await selectPackageDirectory(
        root,
        directory,
        name,
        invalidNativeToolchain,
      );
      if (!selection) {
        if (absentAllowed) continue;
        if (!missing.has(name)) {
          if (missing.size >= NATIVE_TOOLCHAIN_LIMITS.maximumPackages)
            throw invalidNativeToolchain();
          missing.set(name, spec);
        }
        continue;
      }
      if (selection.link) {
        const prior = links.get(selection.link.link.path);
        if (prior && prior.link.text !== selection.link.link.text)
          throw invalidNativeToolchain();
        if (!prior) links.set(selection.link.link.path, selection.link);
      }
      const selected = selection.directory;
      const child = await readManifest(selected);
      // npm aliases are explicit in the declaring manifest, never inferred.
      const expected = spec.startsWith("npm:")
        ? spec.slice(4).replace(/@[^@]*$/u, "")
        : name;
      if (child.manifest.name !== expected) throw invalidNativeToolchain();
      queue.push(selected);
    }
  }
  if (missing.size)
    throw new MissingNativePackages(
      [...missing]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([name, spec]) => ({ name, spec })),
    );
  const ordered = [...links.values()].sort((a, b) =>
    a.link.path < b.link.path ? -1 : a.link.path > b.link.path ? 1 : 0,
  );
  return {
    packages: [...found.values()].sort((a, b) =>
      a.directory < b.directory ? -1 : a.directory > b.directory ? 1 : 0,
    ),
    links: ordered.map(({ link }) => link),
    linkStats: new Map(ordered.map(({ link, stat }) => [link.path, stat])),
  };
}
export async function resolveNativeRuntimePackages(
  root: string,
  roots: readonly string[],
) {
  return (await resolveNativeRuntimeClosure(root, roots)).packages;
}
