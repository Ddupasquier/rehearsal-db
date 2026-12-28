/**
 * What the shared isolated worker needs from each tool: its trusted programs, the
 * package folders its child loads and the application name its connection carries.
 */
import { sep } from "node:path";
import type { AnyIsolatedMigrationTool } from "../../project/configuration/configuration_migration_tool.mjs";
import type { IsolatedProvider } from "../../runtime/migrations/native/isolated_migration_tools.mjs";
import {
  KNEX_MYSQL_WORKER_PROGRAMS,
  KNEX_WORKER_PROGRAMS,
  type IsolatedWorkerPrograms,
} from "./knex/knex_worker_programs.mjs";
import {
  TYPEORM_MARIADB_WORKER_PROGRAMS,
  TYPEORM_MYSQL_WORKER_PROGRAMS,
  TYPEORM_WORKER_PROGRAMS,
} from "./typeorm/typeorm_worker_programs.mjs";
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

const unqualified = () =>
  new Error(
    "This isolated migration tool is not qualified for the selected database.",
  );

/**
 * The worker for one tool on one database. A tool's driver serves either PostgreSQL
 * or the MySQL family, and the database must be one it serves. Knex's `mysql2`
 * programs are the same for MySQL and MariaDB, so its database may be left out;
 * TypeORM's differ, so there it must be named.
 */
export const isolatedWorkerSpec = (
  tool: AnyIsolatedMigrationTool,
  provider?: IsolatedProvider,
): IsolatedWorkerSpec => {
  const mysqlFamily = tool.driver === "mysql2";
  if (
    provider !== undefined &&
    (provider === "mysql" || provider === "mariadb") !== mysqlFamily
  )
    throw unqualified();
  if (tool.kind === "knex")
    return {
      // Knex resolves its driver from its own folder, so only Knex's is named.
      protocol: mysqlFamily ? "mysql" : "postgresql",
      programs: mysqlFamily ? KNEX_MYSQL_WORKER_PROGRAMS : KNEX_WORKER_PROGRAMS,
      directories: { knexDirectory: sdk(tool.packageDirectory) },
      applicationName: "rehearsal-knex-worker",
      workspacePrefix: ".knex-worker-",
    };
  if (mysqlFamily && provider !== "mysql" && provider !== "mariadb")
    throw unqualified();
  return {
    protocol: mysqlFamily ? "mysql" : "postgresql",
    programs: !mysqlFamily
      ? TYPEORM_WORKER_PROGRAMS
      : provider === "mariadb"
        ? TYPEORM_MARIADB_WORKER_PROGRAMS
        : TYPEORM_MYSQL_WORKER_PROGRAMS,
    directories: {
      typeormDirectory: sdk(tool.packageDirectory),
      driverDirectory: sdk(tool.driverPackageDirectory),
    },
    applicationName: TYPEORM_WORKER_APPLICATION_NAME,
    workspacePrefix: ".typeorm-worker-",
  };
};
