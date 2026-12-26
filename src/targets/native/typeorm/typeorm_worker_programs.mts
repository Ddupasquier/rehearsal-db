/** TypeORM's trusted worker programs: the shared bootstrap and protocol, its own child. */
import { KNEX_WORKER_PROTOCOL_SOURCE } from "../../../runtime/migrations/native/knex/knex_worker_protocol.mjs";
import { isolatedWorkerBootstrapSource } from "../knex/knex_worker_bootstrap.mjs";
import type { IsolatedWorkerPrograms } from "../knex/knex_worker_programs.mjs";
import { TYPEORM_WORKER_CHILD_SOURCE } from "./typeorm_worker_child.mjs";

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
