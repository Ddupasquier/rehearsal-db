/** Exact local Knex/pg resolution and complete copied runtime dependency closure. */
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
}
const invalid = () =>
  new Error(
    "Isolated Knex requires exact regular project-local Knex 3.3.0 and its resolved pg 8.23.1 dependency closure; no code, install or fallback was attempted.",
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
  try {
    const root = await realpath(projectRoot);
    // Configured folders may be package-manager links; the worker loads Knex,
    // and Knex resolves pg, from the real folders, so the checks use those.
    const real = async (path: string) =>
      (await canonicalPackageDirectory(root, resolve(root, path), invalid))
        .directory;
    const knex = await real(tool.packageDirectory),
      pg = await real(tool.driverPackageDirectory);
    const resolution = async () => {
      const dialect = join(knex, "lib", "dialects", "postgres");
      const resolver = createRequire(join(dialect, "index.js"));
      const entry = await realpath(resolver.resolve("pg"));
      const rel = relative(pg, entry);
      if (!rel || rel === ".." || rel.startsWith(`..${sep}`)) throw invalid();
      const selection = await selectPackageDirectory(
        root,
        dialect,
        "pg",
        invalid,
      );
      if (
        !selection ||
        selection.directory !== pg ||
        (await realpath(selection.directory)) !== pg
      )
        throw invalid();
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
          name: "pg",
          version: "8.23.1",
        },
      ],
      ...(onBytes ? { onBytes } : {}),
    });
    if ((await resolution()) !== before) throw invalid();
    return Object.freeze({
      sha256: result.sha256,
      knexDirectory: knex,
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
      )) ?? invalid()
    );
  }
};
