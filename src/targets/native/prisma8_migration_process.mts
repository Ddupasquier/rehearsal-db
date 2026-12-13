import { getOperationCancellationSignal } from "../../shared/cancellation.mjs";
/** Replay compiled Prisma 8 JSON through a pinned SDK in the shared owned-process boundary. */
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Prisma8MigrationTool } from "../../project/configuration/configuration_migration_tool.mjs";
import type { Prisma8MigrationFileEntry } from "../../runtime/migrations/migration_identity.mjs";
import {
  parseNativeMigrationBinding,
  type NativeMigrationBinding,
} from "../../runtime/migrations/native/native_migration_contract.mjs";
import {
  readPrisma8CompiledFiles,
  parsePrisma8CompiledBundle,
} from "../../runtime/migrations/native/prisma8/prisma8_inventory.mjs";
import {
  inspectPrisma8Toolchain,
  prisma8MigrationWorkerArgs,
} from "../../runtime/migrations/native/prisma8/prisma8_toolchain.mjs";
import {
  deployNativeMigrations,
  type NativeMigrationPhase,
} from "./native_migration_process.mjs";
export const deployPrisma8Migrations = async (options: {
  phase: NativeMigrationPhase;
  projectRoot: string;
  tool: Prisma8MigrationTool;
  directory: string;
  contractFile: string;
  runtimeWorkdir: string;
  entries: readonly Prisma8MigrationFileEntry[];
  binding: NativeMigrationBinding;
  databaseUrl: string;
  assertOwnedTarget: () => string | Promise<string>;
  assertExpectedBaseline: () => Promise<void>;
}) => {
  const binding = parseNativeMigrationBinding(options.binding);
  if (binding.kind !== "prisma8")
    throw new Error(
      "Prisma 8 execution requires its exact compiled native binding.",
    );
  const signal = getOperationCancellationSignal();
  const toolchain = await inspectPrisma8Toolchain({
    projectRoot: options.projectRoot,
    tool: options.tool,
    ...(signal ? { signal } : {}),
  });
  return deployNativeMigrations({
    ...options,
    binding,
    recipe: {
      label: "Prisma 8 compiled migrate",
      prefix: ".prisma8-migrate-",
      preparedInputs: [],
      read: async (directory, onBytes) => {
        const inventory = parsePrisma8CompiledBundle(
          await readPrisma8CompiledFiles(pathToFileURL(`${directory}/`), {
            contractFile: pathToFileURL(
              resolve(directory) === resolve(options.directory)
                ? options.contractFile
                : join(directory, "contract.json"),
            ),
            ...(onBytes ? { onBytes } : {}),
          }),
        );
        return {
          entries: inventory.entries,
          binding: parseNativeMigrationBinding({
            ...inventory.binding,
            toolchainSha256: toolchain.sha256,
          }),
        };
      },
      inspect: (signal) =>
        inspectPrisma8Toolchain({
          projectRoot: options.projectRoot,
          tool: options.tool,
          ...(signal ? { signal } : {}),
        }),
      args: (_cliPath, workspace) =>
        prisma8MigrationWorkerArgs(
          toolchain,
          join(workspace, "migrations"),
          binding.storageHash,
        ),
      // The editor invokes Core with Electron's owned Node bootstrap. Its
      // compiled worker must retain that mode without inheriting ambient knobs.
      environment: () =>
        process.env.ELECTRON_RUN_AS_NODE === "1"
          ? { ELECTRON_RUN_AS_NODE: "1" }
          : {},
    },
  });
};
