/** Private bounded messages for native SQLite jobs. */
import type { QualifiedSqliteVersion } from "./sqlite_qualification.mjs";
export interface SQLitePrivacyPolicy {
  readonly policyVersion: 1;
  readonly engine: "sqlite";
  readonly tables: readonly {
    readonly name: string;
    readonly columns: readonly {
      readonly name: string;
      readonly action: "KEEP" | "REPLACE";
      readonly value?: null | string | number;
    }[];
  }[];
}
export interface SqliteHistoryEntry {
  readonly filename: string;
  readonly sha256: string;
}
/** One file a migrate or draft job applies. */
export interface SqliteWorkerMigration {
  readonly filename: string;
  readonly sql: string;
  readonly sha256: string;
  /** Rehearsal's 14-digit version; Drizzle's row records it as `created_at`. */
  readonly version?: string;
}
/**
 * A migration format the worker applies itself, writing the tool's own history
 * rows: dbmate's schema_migrations, running only each file's up blocks, Flyway's
 * flyway_schema_history, running each versioned file as it is, or D1's
 * d1_migrations, running each numbered file as it is.
 */
export type SqliteWorkerMigrationFormat =
  "dbmate" | "flyway" | "d1" | "drizzle" | "prisma";
/**
 * Set for a Drizzle project that applies its migrations with better-sqlite3:
 * foreign keys stay on while the files run. Without it they are off, as with libsql.
 */
export type SqliteWorkerDrizzleDriver = "better-sqlite3";
export interface SqliteJournalIdentity {
  readonly dev: string;
  readonly ino: string;
  readonly birthtimeNs: string;
}
export type SqliteWorkerJob =
  | { readonly operation: "probe"; readonly maximumBytes: number }
  | {
      readonly operation: "snapshot";
      readonly sourceDatabase: string;
      readonly destinationDatabase: string;
      readonly policy: SQLitePrivacyPolicy;
      readonly history: readonly SqliteHistoryEntry[];
      readonly maximumBytes: number;
      readonly migrationFormat?: SqliteWorkerMigrationFormat;
      readonly drizzleDriver?: SqliteWorkerDrizzleDriver;
    }
  | {
      readonly operation: "migrate";
      readonly expectedJournal: SqliteJournalIdentity;
      readonly databasePath: string;
      readonly expectedHistory: readonly SqliteHistoryEntry[];
      readonly migrations: readonly SqliteWorkerMigration[];
      readonly maximumBytes: number;
      readonly migrationFormat?: SqliteWorkerMigrationFormat;
      readonly drizzleDriver?: SqliteWorkerDrizzleDriver;
    }
  | {
      /** Build a new database from migrations and fill it with synthetic rows. */
      readonly operation: "draft";
      readonly destinationDatabase: string;
      readonly migrations: readonly SqliteWorkerMigration[];
      readonly maximumBytes: number;
      readonly migrationFormat?: SqliteWorkerMigrationFormat;
      readonly drizzleDriver?: SqliteWorkerDrizzleDriver;
    }
  | {
      readonly operation: "verify";
      readonly exclusive?: boolean;
      readonly expectedHistory: readonly SqliteHistoryEntry[];
      readonly databasePath: string;
      readonly maximumBytes: number;
      readonly migrationFormat?: SqliteWorkerMigrationFormat;
      readonly drizzleDriver?: SqliteWorkerDrizzleDriver;
    };
export interface SqliteWorkerResult {
  readonly sqliteVersion: QualifiedSqliteVersion;
  readonly tableCount: number;
  readonly rowCount: number;
  readonly schemaSha256: string;
  readonly history: readonly SqliteHistoryEntry[];
  /**
   * Only when the job names a migration format: one entry per row of that tool's
   * history table, in order; empty when the table is absent. For dbmate an entry is
   * the version, for D1 the file name. For Flyway it is the SHA-256 of
   * `version:script:checksum:success`,
   * so a row's length never bounds the result. A value that is not a string of at
   * most 128 characters, or a table that cannot be read, is reported as "".
   */
  readonly toolHistory?: readonly string[];
  /** Only for `draft`: each table's columns, row count and up to three preview rows. */
  readonly draft?: { readonly tables: readonly SqliteDraftTable[] };
}
/** Values are synthetic or seeded by the project's own migrations; cells are shortened. */
export interface SqliteDraftTable {
  readonly name: string;
  readonly columns: readonly string[];
  readonly rowCount: number;
  /** The project's migrations already filled this table, so the draft added no rows. */
  readonly seeded: boolean;
  readonly rows: readonly (readonly (string | number | null)[])[];
}
/** Fixed words for why a migration statement failed; never SQL text or values. */
export const SQLITE_MIGRATION_FAILURE_REASONS = Object.freeze([
  "missing-table",
  "missing-column",
  "missing-index",
  "syntax",
  "already-exists",
  "duplicate-column",
  "alter-limitation",
  "not-allowed",
  "constraint",
  "size-limit",
  "type-mismatch",
  "section-statements",
  "foreign-key-check",
  "foreign-key-enforced",
  "foreign-key-commit",
  "other",
] as const);
export type SqliteMigrationFailureReason =
  (typeof SQLITE_MIGRATION_FAILURE_REASONS)[number];
/** Extended result codes a privacy policy decision can violate in the copied baseline. */
export const SQLITE_CONSTRAINT_NAMES: Readonly<Record<number, string>> =
  Object.freeze({
    275: "CHECK",
    787: "FOREIGN KEY",
    1299: "NOT NULL",
    1555: "PRIMARY KEY",
    2067: "UNIQUE",
    2579: "ROWID",
    3091: "column type",
  });
/**
 * A refusal the worker may report. Every field is a fixed word, a number, or a
 * file, table or column name the job itself supplied; the parent checks that.
 */
export type SqliteWorkerRefusal =
  | {
      readonly sqliteWorkerFailure: "migration";
      readonly filename: string;
      readonly sha256: string;
      /** 1-based, counting statements as SQLite reads them. */
      readonly statement: number;
      /** 1-based line of the statement's first token. */
      readonly line: number;
      /** SQLite's extended result code. */
      readonly errorCode: number;
      readonly reason: SqliteMigrationFailureReason;
    }
  | {
      readonly sqliteWorkerFailure: "policy-constraint";
      readonly table: string;
      readonly columns: readonly string[];
      readonly errorCode: number;
    };
export const SQLITE_WORKER_MAXIMUM_INPUT_BYTES = 8 * 1024 * 1024;
export const SQLITE_WORKER_MAXIMUM_ROWS = 100_000;
export const SQLITE_WORKER_MAXIMUM_TABLES = 256;
