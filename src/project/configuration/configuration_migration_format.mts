/**
 * A migration format whose SQL Rehearsal applies itself, writing that tool's own
 * history rows. Unlike `migrationTool`, no tool package or binary is pinned or run.
 */
import {
  assertKnownKeys,
  assertPlainObject,
} from "./configuration_validation.mjs";
import { normalizeMigrationTool } from "./configuration_migration_tool.mjs";

export interface DbmateMigrationFormat {
  readonly kind: "dbmate";
}

export interface GolangMigrateMigrationFormat {
  readonly kind: "golang-migrate";
}

export interface FlywayMigrationFormat {
  readonly kind: "flyway";
}

export type MigrationFormat =
  DbmateMigrationFormat | GolangMigrateMigrationFormat | FlywayMigrationFormat;

const FORMAT_KINDS: readonly MigrationFormat["kind"][] = [
  "dbmate",
  "golang-migrate",
  "flyway",
];

export const normalizeMigrationFormat = (
  value: unknown,
): MigrationFormat | null => {
  if (value === undefined) return null;
  const format = assertPlainObject(value, "config.postgresql.migrationFormat");
  assertKnownKeys(format, ["kind"], "config.postgresql.migrationFormat");
  const kind = FORMAT_KINDS.find((known) => known === format.kind);
  if (kind === undefined)
    throw new Error(
      'config.postgresql.migrationFormat.kind must be "dbmate", "golang-migrate" or "flyway", the formats Rehearsal reads so far.',
    );
  return Object.freeze({ kind });
};

/**
 * The `migrationTool` or `migrationFormat` field of `config.postgresql`. A pinned
 * tool and a format Rehearsal applies itself exclude each other.
 */
export const normalizeMigrationMethod = (postgresql: {
  readonly migrationTool?: unknown;
  readonly migrationFormat?: unknown;
}) => {
  const { migrationTool, migrationFormat } = postgresql;
  if (migrationTool !== undefined && migrationFormat !== undefined)
    throw new Error(
      "config.postgresql sets both migrationTool and migrationFormat. Keep migrationTool for a pinned tool that Rehearsal runs, or migrationFormat for SQL files Rehearsal applies itself.",
    );
  if (migrationTool !== undefined)
    return { migrationTool: normalizeMigrationTool(migrationTool)! };
  if (migrationFormat !== undefined)
    return { migrationFormat: normalizeMigrationFormat(migrationFormat)! };
  return {};
};
