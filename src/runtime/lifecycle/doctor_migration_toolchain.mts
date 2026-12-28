/**
 * Purpose: Doctor's check of the configured native migration tool's install. It
 * runs the same read-only verifier `baseline create` and `run` use, so doctor is
 * not READY for an install a run would refuse: Yarn Plug'n'Play, a link Rehearsal
 * does not follow, a missing required package or an unsupported version. Nothing
 * is installed, and no tool code is loaded.
 */

import type {
  MysqlMigrationTool,
  NativeMigrationTool,
} from "../../project/configuration/configuration_migration_tool.mjs";
import { inspectDrizzleToolchain } from "../migrations/native/drizzle/drizzle_toolchain.mjs";
import { inspectKnexToolchain } from "../migrations/native/knex/knex_toolchain.mjs";
import { inspectTypeormToolchain } from "../migrations/native/typeorm/typeorm_toolchain.mjs";
import { inspectPrismaToolchain } from "../migrations/native/prisma/prisma_toolchain.mjs";
import { inspectPrisma8Toolchain } from "../migrations/native/prisma8/prisma8_toolchain.mjs";
import { RehearsalError } from "../../shared/diagnostics.mjs";
import { DoctorCheckFailure } from "./doctor_command_checks.mjs";

/** A pinned tool on any database it is configured for. */
type ConfiguredMigrationTool = NativeMigrationTool | MysqlMigrationTool;

/** What the check verifies for each tool, in the configured versions. */
const describe = (tool: ConfiguredMigrationTool): string => {
  switch (tool.kind) {
    case "prisma":
      return `Prisma ${tool.version} and its schema engine`;
    case "prisma8":
      return `Prisma ${tool.ormVersion} and its PostgreSQL packages`;
    case "drizzle":
      return `Drizzle Kit ${tool.kitVersion}, Drizzle ORM ${tool.ormVersion} and pg ${tool.driverVersion}`;
    case "knex":
      return `Knex ${tool.version} and ${tool.driver} ${tool.driverVersion}`;
    case "typeorm":
      return `TypeORM ${tool.version} and ${tool.driver} ${tool.driverVersion}`;
  }
};

const verify = async (projectRoot: string, tool: ConfiguredMigrationTool) => {
  switch (tool.kind) {
    case "prisma":
      return inspectPrismaToolchain({
        projectRoot,
        packageDirectory: tool.packageDirectory,
      });
    case "prisma8":
      return inspectPrisma8Toolchain({ projectRoot, tool });
    case "drizzle":
      return inspectDrizzleToolchain({ projectRoot, tool });
    case "knex":
      return inspectKnexToolchain({ projectRoot, tool });
    case "typeorm":
      return inspectTypeormToolchain({ projectRoot, tool });
  }
};

export const MIGRATION_TOOLCHAIN_REMEDIATION =
  "Install the configured versions of the migration tool inside the project with your package manager, then run rehearsal doctor again.";

/** Verify the configured tool's packages; return what passed, or throw with the fix. */
export const checkMigrationToolchain = async ({
  projectRoot,
  tool,
}: {
  readonly projectRoot: string;
  readonly tool: ConfiguredMigrationTool;
}): Promise<string> => {
  try {
    await verify(projectRoot, tool);
  } catch (error) {
    // The run's own explanation, such as the missing packages and the command
    // that adds them, or the Plug'n'Play setting to change.
    if (error instanceof RehearsalError)
      throw new DoctorCheckFailure(
        error.message,
        error.suggestions.join(" ") || MIGRATION_TOOLCHAIN_REMEDIATION,
      );
    throw new DoctorCheckFailure(
      error instanceof Error ? error.message : String(error),
      MIGRATION_TOOLCHAIN_REMEDIATION,
    );
  }
  return `${describe(tool)} are installed in the project and verified; no tool code was loaded`;
};
