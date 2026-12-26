/** Exact local TypeORM/pg resolution and complete copied runtime dependency closure. */
import { createRequire } from "node:module";
import { realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { TypeormMigrationTool } from "../../../../project/configuration/configuration_migration_tool.mjs";
import { inspectNativeToolchain } from "../native_toolchain.mjs";
import { explainNativePackageLayout } from "../native_install_layout.mjs";
import {
  canonicalPackageDirectory,
  selectPackageDirectory,
} from "../native_package_links.mjs";

export type TypeormToolchainSelection = Pick<
  TypeormMigrationTool,
  "version" | "packageDirectory" | "driverPackageDirectory"
>;
const invalid = (version: string) => () =>
  new Error(
    `Isolated TypeORM requires exact regular project-local TypeORM ${version} and its resolved pg 8.23.1 dependency closure; no code, install or fallback was attempted.`,
  );
export const inspectTypeormToolchain = async ({
  projectRoot,
  tool,
  onBytes,
}: {
  projectRoot: string;
  tool: TypeormToolchainSelection;
  onBytes?: (path: string, bytes: Buffer) => Promise<void> | void;
}) => {
  const refused = invalid(tool.version);
  try {
    const root = await realpath(projectRoot);
    // Configured folders may be package-manager links; the worker loads TypeORM,
    // and TypeORM resolves pg, from the real folders, so the checks use those.
    const real = async (path: string) =>
      (await canonicalPackageDirectory(root, resolve(root, path), refused))
        .directory;
    const orm = await real(tool.packageDirectory),
      pg = await real(tool.driverPackageDirectory);
    // TypeORM loads its driver from platform/PlatformTools.js in both releases.
    const resolution = async () => {
      const platform = join(orm, "platform");
      const resolver = createRequire(join(platform, "PlatformTools.js"));
      const entry = await realpath(resolver.resolve("pg"));
      const rel = relative(pg, entry);
      if (!rel || rel === ".." || rel.startsWith(`..${sep}`)) throw refused();
      const selection = await selectPackageDirectory(
        root,
        platform,
        "pg",
        refused,
      );
      if (
        !selection ||
        selection.directory !== pg ||
        (await realpath(selection.directory)) !== pg
      )
        throw refused();
      return entry;
    };
    const before = await resolution();
    const result = await inspectNativeToolchain({
      projectRoot: root,
      profiles: [
        {
          label: "typeorm",
          directory: tool.packageDirectory,
          name: "typeorm",
          version: tool.version,
        },
        {
          label: "driver",
          directory: tool.driverPackageDirectory,
          name: "pg",
          version: "8.23.1",
        },
      ],
      ...(onBytes ? { onBytes } : {}),
    });
    if ((await resolution()) !== before) throw refused();
    return Object.freeze({
      sha256: result.sha256,
      typeormDirectory: orm,
      driverDirectory: pg,
      /** Accepted package-manager links the worker's copy must recreate. */
      links: result.links,
    });
  } catch (error) {
    throw (
      (await explainNativePackageLayout(
        projectRoot,
        [tool.packageDirectory, tool.driverPackageDirectory],
        error,
      )) ?? refused()
    );
  }
};
