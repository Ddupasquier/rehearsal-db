/** Fingerprint a reviewed project-local native migration installation without executing it. */
import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open, opendir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  resolveNativeRuntimeClosure,
  NATIVE_TOOLCHAIN_LIMITS,
  invalidNativeToolchain,
  createNativeReadBudget,
} from "./native_toolchain_dependencies.mjs";
import {
  canonicalPackageDirectory,
  samePackageLink,
  type PackageLink,
} from "./native_package_links.mjs";
import { holdPathAncestry } from "../../../shared/held_path_ancestry.mjs";
const invalid = invalidNativeToolchain;
const same = (a: Stats, b: Stats) =>
  !b.isSymbolicLink() &&
  a.isFile() === b.isFile() &&
  a.isDirectory() === b.isDirectory() &&
  a.dev === b.dev &&
  a.ino === b.ino &&
  a.size === b.size &&
  a.mtimeMs === b.mtimeMs &&
  a.ctimeMs === b.ctimeMs;
/** Package-manager links are witnessed as links; everything else as a file or folder. */
const unchanged = (before: Stats, after: Stats) =>
  before.isSymbolicLink()
    ? samePackageLink(before, after)
    : same(before, after);
export interface NativePackageProfile {
  readonly label: string;
  readonly directory: string;
  readonly name: string;
  readonly version: string | ((value: unknown) => boolean);
  readonly bin?: Readonly<{ key: string; value: string }>;
  readonly nativePattern?: RegExp;
}
export const inspectNativeToolchain = async ({
  projectRoot,
  profiles,
  signal,
  onBytes,
}: {
  projectRoot: string;
  profiles: readonly NativePackageProfile[];
  signal?: AbortSignal;
  onBytes?: (path: string, bytes: Buffer) => Promise<void> | void;
}) => {
  const assertActive = () => signal?.throwIfAborted();
  assertActive();
  const root = await realpath(projectRoot);
  assertActive();
  const configured = profiles.map((profile) => {
    const directory = resolve(root, profile.directory),
      local = relative(root, directory);
    if (
      !local ||
      local === ".." ||
      local.startsWith(`..${sep}`) ||
      isAbsolute(local)
    )
      throw invalid();
    return directory;
  });
  if (configured.length < 1 || configured.length > 8) throw invalid();
  /**
   * Configured folders may be package-manager links (see native_package_links).
   * The real folders are what Node loads, so they are what gets verified.
   */
  const observeGraph = async () => {
    const selected: Array<
      Awaited<ReturnType<typeof canonicalPackageDirectory>>
    > = [];
    for (const directory of configured)
      selected.push(await canonicalPackageDirectory(root, directory, invalid));
    const closure = await resolveNativeRuntimeClosure(
      root,
      selected.map((x) => x.directory),
    );
    const links = new Map<string, PackageLink>(
      closure.links.map((link) => [link.path, link]),
    );
    const linkStats = new Map(closure.linkStats);
    for (const { link } of selected) {
      if (!link) continue;
      const prior = links.get(link.link.path);
      if (prior && prior.text !== link.link.text) throw invalid();
      links.set(link.link.path, link.link);
      linkStats.set(link.link.path, link.stat);
    }
    const ordered = [...links.values()].sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
    );
    return {
      directories: selected.map((x) => x.directory),
      packages: closure.packages,
      links: ordered,
      linkStats,
      key: JSON.stringify([
        selected.map((x) => x.directory),
        closure.packages,
        ordered,
      ]),
    };
  };
  const graph = await observeGraph();
  const roots = profiles.map((profile, index) => ({
    ...profile,
    directory: graph.directories[index]!,
  }));
  if (
    new Set(roots.map((x) => x.directory)).size !== roots.length ||
    new Set(roots.map((x) => x.label)).size !== roots.length
  )
    throw invalid();
  const packages = graph.packages;
  assertActive();
  const entrypoints = new Map<
    string,
    { directory: string; cliPath?: string; nativePath?: string }
  >();
  for (const profile of roots)
    entrypoints.set(profile.label, {
      directory: profile.directory,
      ...(profile.bin
        ? { cliPath: join(profile.directory, profile.bin.value) }
        : {}),
    });
  const hashes: Array<{ path: string; sha256: string }> = [],
    witnesses: Array<{ path: string; stat: Stats }> = graph.links.map(
      (link) => ({ path: link.path, stat: graph.linkStats.get(link.path)! }),
    );
  let bytes = 0,
    visited = 0,
    fileCount = 0;
  // Fixed four workers share a 64MiB buffer budget, including the growth sentinel.
  // Reservation and release are synchronous; no worker can over-admit the budget.
  const acquire = createNativeReadBudget();
  for (const selected of packages) {
    assertActive();
    const directory = selected.directory;
    const profile = roots.find((x) => x.directory === directory);
    const prefix =
      profile?.label ?? relative(root, directory).split(sep).join("/");
    const held = await holdPathAncestry(directory, { projectRoot: root });
    try {
      const files: Array<{ path: string; name: string; before: Stats }> = [];
      // Directory-boundary ancestry observations plus every final immutable
      // witness detect timestamp/identity drift. This is not atomic openat
      // resolution or a filesystem sandbox against a malicious local owner.
      const enumerate = async (
        path: string,
        observed?: Stats,
      ): Promise<void> => {
        assertActive();
        if (!observed && ++visited > NATIVE_TOOLCHAIN_LIMITS.maximumEntries)
          throw invalid();
        const before = observed ?? (await lstat(path));
        if (before.isSymbolicLink()) throw invalid();
        if (before.isDirectory()) {
          await held.assertUnchanged();
          const pending: string[] = [];
          const flush = async () => {
            if (!pending.length) return;
            const batch = pending.splice(0);
            if (visited + batch.length > NATIVE_TOOLCHAIN_LIMITS.maximumEntries)
              throw invalid();
            visited += batch.length;
            const observations = await Promise.allSettled(
              batch.map((child) => lstat(child)),
            );
            const failure = observations.find(
              (result) => result.status === "rejected",
            );
            if (failure?.status === "rejected") throw failure.reason;
            // Finish this entire batch before descending. Recursion therefore
            // cannot multiply the global four-request metadata bound.
            for (let i = 0; i < batch.length; i++) {
              const observation = observations[i]!;
              if (observation.status !== "fulfilled") throw invalid();
              await enumerate(batch[i]!, observation.value);
            }
          };
          for await (const entry of await opendir(path)) {
            assertActive();
            if (entry.name === "node_modules") {
              if (
                ++visited > NATIVE_TOOLCHAIN_LIMITS.maximumEntries ||
                !entry.isDirectory() ||
                entry.isSymbolicLink()
              )
                throw invalid();
              continue;
            }
            pending.push(join(path, entry.name));
            if (pending.length === NATIVE_TOOLCHAIN_LIMITS.maximumWorkers)
              await flush();
          }
          await flush();
          if (!same(before, await lstat(path))) throw invalid();
          witnesses.push({ path, stat: before });
          await held.assertUnchanged();
          return;
        }
        if (
          !before.isFile() ||
          ++fileCount > NATIVE_TOOLCHAIN_LIMITS.maximumFiles ||
          before.size > NATIVE_TOOLCHAIN_LIMITS.maximumFileBytes ||
          bytes + before.size > NATIVE_TOOLCHAIN_LIMITS.maximumTotalBytes ||
          before.size + 1 > NATIVE_TOOLCHAIN_LIMITS.maximumInflightBytes
        )
          throw invalid();
        bytes += before.size;
        files.push({
          path,
          name: relative(directory, path).split(sep).join("/"),
          before,
        });
      };
      await enumerate(directory);
      let next = 0,
        failed = false;
      const worker = async () => {
        while (!failed && next < files.length) {
          const { path, name, before } = files[next++]!;
          assertActive();
          let release: (() => void) | undefined;
          try {
            release = await acquire(before.size + 1);
            assertActive();
            const handle = await open(
              path,
              constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
            );
            try {
              if (!same(before, await handle.stat())) throw invalid();
              const content = Buffer.alloc(before.size + 1);
              let offset = 0;
              while (offset < content.length) {
                const part = await handle.read(
                  content,
                  offset,
                  content.length - offset,
                  offset,
                );
                assertActive();
                if (!part.bytesRead) break;
                offset += part.bytesRead;
              }
              if (
                offset !== before.size ||
                !same(before, await handle.stat()) ||
                !same(before, await lstat(path))
              )
                throw invalid();
              const data = content.subarray(0, offset),
                sha256 = createHash("sha256").update(data).digest("hex");
              if (name === "package.json") {
                let manifest;
                try {
                  manifest = JSON.parse(
                    new TextDecoder("utf-8", { fatal: true }).decode(data),
                  );
                } catch {
                  throw invalid();
                }
                if (
                  !manifest ||
                  typeof manifest !== "object" ||
                  Array.isArray(manifest) ||
                  sha256 !== selected.manifestSha256 ||
                  manifest.name !== selected.name ||
                  (profile &&
                    (manifest.name !== profile.name ||
                      (typeof profile.version === "function"
                        ? !profile.version(manifest.version)
                        : manifest.version !== profile.version)))
                )
                  throw invalid();
                if (
                  profile?.bin &&
                  manifest.bin?.[profile.bin.key] !== profile.bin.value
                )
                  throw invalid();
              }
              if (profile?.nativePattern?.test(name)) {
                const entry = entrypoints.get(profile.label)!;
                if (entry.nativePath) throw invalid();
                entry.nativePath = path;
              }
              hashes.push({ path: `${prefix}/${name}`, sha256 });
              await onBytes?.(path, data);
              witnesses.push({ path, stat: before });
            } finally {
              await handle.close();
            }
          } catch (error) {
            failed = true;
            throw error;
          } finally {
            release?.();
          }
        }
      };
      const results = await Promise.allSettled(
        Array.from({ length: NATIVE_TOOLCHAIN_LIMITS.maximumWorkers }, () =>
          worker(),
        ),
      );
      const failure = results.find((result) => result.status === "rejected");
      if (failure?.status === "rejected") throw failure.reason;
      await held.assertUnchanged();
    } finally {
      await held.close();
    }
  }
  assertActive();
  if ((await observeGraph()).key !== graph.key) throw invalid();
  assertActive();
  // Fixed bounded batches avoid serial external-drive stat latency. All checks
  // must complete before returning; no partially verified digest is exposed.
  for (
    let i = 0;
    i < witnesses.length;
    i += NATIVE_TOOLCHAIN_LIMITS.maximumWorkers
  ) {
    await Promise.all(
      witnesses
        .slice(i, i + NATIVE_TOOLCHAIN_LIMITS.maximumWorkers)
        .map(async (entry) => {
          assertActive();
          if (!unchanged(entry.stat, await lstat(entry.path))) throw invalid();
          assertActive();
        }),
    );
  }
  assertActive();
  for (const profile of roots) {
    const bin = profile.bin;
    if (
      !hashes.some((file) => file.path === `${profile.label}/package.json`) ||
      (bin &&
        !hashes.some(
          (file) =>
            file.path === `${profile.label}/${bin.value.replace(/^\.\//u, "")}`,
        )) ||
      (profile.nativePattern && !entrypoints.get(profile.label)!.nativePath)
    )
      throw invalid();
  }
  /** Reuse only this exact content proof after observing every identity again.
   * Like initial inspection, this is a timestamp/identity guard, not an atomic sandbox.
   */
  const assertUnchanged = async (
    validationSignal?: AbortSignal,
  ): Promise<void> => {
    const check = () => validationSignal?.throwIfAborted();
    check();
    const held = await holdPathAncestry(root, { projectRoot: root });
    try {
      const recheckGraph = async () => {
        check();
        if ((await observeGraph()).key !== graph.key) throw invalid();
        check();
      };
      await recheckGraph();
      for (
        let i = 0;
        i < witnesses.length;
        i += NATIVE_TOOLCHAIN_LIMITS.maximumWorkers
      ) {
        const observations = await Promise.allSettled(
          witnesses
            .slice(i, i + NATIVE_TOOLCHAIN_LIMITS.maximumWorkers)
            .map(async (entry) => {
              check();
              if (!unchanged(entry.stat, await lstat(entry.path)))
                throw invalid();
              check();
            }),
        );
        if (observations.some((value) => value.status === "rejected"))
          throw invalid();
      }
      await recheckGraph();
      // Recheck every directory after the scan so additions, removals, replaced
      // ancestors and symlink pivots during file observations cannot pass.
      const directories = witnesses.filter((entry) => entry.stat.isDirectory());
      for (
        let i = 0;
        i < directories.length;
        i += NATIVE_TOOLCHAIN_LIMITS.maximumWorkers
      ) {
        const observations = await Promise.allSettled(
          directories
            .slice(i, i + NATIVE_TOOLCHAIN_LIMITS.maximumWorkers)
            .map(async (entry) => {
              check();
              if (!unchanged(entry.stat, await lstat(entry.path)))
                throw invalid();
              check();
            }),
        );
        if (observations.some((value) => value.status === "rejected"))
          throw invalid();
      }
      await held.assertUnchanged();
      check();
    } catch {
      throw invalid();
    } finally {
      await held.close();
    }
  };
  const files = hashes.sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  // A layout without links keeps the digest it has always had. Links add their
  // project-relative path and exact text, which also fixes what they name.
  const links = graph.links.map((link) => ({
    path: relative(root, link.path).split(sep).join("/"),
    text: link.text,
  }));
  return Object.freeze({
    sha256: createHash("sha256")
      .update(JSON.stringify(links.length ? { files, links } : files))
      .digest("hex"),
    entrypoints,
    /** Accepted package-manager links, for callers that copy the verified closure. */
    links: Object.freeze(
      graph.links.map((link) =>
        Object.freeze({ path: link.path, text: link.text }),
      ),
    ),
    assertUnchanged,
  });
};
