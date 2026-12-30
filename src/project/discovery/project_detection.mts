/** Inspect project-local files used to render a conservative starter config. */

import { constants } from "node:fs";
import { open, readFile, readdir, stat } from "node:fs/promises";
import { basename, dirname, extname, join, posix, resolve } from "node:path";
import { RehearsalError } from "../../shared/diagnostics.mjs";
import {
  detectMigrationTools,
  detectMysqlMigrationTools,
} from "./project_migration_tool_detection.mjs";
import type {
  DetectedMigrationTool,
  DetectedMysqlMigrationTool,
  MigrationToolHints,
} from "./project_migration_tool_detection.mjs";
import {
  detectMigrationFormats,
  isSqliteMigrationFormat,
} from "./project_migration_format_detection.mjs";
import type { DetectedMigrationFormat } from "./project_migration_format_detection.mjs";
import {
  detectD1MigrationFormat,
  findLocalD1Databases,
} from "./project_d1_detection.mjs";
import {
  detectDrizzleSqliteMigrationFormat,
  drizzleSqliteDatabase,
} from "./project_drizzle_sqlite_detection.mjs";
import {
  PRISMA_CONFIGS,
  detectPrismaSqliteMigrationFormat,
  prismaConfigFacts,
  prismaSchemaDatabase,
} from "./project_prisma_sqlite_detection.mjs";

/**
 * The lockfiles that make setup and doctor choose a package manager, in order: the
 * first one present wins, and a project with none of them uses npm.
 */
export const PACKAGE_MANAGER_LOCKFILES = [
  ["pnpm", "pnpm-lock.yaml"],
  ["yarn", "yarn.lock"],
  ["bun", "bun.lock"],
  ["bun", "bun.lockb"],
] as const;

export interface DetectedProject {
  projectName: string;
  /** Untruncated normalized name keeps shortened new runtime identities distinct. */
  projectIdSeed?: string;
  packageManager: "npm" | "pnpm" | "yarn" | "bun";
  /** The lockfile that chose the package manager; absent for npm. */
  packageManagerLockfile?: string;
  hasSupabaseConfig: boolean;
  hasMigrations: boolean;
  hasPostgresqlMigrations: boolean;
  postgresqlMigrationDirectory: string;
  applicationCommand: string;
  verificationCommand: string;
  /**
   * SQLite files with a valid header in common data folders, plus the file a Prisma
   * SQLite datasource names; project-relative, at most five.
   */
  sqliteDatabases: readonly string[];
  /** Prisma or Drizzle configuration naming SQLite as the database. */
  sqliteTools: readonly ("prisma" | "drizzle")[];
  /** Prisma or Drizzle configuration naming PostgreSQL as the database. */
  postgresqlTools: readonly ("prisma" | "drizzle")[];
  /** Migration folders kept by Prisma or Drizzle, when they exist. */
  prismaMigrationDirectory: string | null;
  drizzleMigrationDirectory: string | null;
  /**
   * PostgreSQL migration tools this project shows signs of, with the installed
   * versions. Setup writes `postgresql.migrationTool` only for one ready tool.
   */
  migrationTools?: readonly DetectedMigrationTool[];
  /**
   * dbmate, golang-migrate, Flyway, Cloudflare D1 or Drizzle-on-SQLite folders, whose
   * SQL Rehearsal applies itself. Setup writes `migrationFormat` only for one format
   * and no tool.
   */
  migrationFormats?: readonly DetectedMigrationFormat[];
  /**
   * The Drizzle configuration whose `dbCredentials.url` names a remote libSQL or
   * Turso database, which Rehearsal never reads; absent otherwise.
   */
  remoteSqliteConfig?: string;
  /**
   * Prisma migrations of a `mysql` provider schema, or Drizzle migrations of a
   * `mysql` dialect config, for `setup --target=mysql` or `--target=mariadb`.
   */
  mysqlMigrationFormat?: DetectedMysqlMigrationFormat;
  /**
   * Knex or TypeORM through mysql2, with the installed versions, for the same
   * targets; absent when neither is found. Setup writes `migrationTool` only for
   * one ready tool and no format.
   */
  mysqlMigrationTools?: readonly DetectedMysqlMigrationTool[];
}

export interface DetectedMysqlMigrationFormat {
  readonly kind: "prisma" | "drizzle";
  readonly migrationDirectory: string;
  /** The files that name the provider or dialect and the folder. */
  readonly evidence: readonly string[];
}

/**
 * The database a project without Rehearsal configuration most likely uses. Cloudflare
 * D1 or Drizzle with a SQLite dialect means SQLite, as does a SQLite file with plain
 * SQL, dbmate or Flyway files, unless
 * something points at PostgreSQL: a PostgreSQL package, a migration tool, or
 * golang-migrate files, which Rehearsal reads for PostgreSQL only.
 */
export const detectedRuntimeTarget = (
  detected: DetectedProject,
): "supabase" | "postgresql" | "sqlite" | "mysql" =>
  detected.hasSupabaseConfig
    ? "supabase"
    : detected.sqliteTools.length > 0 ||
        Boolean(detected.migrationFormats?.some(({ kind }) => kind === "d1")) ||
        (detected.sqliteDatabases.length > 0 &&
          detected.postgresqlTools.length === 0 &&
          !detected.migrationTools?.length &&
          (detected.migrationFormats ?? []).every(isSqliteMigrationFormat))
      ? "sqlite"
      : "postgresql";

/** Whether any supported layout holds migration files for this project. */
export const detectedMigrationHistory = (detected: DetectedProject): boolean =>
  detected.hasMigrations ||
  detected.hasPostgresqlMigrations ||
  detected.prismaMigrationDirectory !== null ||
  detected.drizzleMigrationDirectory !== null ||
  Boolean(detected.migrationFormats?.length);

const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "latin1");
const SQLITE_EXTENSIONS = new Set([".sqlite", ".sqlite3", ".db"]);
const SQLITE_FOLDERS = [
  ".",
  "data",
  "db",
  "database",
  "prisma",
  "storage",
  "var",
];
const MAXIMUM_FOLDER_ENTRIES = 500;
const MAXIMUM_DETECTED_DATABASES = 5;
const MAXIMUM_TOOL_CONFIG_BYTES = 256 * 1024;
const DRIZZLE_CONFIGS = ["ts", "mts", "cts", "js", "mjs", "cjs"].map(
  (extension) => `drizzle.config.${extension}`,
);
const MISSING = new Set(["ENOENT", "ENOTDIR", "ELOOP", "EACCES", "EPERM"]);

const hasErrorCode = (error: unknown, code: string): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === code;

const missing = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  MISSING.has(String(error.code));

/** Opens a regular file without following links; FIFOs and devices are skipped. */
const readRegularFile = async (
  path: string,
  maximumBytes: number,
): Promise<Buffer | null> => {
  let handle;
  try {
    handle = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return null;
    const bytes = Buffer.alloc(Math.min(info.size, maximumBytes));
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    return bytes.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
};

const readToolConfig = async (path: string): Promise<string | null> => {
  const bytes = await readRegularFile(path, MAXIMUM_TOOL_CONFIG_BYTES + 1);
  return bytes && bytes.length <= MAXIMUM_TOOL_CONFIG_BYTES
    ? bytes
        .toString("utf8")
        .replace(/\/\*[\s\S]*?\*\//gu, "")
        .replace(/(^|[^:])\/\/.*$/gmu, "$1")
    : null;
};

const projectRelative = (from: string, path: string): string | null => {
  const normalized = posix.normalize(posix.join(from, path));
  return normalized === ".." ||
    normalized.startsWith("../") ||
    posix.isAbsolute(normalized) ||
    normalized.includes("\0")
    ? null
    : normalized.replace(/\/$/u, "");
};

const findSqliteDatabases = async (root: string): Promise<string[]> => {
  const found: string[] = [];
  for (const folder of SQLITE_FOLDERS) {
    let entries;
    try {
      entries = await readdir(join(root, folder), { withFileTypes: true });
    } catch (error) {
      if (missing(error)) continue;
      throw error;
    }
    for (const entry of entries
      .filter(
        (candidate) =>
          candidate.isFile() &&
          SQLITE_EXTENSIONS.has(extname(candidate.name).toLowerCase()),
      )
      .map((candidate) => candidate.name)
      .sort()
      .slice(0, MAXIMUM_FOLDER_ENTRIES)) {
      const path = folder === "." ? entry : `${folder}/${entry}`;
      const header = await readRegularFile(
        join(root, path),
        SQLITE_HEADER.length,
      );
      if (header?.equals(SQLITE_HEADER)) found.push(path);
      if (found.length === MAXIMUM_DETECTED_DATABASES) return found;
    }
  }
  return found;
};

const inspectOrmTools = async (
  root: string,
  hasPath: (path: string) => Promise<boolean>,
) => {
  const sqliteTools: ("prisma" | "drizzle")[] = [];
  const postgresqlTools: ("prisma" | "drizzle")[] = [];
  const sqliteDatabases: string[] = [];
  // Prisma 7 reads prisma.config.* at the root; the schema and migrations folder
  // default to prisma/schema.prisma and the migrations folder beside it.
  let prismaConfig: string | null = null;
  let prismaFacts: ReturnType<typeof prismaConfigFacts> | null = null;
  for (const name of PRISMA_CONFIGS) {
    const config = await readToolConfig(join(root, name));
    if (config === null) continue;
    prismaConfig = name;
    prismaFacts = prismaConfigFacts(config);
    break;
  }
  const schemaPath = prismaFacts?.schema
    ? prismaFacts.schema.endsWith(".prisma")
      ? prismaFacts.schema
      : `${prismaFacts.schema}/schema.prisma`
    : "prisma/schema.prisma";
  const prismaSchema = await readToolConfig(join(root, schemaPath));
  const datasource = prismaSchema?.match(
    /\bdatasource\s+\w+\s*\{([^}]*)\}/u,
  )?.[1];
  const provider = datasource?.match(/\bprovider\s*=\s*"([a-z]+)"/u)?.[1];
  const prismaFolder =
    prismaFacts?.migrationDirectory ??
    posix.join(posix.dirname(schemaPath), "migrations");
  if (provider === "sqlite") {
    sqliteTools.push("prisma");
    const path =
      prismaFacts?.database ??
      (datasource ? prismaSchemaDatabase(schemaPath, datasource) : null);
    if (path) sqliteDatabases.push(path);
  } else if (provider === "postgresql" || provider === "postgres")
    postgresqlTools.push("prisma");
  let drizzleMigrationDirectory: string | null = null;
  let drizzleDialect: string | null = null;
  let drizzleMysql: { config: string; folder: string } | null = null;
  let drizzleSqlite: {
    readonly config: string;
    readonly d1: boolean;
    /** Whether drizzle-kit picks the driver from the packages installed. */
    readonly kitPicksDriver: boolean;
    readonly database: ReturnType<typeof drizzleSqliteDatabase>;
  } | null = null;
  for (const name of DRIZZLE_CONFIGS) {
    const config = await readToolConfig(join(root, name));
    if (config === null) continue;
    const dialect = config.match(/\bdialect\s*:\s*["'`]([a-z]+)["'`]/u)?.[1];
    drizzleDialect = dialect ?? null;
    if (dialect === "sqlite" || dialect === "turso") {
      sqliteTools.push("drizzle");
      drizzleSqlite = {
        config: name,
        // Drizzle Kit's D1 driver: wrangler, not drizzle-orm, applies the files.
        d1: /\bdriver\s*:\s*["'`]d1-http["'`]/u.test(config),
        // The turso dialect is always libsql, and a `driver` names another one.
        kitPicksDriver: dialect === "sqlite" && !/\bdriver\s*:/u.test(config),
        database: drizzleSqliteDatabase(config),
      };
    } else if (dialect === "postgresql") postgresqlTools.push("drizzle");
    const out = projectRelative(
      ".",
      config.match(/\bout\s*:\s*["'`]([^"'`]+)["'`]/u)?.[1] ?? "drizzle",
    );
    if (out && (await hasPath(out))) drizzleMigrationDirectory = out;
    if (dialect === "mysql" && drizzleMigrationDirectory)
      drizzleMysql = { config: name, folder: drizzleMigrationDirectory };
    break;
  }
  const prismaFolderExists = await hasPath(prismaFolder);
  // MariaDB projects name Prisma's mysql provider and Drizzle's mysql dialect too.
  const mysqlMigrationFormat: DetectedMysqlMigrationFormat | null =
    provider === "mysql" && prismaFolderExists
      ? {
          kind: "prisma",
          migrationDirectory: prismaFolder,
          evidence: [
            schemaPath,
            ...(prismaFacts?.migrationDirectory && prismaConfig
              ? [prismaConfig]
              : []),
          ],
        }
      : drizzleMysql
        ? {
            kind: "drizzle",
            migrationDirectory: drizzleMysql.folder,
            evidence: [drizzleMysql.config],
          }
        : null;
  return {
    mysqlMigrationFormat,
    sqliteTools,
    postgresqlTools,
    prismaSqliteDatabases: sqliteDatabases,
    prismaProvider: provider ?? null,
    drizzleDialect,
    prismaMigrationDirectory: prismaFolderExists ? prismaFolder : null,
    drizzleMigrationDirectory,
    drizzleSqlite,
    prismaSqlite:
      provider === "sqlite"
        ? {
            schema: schemaPath,
            // Named as evidence only when it sets the folder.
            config: prismaFacts?.migrationDirectory ? prismaConfig : null,
          }
        : null,
  };
};

const pathExistsIn =
  (root: string) =>
  async (path: string): Promise<boolean> =>
    stat(join(root, path))
      .then(() => true)
      .catch((error) => {
        if (hasErrorCode(error, "ENOENT")) return false;
        throw error;
      });

const toolHints = (
  tools: Awaited<ReturnType<typeof inspectOrmTools>>,
): MigrationToolHints => ({
  prismaProvider: tools.prismaProvider,
  drizzleDialect: tools.drizzleDialect,
  drizzleMigrationDirectory: tools.drizzleMigrationDirectory,
});

/**
 * The database Prisma and Drizzle configuration names, read as text and never
 * run, so discovery and setup agree on which migration tool targets PostgreSQL.
 */
export const inspectMigrationToolHints = async (
  projectRoot: string,
): Promise<MigrationToolHints> => {
  const root = resolve(projectRoot);
  return toolHints(await inspectOrmTools(root, pathExistsIn(root)));
};

const RUN_FROM_PACKAGE_ROOT =
  "Run Rehearsal from the folder that holds your project's package.json, usually the repository root. Rehearsal reads it to choose the package manager and the application commands.";

/** A missing or unreadable package.json is a project-location problem, not a fault. */
interface PackageManifest {
  readonly name?: unknown;
  readonly scripts?: Readonly<Record<string, unknown>>;
  readonly dependencies?: unknown;
  readonly devDependencies?: unknown;
}

const stringValues = (value: unknown): Record<string, string> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      )
    : {};

const readPackageJson = async (path: string): Promise<PackageManifest> => {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (!hasErrorCode(error, "ENOENT")) throw error;
    throw new RehearsalError({
      category: "configuration_invalid",
      code: "PACKAGE_JSON_NOT_FOUND",
      message: "No package.json was found in this folder.",
      context: { projectRoot: dirname(path) },
      refused: "Rehearsal did not inspect or write project files.",
      suggestions: [RUN_FROM_PACKAGE_ROOT],
      cause: error,
    });
  }
  let parsed: unknown;
  let cause: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    cause = error;
  }
  if (
    cause !== undefined ||
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed)
  )
    throw new RehearsalError({
      category: "configuration_invalid",
      code: "PACKAGE_JSON_INVALID",
      message: "This folder's package.json is not a valid JSON object.",
      context: { projectRoot: dirname(path) },
      refused: "Rehearsal did not inspect or write project files.",
      suggestions: ["Fix the JSON in package.json, then rerun."],
      cause,
    });
  return parsed;
};

export const inspectDetectedProject = async ({
  projectRoot = process.cwd(),
}: {
  projectRoot?: string;
} = {}): Promise<DetectedProject> => {
  const root = resolve(projectRoot);
  const packageJsonPath = join(root, "package.json");
  const packageJson = await readPackageJson(packageJsonPath);
  const hasPath = pathExistsIn(root);
  let packageManager: DetectedProject["packageManager"] = "npm";
  let packageManagerLockfile: string | undefined;
  for (const [manager, lockfile] of PACKAGE_MANAGER_LOCKFILES)
    if (await hasPath(lockfile)) {
      packageManager = manager;
      packageManagerLockfile = lockfile;
      break;
    }
  const scripts = packageJson.scripts ?? {};
  const postgresqlMigrationDirectory = (
    await Promise.all(
      ["database/migrations", "db/migrations", "migrations"].map(
        async (path) => ({ path, exists: await hasPath(path) }),
      ),
    )
  ).find(({ exists }) => exists)?.path;
  const normalizedProjectName = String(packageJson.name ?? basename(root))
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, "-")
    .replace(/^-|-$/gu, "");
  const tools = await inspectOrmTools(root, hasPath);
  const dependencies = {
    ...stringValues(packageJson.dependencies),
    ...stringValues(packageJson.devDependencies),
  };
  const d1 = await detectD1MigrationFormat(root);
  // Drizzle on SQLite, unless wrangler applies the files to D1.
  const drizzle =
    tools.drizzleSqlite && !tools.drizzleSqlite.d1 && !d1
      ? tools.drizzleSqlite
      : null;
  const sqliteDatabases = [
    ...new Set([
      // The local D1 file comes first: it is the database a D1 project rehearses.
      ...(d1 ? await findLocalD1Databases(root) : []),
      // Then the file Drizzle's or Prisma's configuration names, even before it
      // exists: it is the database the tool migrates.
      ...(drizzle?.database.path ? [drizzle.database.path] : []),
      ...(d1 ? [] : tools.prismaSqliteDatabases),
      ...(await findSqliteDatabases(root)),
    ]),
  ].slice(0, MAXIMUM_DETECTED_DATABASES);
  const projectName =
    normalizedProjectName.slice(0, 52).replace(/-$/u, "") ||
    "rehearsal-project";
  const mysqlMigrationTools = await detectMysqlMigrationTools(
    root,
    dependencies,
  );
  return {
    projectName,
    projectIdSeed: normalizedProjectName || projectName,
    packageManager,
    ...(packageManagerLockfile ? { packageManagerLockfile } : {}),
    hasSupabaseConfig: await hasPath("supabase/config.toml"),
    hasMigrations: await hasPath("supabase/migrations"),
    hasPostgresqlMigrations: Boolean(postgresqlMigrationDirectory),
    postgresqlMigrationDirectory:
      postgresqlMigrationDirectory ?? "database/migrations",
    applicationCommand:
      ["dev:rehearsal", "dev", "start"]
        .find((name) => typeof scripts[name] === "string")
        ?.replace(/^/u, `${packageManager} run `) ??
      `${packageManager} run dev`,
    verificationCommand:
      ["verify:feature", "test", "check"]
        .find((name) => typeof scripts[name] === "string")
        ?.replace(/^/u, `${packageManager} run `) ??
      // `bun test` runs Bun's own test runner, not the project's test script.
      (packageManager === "bun" ? "bun run test" : `${packageManager} test`),
    sqliteDatabases,
    sqliteTools: tools.sqliteTools,
    postgresqlTools: tools.postgresqlTools,
    prismaMigrationDirectory: tools.prismaMigrationDirectory,
    drizzleMigrationDirectory: tools.drizzleMigrationDirectory,
    migrationTools: await detectMigrationTools(
      root,
      dependencies,
      toolHints(tools),
    ),
    migrationFormats: [
      ...(d1 ? [d1] : []),
      ...(drizzle && tools.drizzleMigrationDirectory
        ? [
            await detectDrizzleSqliteMigrationFormat(
              root,
              drizzle.config,
              tools.drizzleMigrationDirectory,
              drizzle.kitPicksDriver ? dependencies : {},
            ),
          ]
        : []),
      ...(tools.prismaSqlite && tools.prismaMigrationDirectory && !d1
        ? [
            await detectPrismaSqliteMigrationFormat(
              root,
              tools.prismaSqlite.schema,
              tools.prismaSqlite.config,
              tools.prismaMigrationDirectory,
            ),
          ]
        : []),
      ...(await detectMigrationFormats(root)),
    ],
    ...(drizzle?.database.remote ? { remoteSqliteConfig: drizzle.config } : {}),
    ...(tools.mysqlMigrationFormat
      ? { mysqlMigrationFormat: tools.mysqlMigrationFormat }
      : {}),
    ...(mysqlMigrationTools.length ? { mysqlMigrationTools } : {}),
  };
};
