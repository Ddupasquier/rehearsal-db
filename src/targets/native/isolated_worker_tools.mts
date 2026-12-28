/**
 * What the shared isolated worker needs from each tool: its trusted programs, the
 * package folders its child loads and the application name its connection carries.
 */
import { sep } from "node:path";
import type { AnyIsolatedMigrationTool } from "../../project/configuration/configuration_migration_tool.mjs";
import {
  KNEX_MYSQL_WORKER_PROGRAMS,
  KNEX_WORKER_PROGRAMS,
  type IsolatedWorkerPrograms,
} from "./knex/knex_worker_programs.mjs";
import { TYPEORM_WORKER_PROGRAMS } from "./typeorm/typeorm_worker_programs.mjs";
import { TYPEORM_WORKER_APPLICATION_NAME } from "./typeorm/typeorm_worker_child.mjs";

export interface IsolatedWorkerSpec {
  /** The database protocol the programs' one connection speaks. */
  readonly protocol: "postgresql" | "mysql";
  readonly programs: IsolatedWorkerPrograms;
  /** Package folders under /sdk, keyed as the initialization frame names them. */
  readonly directories: Readonly<Record<string, string>>;
  readonly applicationName: string;
  readonly workspacePrefix: string;
}

const sdk = (directory: string) => `/sdk/${directory.split(sep).join("/")}`;

export const isolatedWorkerSpec = (
  tool: AnyIsolatedMigrationTool,
): IsolatedWorkerSpec =>
  tool.kind === "knex"
    ? {
        // Knex resolves its driver from its own folder, so only Knex's is named.
        protocol: tool.driver === "mysql2" ? "mysql" : "postgresql",
        programs:
          tool.driver === "mysql2"
            ? KNEX_MYSQL_WORKER_PROGRAMS
            : KNEX_WORKER_PROGRAMS,
        directories: { knexDirectory: sdk(tool.packageDirectory) },
        applicationName: "rehearsal-knex-worker",
        workspacePrefix: ".knex-worker-",
      }
    : {
        protocol: "postgresql",
        programs: TYPEORM_WORKER_PROGRAMS,
        directories: {
          typeormDirectory: sdk(tool.packageDirectory),
          driverDirectory: sdk(tool.driverPackageDirectory),
        },
        applicationName: TYPEORM_WORKER_APPLICATION_NAME,
        workspacePrefix: ".typeorm-worker-",
      };
