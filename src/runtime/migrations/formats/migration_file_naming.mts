/** The file naming a configured migration format reads; plain SQL when none is set. */
import type {
  MigrationFormat,
  SqliteMigrationFormat,
} from "../../../project/configuration/configuration_migration_format.mjs";
import {
  PLAIN_SQL_MIGRATION_NAMING,
  type MigrationFileNaming,
} from "../migration_history.mjs";
import { D1_NAMING } from "./d1_format.mjs";
import { FLYWAY_NAMING } from "./flyway_format.mjs";
import { GOLANG_MIGRATE_NAMING } from "./golang_migrate_format.mjs";

export const migrationFileNaming = (
  format: MigrationFormat | SqliteMigrationFormat | null | undefined,
): MigrationFileNaming =>
  format?.kind === "d1"
    ? D1_NAMING
    : format?.kind === "golang-migrate"
      ? GOLANG_MIGRATE_NAMING
      : format?.kind === "flyway"
        ? FLYWAY_NAMING
        : PLAIN_SQL_MIGRATION_NAMING;
