/**
 * Purpose: The disposable server the MySQL and MariaDB targets run: each engine's
 * pinned image, the settings that keep the sandbox inert and bounded, and the exact
 * Docker and client arguments. Everything the two engines do differently is in their
 * `MysqlEngine` profile. Pure: nothing here starts a process. See
 * docs/architecture.md, "MySQL target" and "MariaDB target".
 */

/** MySQL Community Server 8.4 LTS, the official image's multi-platform index. */
export const MYSQL_IMAGE =
  "mysql:8.4@sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea";

/** MariaDB Community Server 11.8 LTS, the official image's multi-platform index. */
export const MARIADB_IMAGE =
  "mariadb:11.8@sha256:2b25eed044d8a905fc485627cd479a424b44561ae5f5a39b63cc3e89edbb20d8";

/** MySQL 8.4's own default `sql_mode`. */
export const MYSQL_DEFAULT_SQL_MODE =
  "ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION";

/** MariaDB 11.8's own default `sql_mode`. */
export const MARIADB_DEFAULT_SQL_MODE =
  "STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_AUTO_CREATE_USER,NO_ENGINE_SUBSTITUTION";

const SHARED_SQL_MODES = [
  "ALLOW_INVALID_DATES",
  "ANSI_QUOTES",
  "ERROR_FOR_DIVISION_BY_ZERO",
  "HIGH_NOT_PRECEDENCE",
  "IGNORE_SPACE",
  "NO_AUTO_VALUE_ON_ZERO",
  "NO_BACKSLASH_ESCAPES",
  "NO_DIR_IN_CREATE",
  "NO_ENGINE_SUBSTITUTION",
  "NO_UNSIGNED_SUBTRACTION",
  "NO_ZERO_DATE",
  "NO_ZERO_IN_DATE",
  "ONLY_FULL_GROUP_BY",
  "PAD_CHAR_TO_FULL_LENGTH",
  "PIPES_AS_CONCAT",
  "REAL_AS_FLOAT",
  "STRICT_ALL_TABLES",
  "STRICT_TRANS_TABLES",
  "ANSI",
  "TRADITIONAL",
];

export type MysqlEngineId = "mysql" | "mariadb";

/** What differs between the two engines of the MySQL family. */
export interface MysqlEngine {
  readonly id: MysqlEngineId;
  readonly label: "MySQL" | "MariaDB";
  /** The one release line each engine supports, recorded in baselines. */
  readonly version: "8.4" | "11.8";
  readonly image: string;
  readonly imagePattern: RegExp;
  readonly defaultSqlMode: string;
  readonly defaultCollation: string;
  /**
   * Modes the engine has. MariaDB's compatibility modes, such as ORACLE, change the
   * SQL parser itself and are left out.
   */
  readonly sqlModes: ReadonlySet<string>;
  /** Databases the server keeps for itself. */
  readonly systemDatabases: ReadonlySet<string>;
  /** Options that switch off SQL file import and export and the binary log. */
  readonly isolationArguments: readonly string[];
  readonly client: "mysql" | "mariadb";
  /** Client options beyond the shared ones. */
  readonly clientOptions: readonly string[];
  /** More client options for a login over TCP inside the container. */
  readonly loopbackClientOptions: readonly string[];
  readonly admin: "mysqladmin" | "mariadb-admin";
  /** The official image reads `<prefix>_ROOT_PASSWORD` and the rest on first start. */
  readonly environmentPrefix: "MYSQL" | "MARIADB";
  /** Suffix of the container and volume names, as in `<project>-mysql-data`. */
  readonly resourceSuffix: "mysql" | "mariadb";
}

export const MYSQL_ENGINE: MysqlEngine = Object.freeze({
  id: "mysql",
  label: "MySQL",
  version: "8.4",
  image: MYSQL_IMAGE,
  imagePattern: /^mysql:8\.4(?:\.[0-9]+)?@sha256:[a-f0-9]{64}$/u,
  defaultSqlMode: MYSQL_DEFAULT_SQL_MODE,
  defaultCollation: "utf8mb4_0900_ai_ci",
  sqlModes: new Set([...SHARED_SQL_MODES, "TIME_TRUNCATE_FRACTIONAL"]),
  systemDatabases: new Set([
    "mysql",
    "sys",
    "information_schema",
    "performance_schema",
  ]),
  isolationArguments: ["--secure-file-priv=NULL", "--disable-log-bin"],
  client: "mysql",
  clientOptions: [],
  loopbackClientOptions: [],
  admin: "mysqladmin",
  environmentPrefix: "MYSQL",
  resourceSuffix: "mysql",
});

export const MARIADB_ENGINE: MysqlEngine = Object.freeze({
  id: "mariadb",
  label: "MariaDB",
  version: "11.8",
  image: MARIADB_IMAGE,
  imagePattern: /^mariadb:11\.8(?:\.[0-9]+)?@sha256:[a-f0-9]{64}$/u,
  defaultSqlMode: MARIADB_DEFAULT_SQL_MODE,
  defaultCollation: "utf8mb4_uca1400_ai_ci",
  sqlModes: new Set([
    ...SHARED_SQL_MODES,
    "EMPTY_STRING_IS_NULL",
    "IGNORE_BAD_TABLE_OPTIONS",
    "NO_AUTO_CREATE_USER",
    "SIMULTANEOUS_ASSIGNMENT",
    "TIME_ROUND_FRACTIONAL",
  ]),
  systemDatabases: new Set([
    "mysql",
    "sys",
    "information_schema",
    "performance_schema",
  ]),
  // MariaDB has no NULL setting for secure_file_priv: an empty folder owned by root
  // that the server can't write leaves no file to read and nowhere to write one.
  isolationArguments: [
    "--secure-file-priv=/docker-entrypoint-initdb.d",
    "--skip-log-bin",
  ],
  client: "mariadb",
  // The client would otherwise print the failed statement, which may hold row values.
  clientOptions: ["--skip-print-query-on-error"],
  // The client can't check the server's own certificate when the password comes from
  // the environment, and says so on every call. On loopback there is nothing to check.
  loopbackClientOptions: ["--skip-ssl-verify-server-cert"],
  admin: "mariadb-admin",
  environmentPrefix: "MARIADB",
  resourceSuffix: "mariadb",
});

export const mysqlEngine = (id: MysqlEngineId): MysqlEngine =>
  id === "mariadb" ? MARIADB_ENGINE : MYSQL_ENGINE;

/**
 * The longest project id an engine accepts, so `<id>-<suffix>-data` stays within
 * Docker's 63-character name limit.
 */
export const mysqlMaximumProjectIdLength = (engine: MysqlEngine): number =>
  63 - `-${engine.resourceSuffix}-data`.length;

export interface MysqlServerSettings {
  /** Changes what a migration accepts, so a baseline records it. */
  readonly sqlMode: string;
  readonly collation: string;
  /** InnoDB buffer pool, in MiB. */
  readonly bufferPoolMiB: number;
}

/** The engine's own defaults, with a 128 MiB buffer pool. */
export const defaultMysqlServerSettings = (
  engine: MysqlEngine = MYSQL_ENGINE,
): MysqlServerSettings =>
  Object.freeze({
    sqlMode: engine.defaultSqlMode,
    collation: engine.defaultCollation,
    bufferPoolMiB: 128,
  });

export const DEFAULT_MYSQL_SERVER_SETTINGS: MysqlServerSettings =
  defaultMysqlServerSettings(MYSQL_ENGINE);

const fail = (message: string): never => {
  throw new Error(message);
};

/** Check settings before they reach a command line. */
export const assertMysqlServerSettings = (
  settings: MysqlServerSettings,
  engine: MysqlEngine = MYSQL_ENGINE,
) => {
  const modes = settings.sqlMode === "" ? [] : settings.sqlMode.split(",");
  if (modes.some((mode) => !engine.sqlModes.has(mode)))
    fail(
      `${engine.label} sql_mode lists a mode ${engine.label} ${engine.version} doesn't have.`,
    );
  if (new Set(modes).size !== modes.length)
    fail(`${engine.label} sql_mode lists a mode twice.`);
  if (!/^utf8mb4_[a-z0-9_]{1,56}$/u.test(settings.collation))
    fail(`${engine.label} collation must be a utf8mb4 collation.`);
  if (
    !Number.isInteger(settings.bufferPoolMiB) ||
    settings.bufferPoolMiB < 32 ||
    settings.bufferPoolMiB > 1024
  )
    fail(
      `${engine.label} buffer pool must be a whole number of MiB from 32 to 1024.`,
    );
  return settings;
};

/**
 * The server's options: no scheduled events, no file import or export, no binary log
 * or performance schema, a bounded buffer pool, UTC, and an explicit character set,
 * collation and sql_mode.
 */
export const mysqlServerArguments = (
  settings: MysqlServerSettings = DEFAULT_MYSQL_SERVER_SETTINGS,
  engine: MysqlEngine = MYSQL_ENGINE,
): readonly string[] => {
  assertMysqlServerSettings(settings, engine);
  return [
    "--event-scheduler=OFF",
    "--local-infile=0",
    ...engine.isolationArguments,
    "--performance-schema=OFF",
    `--innodb-buffer-pool-size=${settings.bufferPoolMiB}M`,
    "--skip-name-resolve",
    "--default-time-zone=+00:00",
    "--character-set-server=utf8mb4",
    `--collation-server=${settings.collation}`,
    `--sql-mode=${settings.sqlMode}`,
  ];
};

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/u;

/** The container, volume and label one project's sandbox owns. */
export const mysqlResourceNames = (
  projectId: string,
  engine: MysqlEngine = MYSQL_ENGINE,
) => {
  const maximum = mysqlMaximumProjectIdLength(engine);
  if (!new RegExp(`^[a-z0-9][a-z0-9-]{0,${maximum - 1}}$`, "u").test(projectId))
    fail(`${engine.label} project id is invalid.`);
  return {
    container: `${projectId}-${engine.resourceSuffix}`,
    volume: `${projectId}-${engine.resourceSuffix}-data`,
    label: `com.rehearsal-db.project=${projectId}`,
  } as const;
};

export interface MysqlCredentials {
  readonly rootPassword: string;
  readonly database: string;
  readonly user: string;
  readonly password: string;
}

/**
 * The owner-only `--env-file` text the official image reads on first start: the root
 * password, and the database and application user it creates. Docker reads each line
 * as it is, so values are limited to characters that need no quoting.
 */
export const mysqlEnvironmentFile = (
  { rootPassword, database, user, password }: MysqlCredentials,
  engine: MysqlEngine = MYSQL_ENGINE,
) => {
  for (const secret of [rootPassword, password])
    if (!/^[A-Za-z0-9]{24,128}$/u.test(secret))
      fail(`${engine.label} passwords must be 24 to 128 letters and digits.`);
  if (!IDENTIFIER.test(database) || !IDENTIFIER.test(user) || user === "root")
    fail(`${engine.label} database and user names must be plain identifiers.`);
  const prefix = engine.environmentPrefix;
  return `${prefix}_ROOT_PASSWORD=${rootPassword}\n${prefix}_DATABASE=${database}\n${prefix}_USER=${user}\n${prefix}_PASSWORD=${password}\n`;
};

/** `docker run` for the sandbox on a loopback port; the image is never pulled here. */
export const mysqlRunArguments = ({
  projectId,
  port,
  environmentFile,
  settings,
  engine = MYSQL_ENGINE,
  image = engine.image,
}: {
  readonly projectId: string;
  readonly port: number;
  readonly environmentFile: string;
  readonly settings?: MysqlServerSettings;
  readonly engine?: MysqlEngine;
  readonly image?: string;
}): readonly string[] => {
  const names = mysqlResourceNames(projectId, engine);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    fail(`${engine.label} port must be from 1024 to 65535.`);
  if (!engine.imagePattern.test(image))
    fail(
      `${engine.label} image must be ${engine.id}:${engine.version} pinned by digest.`,
    );
  return [
    "run",
    "--detach",
    "--pull=never",
    "--name",
    names.container,
    "--label",
    names.label,
    "--publish",
    `127.0.0.1:${port}:3306`,
    "--env-file",
    environmentFile,
    "--volume",
    `${names.volume}:/var/lib/mysql`,
    image,
    ...mysqlServerArguments(
      settings ?? defaultMysqlServerSettings(engine),
      engine,
    ),
  ];
};

const containerPattern = (engine: MysqlEngine) =>
  new RegExp(`^[a-z0-9][a-z0-9-]{0,57}-${engine.resourceSuffix}$`, "u");

/**
 * Run the engine's client inside the container as root, reading SQL from stdin. The
 * password comes from the container's own environment, so it never appears in a
 * host process's arguments. The client stops at the first error and names its line.
 */
export const mysqlClientArguments = ({
  container,
  database,
  engine = MYSQL_ENGINE,
}: {
  readonly container: string;
  readonly database: string;
  readonly engine?: MysqlEngine;
}): readonly string[] => {
  if (!containerPattern(engine).test(container))
    fail(`${engine.label} container name is invalid.`);
  if (!IDENTIFIER.test(database))
    fail(`${engine.label} database name must be a plain identifier.`);
  return [
    "exec",
    "--interactive",
    container,
    "sh",
    "-c",
    `MYSQL_PWD="$${engine.environmentPrefix}_ROOT_PASSWORD" exec ${[
      engine.client,
      "--user=root",
      "--batch",
      "--raw",
      "--skip-column-names",
      "--default-character-set=utf8mb4",
      ...engine.clientOptions,
      `--database=${database}`,
    ].join(" ")}`,
  ];
};

/** The admin tool's `ping` inside the container, for readiness. */
export const mysqlReadinessArguments = (
  container: string,
  engine: MysqlEngine = MYSQL_ENGINE,
) => [
  "exec",
  container,
  "sh",
  "-c",
  `MYSQL_PWD="$${engine.environmentPrefix}_ROOT_PASSWORD" exec ${engine.admin} --user=root --silent ping`,
];

/** The application user over TCP, as the application will connect. */
export const mysqlApplicationPingArguments = (
  container: string,
  engine: MysqlEngine = MYSQL_ENGINE,
) => {
  const prefix = engine.environmentPrefix;
  return [
    "exec",
    container,
    "sh",
    "-c",
    `MYSQL_PWD="$${prefix}_PASSWORD" exec ${engine.admin} --protocol=TCP --host=127.0.0.1 --user="$${prefix}_USER" --silent ping`,
  ];
};
