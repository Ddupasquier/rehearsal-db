/** Exact, closure-fingerprinted SDK entrypoints and bounded contract inspection. */
import { createRequire } from "node:module";
import { lstat, realpath } from "node:fs/promises";
import { dirname, join, resolve, relative, isAbsolute, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectNativeToolchain } from "../native_toolchain.mjs";
import { canonicalPackageDirectory } from "../native_package_links.mjs";
import { explainNativePackageLayout } from "../native_install_layout.mjs";
import { runOwnedProcess } from "../../../../shared/owned_process.mjs";
import { PRISMA8_INVENTORY_LIMITS } from "./prisma8_inventory_files.mjs";
const invalid = () =>
  new Error(
    "Prisma 8 trusted toolchain validation failed; private details are withheld.",
  );
type NativeEvidence = Awaited<ReturnType<typeof inspectNativeToolchain>>;
let evidenceCache:
  { key: string; promise: Promise<NativeEvidence> } | undefined;
async function inspectCachedEvidence(
  input: Parameters<typeof inspectNativeToolchain>[0],
): Promise<NativeEvidence> {
  input.signal?.throwIfAborted();
  const projectRoot = await realpath(input.projectRoot);
  input.signal?.throwIfAborted();
  const key = JSON.stringify([
    projectRoot,
    ...input.profiles.map((profile) => [
      profile.label,
      resolve(projectRoot, profile.directory),
      profile.name,
      profile.version,
    ]),
  ]);
  const previous = evidenceCache;
  if (previous?.key === key) {
    try {
      const inspected = await previous.promise;
      input.signal?.throwIfAborted();
      await inspected.assertUnchanged(input.signal);
      input.signal?.throwIfAborted();
      return inspected;
    } catch {
      if (!input.signal?.aborted && evidenceCache === previous)
        evidenceCache = undefined;
      // Drift refuses this observation. It never advances the digest mid-operation.
      throw invalid();
    }
  }
  const current = {
    key,
    promise: inspectNativeToolchain({ ...input, projectRoot }),
  };
  evidenceCache = current;
  try {
    const inspected = await current.promise;
    input.signal?.throwIfAborted();
    return inspected;
  } catch {
    if (evidenceCache === current) evidenceCache = undefined;
    throw invalid();
  }
}
export interface Prisma8Toolchain {
  readonly sha256: string;
  readonly cliPath: string;
  readonly controlApiPath: string;
  readonly familyPath: string;
  readonly targetPath: string;
  readonly adapterPath: string;
  readonly driverPath: string;
  readonly hashingPath: string;
  readonly snapshotStorePath: string;
}
export async function inspectPrisma8Toolchain({
  projectRoot,
  tool,
  signal,
}: {
  projectRoot: string;
  signal?: AbortSignal;
  tool: {
    packageDirectory: string;
    postgresPackageDirectory: string;
    ormVersion: string;
  };
}): Promise<Prisma8Toolchain> {
  try {
    signal?.throwIfAborted();
    const [major, minor] = process.versions.node.split(".").map(Number);
    if (
      !(
        (major === 22 && minor! >= 18) ||
        (major === 24 && minor! >= 11) ||
        major! >= 26
      ) ||
      tool.ormVersion !== "8.0.0-rc.25"
    )
      throw invalid();
    const root = await realpath(projectRoot);
    const local = async (path: string) => {
      const part = relative(root, path);
      if (
        !part ||
        part === ".." ||
        part.startsWith(`..${sep}`) ||
        isAbsolute(part) ||
        (await realpath(path)) !== path
      )
        throw invalid();
      return path;
    };
    // The configured SDK folders may be package-manager links. Node loads the
    // SDK, and resolves its imports, from the real folders; so do these checks.
    const real = async (path: string) =>
      local(
        (await canonicalPackageDirectory(root, resolve(root, path), invalid))
          .directory,
      );
    const sdk = await real(tool.packageDirectory);
    const postgres = await real(tool.postgresPackageDirectory);
    const select = (directory: string, specifier: string) =>
      createRequire(join(directory, "package.json")).resolve(specifier);
    const hashingPath = await local(
      select(sdk, "@prisma/orm-framework/contract/hashing"),
    );
    const familyPath = await local(
      select(postgres, "@prisma/orm-family-sql/family/control"),
    );
    const targetPath = await local(
      select(postgres, "@prisma/orm-target-postgres/target/control"),
    );
    const adapterPath = await local(
      select(postgres, "@prisma/orm-target-postgres/adapter/control"),
    );
    const driverPath = await local(
      select(postgres, "@prisma/orm-target-postgres/driver/control"),
    );
    const owner = async (entrypoint: string) => {
      let directory = dirname(entrypoint);
      for (let depth = 0; depth < 8; depth++, directory = dirname(directory)) {
        await local(directory);
        try {
          const stat = await lstat(join(directory, "package.json"));
          if (!stat.isFile() || stat.isSymbolicLink()) throw invalid();
          return directory;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      throw invalid();
    };
    const framework = await owner(hashingPath),
      family = await owner(familyPath),
      target = await owner(targetPath);
    if (
      (await owner(adapterPath)) !== target ||
      (await owner(driverPath)) !== target
    )
      throw invalid();
    const profiles = [
      {
        label: "toolchain",
        directory: sdk,
        name: "@prisma/orm-toolchain",
        version: "8.0.0-rc.25",
      },
      {
        label: "postgres",
        directory: postgres,
        name: "@prisma/orm-postgres",
        version: "8.0.0-rc.25",
      },
      {
        label: "framework",
        directory: framework,
        name: "@prisma/orm-framework",
        version: "8.0.0-rc.25",
      },
      {
        label: "family",
        directory: family,
        name: "@prisma/orm-family-sql",
        version: "8.0.0-rc.25",
      },
      {
        label: "target",
        directory: target,
        name: "@prisma/orm-target-postgres",
        version: "8.0.0-rc.25",
      },
    ];
    for (const { directory } of profiles)
      if (
        select(directory, "@prisma/orm-framework/contract/hashing") !==
        hashingPath
      )
        throw invalid();
    const inspected = await inspectCachedEvidence({
      projectRoot: root,
      profiles,
      ...(signal ? { signal } : {}),
    });
    const result = Object.freeze({
      sha256: inspected.sha256,
      cliPath: fileURLToPath(new URL("prisma8_worker.mjs", import.meta.url)),
      controlApiPath: join(sdk, "dist/cli__control-api.mjs"),
      familyPath,
      targetPath,
      adapterPath,
      driverPath,
      hashingPath,
      snapshotStorePath: join(
        sdk,
        "dist/migration-tools__contract-snapshot-store.mjs",
      ),
    });
    // Resolve the public framework import exactly as each reviewed SDK facade does.
    for (const directory of [sdk, postgres]) {
      const resolved = createRequire(join(directory, "package.json")).resolve(
        "@prisma/orm-framework/contract/hashing",
      );
      if (resolved !== result.hashingPath) throw invalid();
    }
    for (const [key, path] of Object.entries(result)) {
      if (key === "sha256" || key === "cliPath") continue;
      const stat = await lstat(path);
      if (
        !stat.isFile() ||
        stat.isSymbolicLink() ||
        (await realpath(path)) !== path
      )
        throw invalid();
    }
    signal?.throwIfAborted();
    return result;
  } catch (error) {
    throw (
      (await explainNativePackageLayout(
        projectRoot,
        [tool.packageDirectory, tool.postgresPackageDirectory],
        error,
      )) ?? invalid()
    );
  }
}
export function prisma8MigrationWorkerArgs(
  toolchain: Prisma8Toolchain,
  directory: string,
  targetHash: string,
): string[] {
  if (!/^[a-f0-9]{64}$/u.test(targetHash)) throw invalid();
  return [
    toolchain.cliPath,
    "migrate",
    JSON.stringify(toolchain),
    directory,
    targetHash,
  ];
}
export async function inspectPrisma8Contract({
  toolchain,
  contractBytes,
  runtimeWorkdir,
  signal,
}: {
  toolchain: Prisma8Toolchain;
  contractBytes: Uint8Array;
  runtimeWorkdir: string;
  signal?: AbortSignal;
}): Promise<{ storageHash: string; profileHash: string }> {
  try {
    if (
      !(contractBytes instanceof Uint8Array) ||
      contractBytes.byteLength > PRISMA8_INVENTORY_LIMITS.maximumFileBytes
    )
      throw invalid();
    const bounded = AbortSignal.any([
      AbortSignal.timeout(30_000),
      ...(signal ? [signal] : []),
    ]);
    const result = await runOwnedProcess({
      command: process.execPath,
      args: [toolchain.cliPath, "inspect", JSON.stringify(toolchain)],
      cwd: runtimeWorkdir,
      env: {
        PATH: process.env.PATH,
        SYSTEMROOT: process.env.SYSTEMROOT,
        ...(process.env.ELECTRON_RUN_AS_NODE === "1"
          ? { ELECTRON_RUN_AS_NODE: "1" }
          : {}),
      },
      signal: bounded,
      input: contractBytes,
      maxOutputBytes: 4096,
      cancellationGraceMs: 1000,
    });
    if (
      result.status !== 0 ||
      result.error ||
      result.signal ||
      result.stderrByteCount !== 0 ||
      bounded.aborted
    )
      throw invalid();
    const value: unknown = JSON.parse(result.stdout);
    if (
      typeof value !== "object" ||
      value === null ||
      Object.keys(value).sort().join(",") !== "profileHash,storageHash"
    )
      throw invalid();
    const item = value as { storageHash: unknown; profileHash: unknown };
    if (
      typeof item.storageHash !== "string" ||
      typeof item.profileHash !== "string" ||
      !/^[a-f0-9]{64}$/u.test(item.storageHash) ||
      !/^[a-f0-9]{64}$/u.test(item.profileHash)
    )
      throw invalid();
    return { storageHash: item.storageHash, profileHash: item.profileHash };
  } catch {
    throw invalid();
  }
}
