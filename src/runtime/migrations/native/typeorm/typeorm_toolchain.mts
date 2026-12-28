/** Exact local TypeORM and driver resolution and complete copied runtime dependency closure. */
import { createRequire } from "node:module";
import { realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { TypeormVersion } from "../../../../project/configuration/configuration_migration_tool.mjs";
import { inspectNativeToolchain } from "../native_toolchain.mjs";
import { explainNativePackageLayout } from "../native_install_layout.mjs";
import {
  canonicalPackageDirectory,
  selectPackageDirectory,
} from "../native_package_links.mjs";

export interface TypeormToolchainSelection {
  readonly version: TypeormVersion;
  readonly packageDirectory: string;
  readonly driverPackageDirectory: string;
  /** The driver package TypeORM loads; `pg` when left out. */
  readonly driver?: "pg" | "mysql2";
}
/** Each qualified driver's exact version. */
const DRIVERS = Object.freeze({ pg: "8.23.1", mysql2: "3.25.0" } as const);
const invalid =
  (version: string, driver: keyof typeof DRIVERS = "pg") =>
  () =>
    new Error(
      `Isolated TypeORM requires exact regular project-local TypeORM ${version} and its resolved ${driver} ${DRIVERS[driver]} dependency closure; no code, install or fallback was attempted.`,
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
  const name = tool.driver ?? "pg";
  if (!Object.hasOwn(DRIVERS, name)) throw invalid(tool.version)();
  const refused = invalid(tool.version, name);
  try {
    const root = await realpath(projectRoot);
    // Configured folders may be package-manager links; the worker loads TypeORM,
    // and TypeORM resolves its driver, from the real folders, so the checks use those.
    const real = async (path: string) =>
      (await canonicalPackageDirectory(root, resolve(root, path), refused))
        .directory;
    const orm = await real(tool.packageDirectory),
      driver = await real(tool.driverPackageDirectory);
    // TypeORM loads either driver from platform/PlatformTools.js in both releases.
    const resolution = async () => {
      const platform = join(orm, "platform");
      const resolver = createRequire(join(platform, "PlatformTools.js"));
      const entry = await realpath(resolver.resolve(name));
      const rel = relative(driver, entry);
      if (!rel || rel === ".." || rel.startsWith(`..${sep}`)) throw refused();
      const selection = await selectPackageDirectory(
        root,
        platform,
        name,
        refused,
      );
      if (
        !selection ||
        selection.directory !== driver ||
        (await realpath(selection.directory)) !== driver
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
          name,
          version: DRIVERS[name],
        },
      ],
      ...(onBytes ? { onBytes } : {}),
    });
    if ((await resolution()) !== before) throw refused();
    return Object.freeze({
      sha256: result.sha256,
      typeormDirectory: orm,
      driverDirectory: driver,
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
