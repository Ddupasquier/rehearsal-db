/** Stable package export; implementation belongs to migrations. */
export * from "./migrations/migration_history.mjs";
export {
  inspectPrisma8Migration,
  PRISMA8_ARTIFACT_LIMITS,
} from "./migrations/native/prisma8/prisma8_artifacts.mjs";
export type { Prisma8MigrationReview } from "./migrations/native/prisma8/prisma8_artifacts.mjs";
