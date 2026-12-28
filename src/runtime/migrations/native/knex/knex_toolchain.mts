/** Exact local Knex and driver resolution and complete copied runtime dependency closure. */
import { createRequire } from "node:module";
import { realpath } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { inspectNativeToolchain } from "../native_toolchain.mjs";
import { explainNativePackageLayout } from "../native_install_layout.mjs";
import {
  canonicalPackageDirectory,
  selectPackageDirectory,
} from "../native_package_links.mjs";
export interface KnexToolchainSelection {
  readonly packageDirectory: string;
  readonly driverPackageDirectory: string;
  /** The driver package Knex loads; `pg` when left out. */
  readonly driver?: "pg" | "mysql2";
}
/** Each qualified driver: the Knex dialect folder that loads it and its exact version. */
const DRIVERS = Object.freeze({
  pg: { dialect: "postgres", version: "8.23.1" },
  mysql2: { dialect: "mysql2", version: "3.25.0" },
} as const);
const invalid = (driver: keyof typeof DRIVERS = "pg") =>
  new Error(
    `Isolated Knex requires exact regular project-local Knex 3.3.0 and its resolved ${driver} ${DRIVERS[driver].version} dependency closure; no code, install or fallback was attempted.`,
  );
export const inspectKnexToolchain = async ({
  projectRoot,
  tool,
  onBytes,
}: {
  projectRoot: string;
  tool: KnexToolchainSelection;
  onBytes?: (path: string, bytes: Buffer) => Promise<void> | void;
}) => {
  const name = tool.driver ?? "pg";
  if (!Object.hasOwn(DRIVERS, name)) throw invalid();
  const { dialect: dialectFolder, version } = DRIVERS[name];
  const refused = () => invalid(name);
  try {
    const root = await realpath(projectRoot);
    // Configured folders may be package-manager links; the worker loads Knex,
    // and Knex resolves its driver, from the real folders, so the checks use those.
    const real = async (path: string) =>
      (await canonicalPackageDirectory(root, resolve(root, path), refused))
        .directory;
    const knex = await real(tool.packageDirectory),
      driver = await real(tool.driverPackageDirectory);
    const resolution = async () => {
      const dialect = join(knex, "lib", "dialects", dialectFolder);
      const resolver = createRequire(join(dialect, "index.js"));
      const entry = await realpath(resolver.resolve(name));
      const rel = relative(driver, entry);
      if (!rel || rel === ".." || rel.startsWith(`..${sep}`)) throw refused();
      const selection = await selectPackageDirectory(
        root,
        dialect,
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
          label: "knex",
          directory: tool.packageDirectory,
          name: "knex",
          version: "3.3.0",
        },
        {
          label: "driver",
          directory: tool.driverPackageDirectory,
          name,
          version,
        },
      ],
      ...(onBytes ? { onBytes } : {}),
    });
    if ((await resolution()) !== before) throw refused();
    return Object.freeze({
      sha256: result.sha256,
      knexDirectory: knex,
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
