/** Public configuration types, format version, and stable defaults. */

export type RehearsalConfigVersion = 1;

export type RunPersistenceMode =
  "keep-until-stop" | "stop-after-run" | "discard-after-run";
export type OpenPersistenceMode =
  | "keep-until-stop"
  | "stop-on-application-exit"
  | "discard-on-application-exit";

export type ApplicationRequiredService =
  | "database"
  | "auth"
  | "storage"
  | "postgrest"
  | "gateway"
  | "mail"
  | "studio"
  | "realtime"
  | "edge-functions"
  | "analytics"
  | "image-transforms";

export interface RehearsalResourcePolicy {
  /** Optional verified local restore stream cache; never reuses an unverified target. */
  restoreCache?: {
    enabled: boolean;
    maximumBytes?: number;
    minimumFreeBytes?: number;
  };
  /** Opt-in measured memory/container headroom, rechecked under the shared lifecycle lease. */
  capacityAdmission?: {
    enabled: boolean;
    hostReserveBytes?: number;
    engineReserveBytes?: number;
    maximumRunningContainers?: number;
    targetMemoryBytes?: {
      postgresql: number;
      supabaseApplication: number;
      supabaseFull: number;
    };
  };
  /** Cooperatively serialize participating local runtime lifecycle phases. */
  workloadQueue?: { enabled: boolean; waitTimeoutSeconds?: number };
  /** Review cutoff based on container start/stop, not application or database use. */
  staleAfterSeconds?: number | null;
  /** Advisory limit; retained databases are never automatically deleted. */
  retainedEnvironmentCount?: number;
  /** Hard limit on measured owned volume bytes; unknown measurements refuse startup. */
  maximumBytes?: number | null;
  /** Offer a due preview on inspection; never installs a timer or deletes data. */
  cleanupSchedule?: "manual" | "daily-preview" | "weekly-preview";
}

export interface RehearsalConfig {
  schemaVersion: RehearsalConfigVersion;
  project: { name: string };
  supabase?: {
    workdir: string;
    migrationDirectory: string;
    rehearsalConfig: string;
    runtimeWorkdir: string;
    serviceProfile?: "application" | "full";
    authentication?: {
      enableLocalSignup: true;
      environmentFile: string;
      providers: Array<{
        name: "google" | "github";
        clientIdEnvironmentVariable: string;
        clientSecretEnvironmentVariable: string;
        skipNonceCheck?: boolean;
        emailOptional?: boolean;
      }>;
    };
    serviceEnvironmentFile?: string;
    serviceEnvironmentVariables?: string[];
  };
  postgresql?: {
    migrationDirectory: string;
    /** Explicit pinned native tool; omission retains timestamped SQL behavior. */
    migrationTool?: import("./configuration_migration_tool.mjs").NativeMigrationTool;
    /** SQL files in a tool's format that Rehearsal applies itself; excludes `migrationTool`. */
    migrationFormat?: import("./configuration_migration_format.mjs").MigrationFormat;
    runtimeWorkdir?: string;
    image?: string;
    database?: string;
    user?: string;
  };
  baseline: {
    artifactDirectory?: string;
    sanitizationPolicy: string;
  };
  /** Embedded SQLite target. No server, port, container, or external extension. */
  sqlite?: {
    sourceDatabase: string;
    migrationDirectory: string;
    /** dbmate, Flyway or Cloudflare D1 SQL files that Rehearsal applies itself, writing the tool's history rows. */
    migrationFormat?: import("./configuration_migration_format.mjs").SqliteMigrationFormat;
    runtimeWorkdir?: string;
    /** Optional; any qualified SQLite runs regardless of this value. */
    expectedVersion?: "3.53.4" | "3.54.1";
    maximumBytes?: number;
    timeoutSeconds?: number;
  };
  /**
   * MySQL 8.4 LTS in one disposable container from the pinned official image. Plain
   * timestamped SQL files, Prisma Migrate or Drizzle Kit files with `migrationFormat`,
   * or the project's own Knex or TypeORM migrations with `migrationTool`; `sqlMode`
   * and `collation` are recorded in baselines.
   */
  mysql?: {
    migrationDirectory: string;
    /**
     * A pinned tool whose migrations are project code, run only in the isolated
     * worker: Knex 3.3.0, or TypeORM 1.1.4 or 0.3.31, with mysql2 3.25.0. Excludes
     * `migrationFormat`.
     */
    migrationTool?: import("./configuration_migration_tool.mjs").MysqlMigrationTool;
    /**
     * Prisma Migrate folders or a Drizzle Kit journal that Rehearsal applies itself,
     * writing the tool's own history rows. Leave it out for plain SQL files.
     */
    migrationFormat?: import("./configuration_migration_format.mjs").MysqlMigrationFormat;
    runtimeWorkdir?: string;
    /** Default `app`. */
    database?: string;
    /** The application's own user, default `rehearsal`; never `root`. */
    user?: string;
    /** Comma-separated MySQL 8.4 modes; defaults to the server's own. */
    sqlMode?: string;
    /** A utf8mb4 collation, default `utf8mb4_0900_ai_ci`. */
    collation?: string;
    /** InnoDB buffer pool in MiB, 32 to 1024, default 128. */
    bufferPoolMiB?: number;
  };
  /**
   * MariaDB 11.8 LTS in one disposable container from the pinned official image. The
   * same keys as `mysql`, with MariaDB's own defaults.
   */
  mariadb?: {
    migrationDirectory: string;
    /** As for `mysql`: Knex or TypeORM with mysql2 3.25.0, run in the isolated worker. */
    migrationTool?: import("./configuration_migration_tool.mjs").MysqlMigrationTool;
    /** As for `mysql`: Prisma Migrate or Drizzle Kit files, or plain SQL when left out. */
    migrationFormat?: import("./configuration_migration_format.mjs").MysqlMigrationFormat;
    runtimeWorkdir?: string;
    /** Default `app`. */
    database?: string;
    /** The application's own user, default `rehearsal`; never `root`. */
    user?: string;
    /** Comma-separated MariaDB 11.8 modes; defaults to the server's own. */
    sqlMode?: string;
    /** A utf8mb4 collation, default `utf8mb4_uca1400_ai_ci`. */
    collation?: string;
    /** InnoDB buffer pool in MiB, 32 to 1024, default 128. */
    bufferPoolMiB?: number;
  };
  containerRuntime?: {
    autoStartColima?: boolean;
    stopOwnedColimaWhenIdle?: boolean;
    diskWarningPercent?: number;
    minimumFreeBytes?: number;
  };
  lifecycle?: {
    run?: RunPersistenceMode;
    open?: OpenPersistenceMode;
    /** Foreground open only; requires explicit application activity and a stop/discard-on-application-exit mode. */
    openIdleTimeoutSeconds?: number | null;
  };
  cleanup?: { retainBaselineGenerations?: number };
  resources?: RehearsalResourcePolicy;
  /** Reviewed subsets of configured targets; selection itself is read-only. */
  profiles?: Array<{
    name: string;
    targets: string[];
    applicationUrl?: string;
  }>;
  preparation?: {
    sourcePolicy: string;
    /** Optional reviewed sampling and fidelity policy; omission keeps full extraction. */
    shapePolicy?: string;
    privacyKey: string;
    batchRows?: number;
    maximumRows?: number;
    maximumBytes?: number;
    diskHeadroomBytes?: number;
  };
  runtimePolicy?: string;
  identityPolicy?: string;
  dependentTargets?: Array<{
    name: string;
    configPath: string;
    prepareCommand?: string;
  }>;
  application: {
    /** Declare proof dependencies so excluded services fail before startup. */
    requiredServices?: ApplicationRequiredService[];
    startCommand: string;
    proofCommand: string;
    /** `print-tail` prints a masked tail of a failed proof; only for output that is safe to show. Default `private`. */
    proofOutput?: "private" | "print-tail";
    environmentFile?: string;
    environmentVariables?: Record<string, string>;
    readiness?: {
      url: string;
      expectedStatus: number;
      timeoutSeconds?: number;
    };
    /** An application-owned schema-1 busy/sequence route on the readiness origin. */
    activity?: { url: string | null } | null;
    httpProofs?: Array<{
      name: string;
      kind: "positive" | "negative";
      url: string;
      method?: string;
      expectedStatus: number;
      json?: {
        path: string[];
        equals?: unknown;
        notEquals?: unknown;
        minimumItems?: number;
      };
    }>;
    runtimeAdapter?: string;
  };
  runtime: {
    /** Friendly label only; never changes Docker ownership or the project ID. */
    displayName?: string;
    /** Refuse reset, run, migrate, and discard until explicitly unprotected. */
    protected?: boolean;
    applicationUrl?: string;
    /** Exact lowercase/digit/hyphen ownership ID: 2–40 Supabase, 2–52 MySQL, 2–50 MariaDB, 2–63 PostgreSQL. */
    projectId?: string;
  } & (
    | {
        target?: "supabase" | "postgresql" | "mysql" | "mariadb";
        apiPort?: number;
        databasePort: number;
        studioPort?: number;
      }
    | {
        target: "sqlite";
        apiPort?: never;
        databasePort?: never;
        studioPort?: never;
      }
  );
  safety?: {
    allowedHosts?: string[];
    blockedEnvironmentVariables?: string[];
    authenticationProviders?: string[];
    hostedAccess?: "disabled";
    outboundNetwork?: "deny";
  };
  verification?: { commands?: string[] };
}

export const REHEARSAL_CONFIG_VERSION = 1;

export const REHEARSAL_DEFAULTS = Object.freeze({
  baseline: Object.freeze({ artifactDirectory: ".rehearsal" }),
  containerRuntime: Object.freeze({
    autoStartColima: false,
    stopOwnedColimaWhenIdle: false,
    diskWarningPercent: 80,
    minimumFreeBytes: 2 * 1024 * 1024 * 1024,
    supabaseMinimumFreeBytes: 8 * 1024 * 1024 * 1024,
  }),
  lifecycle: Object.freeze({
    run: "stop-after-run" as RunPersistenceMode,
    open: "stop-on-application-exit" as OpenPersistenceMode,
    openIdleTimeoutSeconds: null,
  }),
  cleanup: Object.freeze({ retainBaselineGenerations: 1 }),
  resources: Object.freeze({
    staleAfterSeconds: null,
    retainedEnvironmentCount: 2,
    maximumBytes: null,
    cleanupSchedule: "manual",
  }),
  runtime: Object.freeze({
    applicationUrl: "http://localhost:5175",
    projectId: "rehearsal-local",
  }),
  safety: Object.freeze({
    allowedHosts: Object.freeze(["127.0.0.1", "::1", "localhost"]),
    blockedEnvironmentVariables: Object.freeze([
      "DATABASE_URL",
      "PGHOST",
      "PGPASSWORD",
      "PGPORT",
      "PGUSER",
      "SUPABASE_ACCESS_TOKEN",
      "SUPABASE_DB_PASSWORD",
      "SUPABASE_PROJECT_ID",
    ]),
    hostedAccess: "disabled",
    outboundNetwork: "deny",
  }),
});

export const defineRehearsalConfig = <const Config extends RehearsalConfig>(
  config: Config,
): Config => config;
