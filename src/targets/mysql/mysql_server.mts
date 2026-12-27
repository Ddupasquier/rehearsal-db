/**
 * Purpose: The disposable MySQL 8.4 server the planned MySQL target runs: its pinned
 * image, the settings that keep the sandbox inert and bounded, and the exact Docker
 * and client arguments. Pure: nothing here starts a process, and no command is wired
 * to it yet. See docs/architecture.md, "MySQL target (planned)".
 */

/** MySQL Community Server 8.4 LTS, the official image's multi-platform index. */
export const MYSQL_IMAGE =
  "mysql:8.4@sha256:40cbe63f35f4ebcf8261d4bf3eceabce8a7d0043fef38b36315206a0c91a60ea";

/** MySQL 8.4's own default `sql_mode`. */
export const MYSQL_DEFAULT_SQL_MODE =
  "ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION";

const SQL_MODES = new Set([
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
  "TIME_TRUNCATE_FRACTIONAL",
  "ANSI",
  "TRADITIONAL",
]);

export interface MysqlServerSettings {
  /** Changes what a migration accepts, so a baseline records it. */
  readonly sqlMode: string;
  readonly collation: string;
  /** InnoDB buffer pool, in MiB. */
  readonly bufferPoolMiB: number;
}

export const DEFAULT_MYSQL_SERVER_SETTINGS: MysqlServerSettings = Object.freeze(
  {
    sqlMode: MYSQL_DEFAULT_SQL_MODE,
    collation: "utf8mb4_0900_ai_ci",
    bufferPoolMiB: 128,
  },
);

const fail = (message: string): never => {
  throw new Error(message);
};

/** Check settings before they reach a command line. */
export const assertMysqlServerSettings = (settings: MysqlServerSettings) => {
  const modes = settings.sqlMode === "" ? [] : settings.sqlMode.split(",");
  if (modes.some((mode) => !SQL_MODES.has(mode)))
    fail("MySQL sql_mode lists a mode MySQL 8.4 doesn't have.");
  if (new Set(modes).size !== modes.length)
    fail("MySQL sql_mode lists a mode twice.");
  if (!/^utf8mb4_[a-z0-9_]{1,56}$/u.test(settings.collation))
    fail("MySQL collation must be a utf8mb4 collation.");
  if (
    !Number.isInteger(settings.bufferPoolMiB) ||
    settings.bufferPoolMiB < 32 ||
    settings.bufferPoolMiB > 1024
  )
    fail("MySQL buffer pool must be a whole number of MiB from 32 to 1024.");
  return settings;
};

/**
 * The server's options: no scheduled events, no file import or export, no binary log
 * or performance schema, a bounded buffer pool, UTC, and an explicit character set,
 * collation and sql_mode.
 */
export const mysqlServerArguments = (
  settings: MysqlServerSettings = DEFAULT_MYSQL_SERVER_SETTINGS,
): readonly string[] => {
  assertMysqlServerSettings(settings);
  return [
    "--event-scheduler=OFF",
    "--local-infile=0",
    "--secure-file-priv=NULL",
    "--disable-log-bin",
    "--performance-schema=OFF",
    `--innodb-buffer-pool-size=${settings.bufferPoolMiB}M`,
    "--skip-name-resolve",
    "--default-time-zone=+00:00",
    "--character-set-server=utf8mb4",
    `--collation-server=${settings.collation}`,
    `--sql-mode=${settings.sqlMode}`,
  ];
};

const PROJECT_ID = /^[a-z0-9][a-z0-9-]{0,51}$/u;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/u;

/** The container, volume and label one project's sandbox owns. */
export const mysqlResourceNames = (projectId: string) => {
  if (!PROJECT_ID.test(projectId)) fail("MySQL project id is invalid.");
  return {
    container: `${projectId}-mysql`,
    volume: `${projectId}-mysql-data`,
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
export const mysqlEnvironmentFile = ({
  rootPassword,
  database,
  user,
  password,
}: MysqlCredentials) => {
  for (const secret of [rootPassword, password])
    if (!/^[A-Za-z0-9]{24,128}$/u.test(secret))
      fail("MySQL passwords must be 24 to 128 letters and digits.");
  if (!IDENTIFIER.test(database) || !IDENTIFIER.test(user) || user === "root")
    fail("MySQL database and user names must be plain identifiers.");
  return `MYSQL_ROOT_PASSWORD=${rootPassword}\nMYSQL_DATABASE=${database}\nMYSQL_USER=${user}\nMYSQL_PASSWORD=${password}\n`;
};

/** `docker run` for the sandbox on a loopback port; the image is never pulled here. */
export const mysqlRunArguments = ({
  projectId,
  port,
  environmentFile,
  settings = DEFAULT_MYSQL_SERVER_SETTINGS,
  image = MYSQL_IMAGE,
}: {
  readonly projectId: string;
  readonly port: number;
  readonly environmentFile: string;
  readonly settings?: MysqlServerSettings;
  readonly image?: string;
}): readonly string[] => {
  const names = mysqlResourceNames(projectId);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    fail("MySQL port must be from 1024 to 65535.");
  if (!/^mysql:8\.4(?:\.[0-9]+)?@sha256:[a-f0-9]{64}$/u.test(image))
    fail("MySQL image must be mysql:8.4 pinned by digest.");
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
    ...mysqlServerArguments(settings),
  ];
};

/**
 * Run the `mysql` client inside the container as root, reading SQL from stdin. The
 * password comes from the container's own environment, so it never appears in a
 * host process's arguments. The client stops at the first error and names its line.
 */
export const mysqlClientArguments = ({
  container,
  database,
}: {
  readonly container: string;
  readonly database: string;
}): readonly string[] => {
  if (!/^[a-z0-9][a-z0-9-]{0,57}-mysql$/u.test(container))
    fail("MySQL container name is invalid.");
  if (!IDENTIFIER.test(database))
    fail("MySQL database name must be a plain identifier.");
  return [
    "exec",
    "--interactive",
    container,
    "sh",
    "-c",
    `MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql --user=root --batch --raw --skip-column-names --default-character-set=utf8mb4 --database=${database}`,
  ];
};

/** `mysqladmin ping` inside the container, for readiness. */
export const mysqlReadinessArguments = (container: string) => [
  "exec",
  container,
  "sh",
  "-c",
  'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysqladmin --user=root --silent ping',
];
