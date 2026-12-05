import {
  getOperationCancellationSignal,
  throwIfOperationCancelled,
} from "../../../shared/cancellation.mjs";
/** Configuration-owned Prisma 8 source inspection through pinned, bounded SDK validation. */
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { resolve, relative, isAbsolute, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { loadRehearsalConfig } from "../../../project/configuration.mjs";
import { readPrisma8MigrationInventory } from "./prisma8/prisma8_inventory.mjs";
import {
  inspectPrisma8Toolchain,
  inspectPrisma8Contract,
} from "./prisma8/prisma8_toolchain.mjs";
import { parseNativeMigrationBinding } from "./native_migration_contract.mjs";
type Loaded = Pick<
  Awaited<ReturnType<typeof loadRehearsalConfig>>,
  "config" | "projectRoot" | "paths"
>;
export const readConfiguredPrisma8Source = async (
  loaded: Loaded,
  options: { directory?: string; contractFile?: string } = {},
) => {
  const tool = loaded.config.postgresql?.migrationTool;
  if (tool?.kind !== "prisma8")
    throw new Error("An explicit Prisma 8 tool selection is required.");
  const contractFile =
    options.contractFile ?? resolve(loaded.projectRoot, tool.contractFile);
  if (!options.contractFile) {
    const local = relative(loaded.projectRoot, contractFile);
    if (
      !local ||
      isAbsolute(local) ||
      local === ".." ||
      local.startsWith(`..${sep}`)
    )
      throw new Error(
        "The compiled Prisma 8 contract must remain inside its project.",
      );
  }
  throwIfOperationCancelled();
  const parent = getOperationCancellationSignal();
  const deadline = parent
    ? AbortSignal.any([parent, AbortSignal.timeout(120000)])
    : AbortSignal.timeout(120000);
  try {
    const toolchain = await inspectPrisma8Toolchain({
      projectRoot: loaded.projectRoot,
      tool,
      signal: deadline,
    });
    const inspected = new Map<
      string,
      Awaited<ReturnType<typeof inspectPrisma8Contract>>
    >();
    const inventory = await readPrisma8MigrationInventory(
      pathToFileURL(`${options.directory ?? loaded.paths.migrationDirectory}/`),
      {
        contractFile: pathToFileURL(contractFile),
        inspectContract: async (contractBytes) => {
          deadline.throwIfAborted();
          const sha = createHash("sha256").update(contractBytes).digest("hex");
          let result = inspected.get(sha);
          if (!result) {
            result = await inspectPrisma8Contract({
              toolchain,
              contractBytes,
              runtimeWorkdir: tmpdir(),
              signal: deadline,
            });
            inspected.set(sha, result);
          }
          return result;
        },
      },
    );
    if (
      (
        await inspectPrisma8Toolchain({
          projectRoot: loaded.projectRoot,
          tool,
          signal: deadline,
        })
      ).sha256 !== toolchain.sha256
    )
      throw new Error(
        "Prisma 8 toolchain changed during compiled contract validation.",
      );
    const binding = parseNativeMigrationBinding({
      ...inventory.binding,
      toolchainSha256: toolchain.sha256,
    });
    if (binding.kind !== "prisma8")
      throw new Error("Prisma 8 binding is required.");
    deadline.throwIfAborted();
    return { ...inventory, binding, toolchain };
  } catch (error) {
    throwIfOperationCancelled();
    if (deadline.aborted)
      throw new Error(
        "Prisma 8 compiled validation exceeded its 120-second bound.",
      );
    throw error;
  }
};
