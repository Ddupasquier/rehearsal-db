/** TypeORM's trusted worker programs: the shared bootstrap and protocol, its own child. */
import { KNEX_WORKER_PROTOCOL_SOURCE } from "../../../runtime/migrations/native/knex/knex_worker_protocol.mjs";
import { isolatedWorkerBootstrapSource } from "../knex/knex_worker_bootstrap.mjs";
import type { IsolatedWorkerPrograms } from "../knex/knex_worker_programs.mjs";
import {
  TYPEORM_WORKER_CHILD_SOURCE,
  typeormMysqlWorkerChildSource,
} from "./typeorm_worker_child.mjs";

/** The package folders the child loads, as the initialization frame names them. */
export const TYPEORM_WORKER_DIRECTORY_KEYS = Object.freeze([
  "typeormDirectory",
  "driverDirectory",
] as const);

export const TYPEORM_WORKER_PROGRAMS: IsolatedWorkerPrograms = Object.freeze([
  [
    "bootstrap.mjs",
    isolatedWorkerBootstrapSource(TYPEORM_WORKER_DIRECTORY_KEYS),
  ],
  ["child.mjs", TYPEORM_WORKER_CHILD_SOURCE],
  ["protocol.mjs", KNEX_WORKER_PROTOCOL_SOURCE],
] as const);

/**
 * TypeORM's programs for a MySQL or a MariaDB target. The bootstrap listens on the
 * worker's loopback interface, as Knex's does there; the child names the engine,
 * because TypeORM has a driver type for each.
 */
const mysqlPrograms = (engine: "mysql" | "mariadb"): IsolatedWorkerPrograms =>
  Object.freeze([
    [
      "bootstrap.mjs",
      isolatedWorkerBootstrapSource(TYPEORM_WORKER_DIRECTORY_KEYS, "mysql"),
    ],
    ["child.mjs", typeormMysqlWorkerChildSource(engine)],
    ["protocol.mjs", KNEX_WORKER_PROTOCOL_SOURCE],
  ] as const);
export const TYPEORM_MYSQL_WORKER_PROGRAMS = mysqlPrograms("mysql");
export const TYPEORM_MARIADB_WORKER_PROGRAMS = mysqlPrograms("mariadb");
