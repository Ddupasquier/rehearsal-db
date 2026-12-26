/**
 * TypeORM runs in the same reviewed worker image, with the same limits, as Knex.
 * The kind keeps the two policies' digests apart, so a baseline records which
 * worker it was made for.
 */
import { createHash } from "node:crypto";
import { KNEX_WORKER_POLICY } from "../knex/knex_isolation_contract.mjs";
export const TYPEORM_WORKER_POLICY = Object.freeze({
  ...KNEX_WORKER_POLICY,
  kind: "typeorm-isolated-worker",
} as const);
export const TYPEORM_WORKER_POLICY_SHA256 = createHash("sha256")
  .update(JSON.stringify(TYPEORM_WORKER_POLICY))
  .digest("hex");
