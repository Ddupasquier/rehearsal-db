/**
 * Sense which native migration tool a project uses and whether the versions
 * Rehearsal supports are installed. Reads file layout and installed package
 * manifests only: project code, tool configuration modules and environment
 * files are never loaded or executed.
 */

import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  TYPEORM_VERSIONS,
  type KnexMigrationTool,
  type KnexMysqlMigrationTool,
  type MysqlMigrationTool,
  type NativeMigrationTool,
  type TypeormMigrationTool,
  type TypeormMysqlMigrationTool,
  type TypeormVersion,
} from "../configuration/configuration_migration_tool.mjs";
import { missingPackagesAdvice } from "../../runtime/migrations/native/native_install_layout.mjs";
import { TYPEORM_MIGRATION_FILE } from "../../runtime/migrations/native/typeorm/typeorm_history.mjs";
import {
  acceptPackageLink,
  canonicalPackageDirectory,
} from "../../runtime/migrations/native/native_package_links.mjs";
import {
  MissingNativePackages,
  resolveNativeRuntimeClosure,
} from "../../runtime/migrations/native/native_toolchain_dependencies.mjs";
import type { DiscoveryEvidence } from "./project_discovery_contract.mjs";
import { metadataKind } from "./project_discovery_metadata.mjs";

export type MigrationToolKind = NativeMigrationTool["kind"];

export interface MigrationToolPackage {
  readonly name: string;
  /** Project-relative folder Rehearsal verifies, for example `node_modules/pg`. */
  readonly directory: string;
  readonly supportedVersion: string;
  /**
   * Version from the installed package's own manifest; null when not installed
   * or installed through a link Rehearsal does not follow.
   */
  readonly installedVersion: string | null;
  /**
   * True when the package is installed through a link Rehearsal does not
   * follow. Rehearsal follows the links pnpm, Bun's isolated installs and Yarn's
   * pnpm linker make into a store folder inside the project's node_modules, the
   * same links a run accepts; any other link, such as one into a store outside
   * the project, counts here.
   */
  readonly linked: boolean;
}

export interface DetectedMigrationTool<
  Settings extends { readonly kind: MigrationToolKind } = NativeMigrationTool,
> {
  readonly kind: Settings["kind"];
  /** Plain name for people, such as "Prisma 7" or "Drizzle". */
  readonly name: string;
  readonly migrationDirectory: string;
  /** Project-relative files or manifest fields that pointed at this tool. */
  readonly evidence: readonly string[];
  readonly packages: readonly MigrationToolPackage[];
  /**
   * The settings setup proposes for `postgresql.migrationTool`, or for the
   * `mysql` or `mariadb` block's `migrationTool`.
   */
  readonly settings: Settings;
  /**
   * What to change before the settings work; null when every package is
   * installed at its supported version and the required files exist.
   */
  readonly problem: string | null;
}

/** Knex or TypeORM through mysql2, for `setup --target=mysql` or `--target=mariadb`. */
export type DetectedMysqlMigrationTool =
  DetectedMigrationTool<MysqlMigrationTool>;

/** Facts setup already read from tool configuration text; discovery omits them. */
export interface MigrationToolHints {
  /** `provider` from `prisma/schema.prisma`, when stated. */
  readonly prismaProvider?: string | null;
  /** `dialect` from `drizzle.config.*`, when stated. */
  readonly drizzleDialect?: string | null;
  readonly drizzleMigrationDirectory?: string | null;
}

/** An unstated database counts; a stated one must be PostgreSQL. */
const postgresqlOrUnstated = (database: string | null | undefined): boolean =>
  !database || database === "postgresql" || database === "postgres";

const MAXIMUM_MANIFEST_BYTES = 256 * 1024;
const MAXIMUM_FOLDER_ENTRIES = 500;
const PRISMA8_VERSION = "8.0.0-rc.25";
const PG = { name: "pg", version: "8.23.1" } as const;
const KNEX_FOLDERS = ["migrations", "database/migrations", "db/migrations"];
/** Knex drivers for databases other than PostgreSQL and the MySQL family. */
const OTHER_KNEX_DRIVERS = ["better-sqlite3", "sqlite3", "tedious", "oracledb"];
const NON_POSTGRESQL_KNEX_DRIVERS = [...OTHER_KNEX_DRIVERS, "mysql", "mysql2"];
const NON_MYSQL_KNEX_DRIVERS = [...OTHER_KNEX_DRIVERS, "pg"];
/** Where builds conventionally write compiled TypeORM migrations. */
const TYPEORM_BUILT_FOLDERS = [
  "dist/migrations",
  "dist/src/migrations",
  "dist/db/migrations",
  "dist/database/migrations",
  "build/migrations",
  "build/src/migrations",
];
/** Where TypeORM projects conventionally keep migration sources. */
const TYPEORM_SOURCE_FOLDERS = [
  "src/migrations",
  "src/db/migrations",
  "src/database/migrations",
  "migrations",
  "db/migrations",
  "database/migrations",
];
const OTHER_TYPEORM_DRIVERS = [
  ...OTHER_KNEX_DRIVERS,
  "mssql",
  "sql.js",
  "mongodb",
  "@google-cloud/spanner",
  "@sap/hana-client",
];
const NON_POSTGRESQL_TYPEORM_DRIVERS = [
  ...OTHER_TYPEORM_DRIVERS,
  "mysql",
  "mysql2",
];
const NON_MYSQL_TYPEORM_DRIVERS = [...OTHER_TYPEORM_DRIVERS, "pg"];
const TYPEORM_SOURCE_FILE = /^\d{13}-[A-Za-z0-9][A-Za-z0-9_-]*\.(?:c|m)?ts$/u;
/** Any TypeScript source, not a declaration (`.d.ts`) a build writes. */
const TYPESCRIPT_SOURCE = /(?<!\.d)\.(?:c|m)?ts$/u;
const UNREADABLE = new Set(["ENOENT", "ENOTDIR", "ELOOP", "EACCES", "EPERM"]);

const unreadable = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  UNREADABLE.has(String(error.code));

/** Read a bounded regular file without following a final link. */
const readSmallFile = async (path: string): Promise<string | null> => {
  let handle;
  try {
    handle = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if (unreadable(error)) return null;
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAXIMUM_MANIFEST_BYTES) return null;
    const bytes = Buffer.alloc(info.size);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    return bytes.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
};

class RefusedLink extends Error {}

/**
 * The version an installed package reports about itself, read from a real
 * folder or through a link a run accepts (see native_package_links).
 */
const installedPackage = async (
  projectRoot: string,
  name: string,
): Promise<{ version: string | null; linked: boolean }> => {
  let root: string;
  try {
    root = await realpath(resolve(projectRoot));
  } catch (error) {
    if (unreadable(error)) return { version: null, linked: false };
    throw error;
  }
  const parts = ["node_modules", ...name.split("/")];
  for (let index = 1; index < parts.length; index++) {
    const kind = await metadataKind(root, parts.slice(0, index).join("/"));
    if (kind === "symlink") return { version: null, linked: true };
    if (kind !== "directory") return { version: null, linked: false };
  }
  let folder = join(root, ...parts);
  const kind = await metadataKind(root, parts.join("/"));
  if (kind === "symlink") {
    try {
      folder = (
        await acceptPackageLink(
          root,
          folder,
          await lstat(folder),
          () => new RefusedLink(),
        )
      ).link.target;
    } catch (error) {
      if (error instanceof RefusedLink || unreadable(error))
        return { version: null, linked: true };
      throw error;
    }
  } else if (kind !== "directory") return { version: null, linked: false };
  return {
    version: manifestVersion(
      await readSmallFile(join(folder, "package.json")),
      name,
    ),
    linked: false,
  };
};

/** Yarn Plug'n'Play installs leave these at the project root instead of node_modules. */
const usesPlugNPlay = async (root: string): Promise<boolean> =>
  (await conventionalPath(root, ".pnp.cjs", "file")) ||
  (await conventionalPath(root, ".pnp.loader.mjs", "file"));

const manifestVersion = (text: string | null, name: string): string | null => {
  if (text === null) return null;
  try {
    const manifest: unknown = JSON.parse(text);
    if (
      manifest &&
      typeof manifest === "object" &&
      !Array.isArray(manifest) &&
      "name" in manifest &&
      manifest.name === name &&
      "version" in manifest &&
      typeof manifest.version === "string" &&
      /^[0-9A-Za-z.+-]{1,64}$/u.test(manifest.version)
    )
      return manifest.version;
  } catch {
    // An unreadable manifest counts as not installed.
  }
  return null;
};

/** Conventional metadata only: no contract, operations, configuration or TS is evaluated. */
export const detectPrisma8MigrationMetadata = async (
  root: string,
  dependencies: Readonly<Record<string, string>>,
): Promise<DiscoveryEvidence[]> => {
  const evidence: DiscoveryEvidence[] = [];
  const declaration = dependencies.prisma;
  if (
    typeof declaration === "string" &&
    declaration.length <= 128 &&
    (/^[~^]?8(?:\.(?:0|[1-9]\d*)){0,2}(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/u.test(
      declaration.trim(),
    ) ||
      /^>=8\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?\s+<9(?:\.0(?:\.0)?)?$/u.test(
        declaration.trim(),
      ))
  )
    evidence.push({
      kind: "manifest",
      source: "package.json#prisma",
      detail:
        "A Prisma 8 version is declared; installation and compatibility are unverified.",
    });
  for (const path of [
    "src/prisma/contract.prisma",
    "src/prisma/contract.json",
    "prisma/contract.prisma",
    "prisma/contract.json",
    "contract.prisma",
  ])
    if (await conventionalPath(root, path, "file"))
      evidence.push({
        kind: "file",
        source: path,
        detail:
          "Conventional Prisma 8 contract metadata is present; its contents and configured paths were not read or validated.",
      });
  if (
    (await conventionalPath(root, "migrations/app", "directory")) &&
    (await conventionalPath(root, "migrations/snapshots", "directory"))
  )
    evidence.push({
      kind: "file",
      source: "migrations/app",
      detail:
        "Conventional application-space and snapshot directories are present; no migration operations or history were read or validated.",
    });
  return evidence;
};

/** True only for a real file or folder whose parents are real folders too. */
const conventionalPath = async (
  root: string,
  path: string,
  kind: "file" | "directory",
): Promise<boolean> => {
  const parts = path.split("/");
  // Refuse symlinked conventional parents as well as a symlinked leaf.
  for (let index = 1; index < parts.length; index++)
    if (
      (await metadataKind(root, parts.slice(0, index).join("/"))) !==
      "directory"
    )
      return false;
  return (await metadataKind(root, path)) === kind;
};

const prismaLockProvider = async (root: string): Promise<string | null> => {
  if (
    !(await conventionalPath(
      root,
      "prisma/migrations/migration_lock.toml",
      "file",
    ))
  )
    return null;
  const text = await readSmallFile(
    join(root, "prisma/migrations/migration_lock.toml"),
  );
  return text?.match(/^\s*provider\s*=\s*"([a-z]+)"/mu)?.[1] ?? null;
};

/** First conventional folder whose top-level file names `accept` takes. Names only. */
const folderWithFiles = async (
  root: string,
  folders: readonly string[],
  accept: (names: readonly string[]) => boolean,
): Promise<string | null> => {
  for (const folder of folders) {
    if (!(await conventionalPath(root, folder, "directory"))) continue;
    let entries;
    try {
      entries = await readdir(join(root, folder), { withFileTypes: true });
    } catch (error) {
      if (unreadable(error)) continue;
      throw error;
    }
    if (
      accept(
        entries
          .slice(0, MAXIMUM_FOLDER_ENTRIES)
          .filter((entry) => entry.isFile())
          .map(({ name }) => name),
      )
    )
      return folder;
  }
  return null;
};

/**
 * The TypeORM release setup proposes: the installed one when Rehearsal supports
 * it, otherwise the supported release in the same line, 0.3.31 for 0.x and
 * 1.1.4 for anything else.
 */
const typeormVersion = (
  installed: string | null,
  declared: string | undefined,
): TypeormVersion => {
  const exact = TYPEORM_VERSIONS.find((version) => version === installed);
  if (exact) return exact;
  const stated = installed ?? declared?.trim().replace(/^[\^~=v\s]+/u, "");
  return stated?.startsWith("0.") ? "0.3.31" : "1.1.4";
};

const packages = async (
  root: string,
  required: readonly { name: string; version: string }[],
): Promise<MigrationToolPackage[]> =>
  Promise.all(
    required.map(async ({ name, version }) => {
      const installed = await installedPackage(root, name);
      return {
        name,
        directory: `node_modules/${name}`,
        supportedVersion: version,
        installedVersion: installed.version,
        linked: installed.linked,
      };
    }),
  );

/** Explain which packages are missing or at another version, in one sentence each. */
const packageProblem = (
  found: readonly MigrationToolPackage[],
  plugNPlay: boolean,
): string | null => {
  const linked = found.filter((item) => item.linked);
  const missing = found.filter(
    ({ installedVersion, linked }) => !installedVersion && !linked,
  );
  const other = found.filter(
    ({ installedVersion, supportedVersion }) =>
      installedVersion && installedVersion !== supportedVersion,
  );
  const sentences = [
    ...(linked.length
      ? [
          `Installed through links Rehearsal does not follow: ${linked.map(({ name }) => name).join(", ")}. Rehearsal follows only links into the node_modules/.pnpm, .bun or .store folder inside this project. Reinstall so the packages live inside the project (with pnpm, turn off the global virtual store), or install real folders (with pnpm, set node-linker=hoisted).`,
        ]
      : []),
    ...(missing.length && plugNPlay
      ? [
          `Not installed in node_modules: ${missing.map(({ name }) => name).join(", ")}. Yarn Plug'n'Play keeps packages in zip archives, which Rehearsal can't verify. Add nodeLinker: node-modules or nodeLinker: pnpm to .yarnrc.yml, then run yarn install.`,
        ]
      : missing.length
        ? [
            `Not installed: ${missing.map(({ name }) => name).join(", ")}. Install your dependencies.`,
          ]
        : []),
    ...(other.length
      ? [
          `This project has ${other.map(({ name, installedVersion }) => `${name} ${installedVersion}`).join(", ")}; Rehearsal supports exactly ${other.map(({ name, supportedVersion }) => `${name} ${supportedVersion}`).join(", ")}.`,
        ]
      : []),
  ];
  return sentences.length ? sentences.join(" ") : null;
};

/**
 * Once a tool's packages are installed at their supported versions, every
 * package they require must be installed in the project too, as a run checks.
 * Package managers that skip peer dependencies, such as Yarn, leave some out.
 * The run walks the same packages or more, so a refusal here is one the run
 * would give. Reads package manifests only.
 */
const requirementsProblem = async (
  projectRoot: string,
  found: readonly MigrationToolPackage[],
): Promise<string | null> => {
  if (
    !found.length ||
    found.some(
      ({ installedVersion, supportedVersion, linked }) =>
        linked || installedVersion !== supportedVersion,
    )
  )
    return null;
  try {
    const root = await realpath(resolve(projectRoot));
    const roots: string[] = [];
    for (const { directory } of found)
      roots.push(
        (
          await canonicalPackageDirectory(
            root,
            resolve(root, directory),
            () => new RefusedLink(),
          )
        ).directory,
      );
    await resolveNativeRuntimeClosure(root, roots);
    return null;
  } catch (error) {
    if (!(error instanceof MissingNativePackages))
      return "Rehearsal can't check every package these load from this project. Install them inside the project, then run setup again.";
    const { names, command, yarn } = await missingPackagesAdvice(
      projectRoot,
      error.packages,
    );
    return `Not installed: ${names}, which these packages or packages they use require. ${yarn ? "Yarn doesn't install peer dependencies. " : ""}Run ${command}.`;
  }
};

const tool = async <
  Settings extends { readonly kind: MigrationToolKind } = NativeMigrationTool,
>(
  kind: Settings["kind"],
  name: string,
  migrationDirectory: string,
  evidence: readonly string[],
  found: readonly MigrationToolPackage[],
  layoutProblem: string | null,
  settings: Settings,
  plugNPlay: boolean,
  projectRoot: string,
): Promise<DetectedMigrationTool<Settings>> => {
  const problem =
    [
      layoutProblem,
      packageProblem(found, plugNPlay),
      await requirementsProblem(projectRoot, found),
    ]
      .filter(Boolean)
      .join(" ") || null;
  return {
    kind,
    name,
    migrationDirectory,
    evidence,
    packages: found,
    settings,
    problem,
  };
};

/** Whether the project lists the database's driver, or no driver of another database. */
const listsDriverOrNoOther = (
  dependencies: Readonly<Record<string, string>>,
  driver: string,
  otherDrivers: readonly string[],
): boolean =>
  driver in dependencies || !otherDrivers.some((name) => name in dependencies);

/** Knex with the driver its settings name, from the first folder of `.cjs` migrations. */
const knexTool = async <
  Settings extends KnexMigrationTool | KnexMysqlMigrationTool,
>(
  root: string,
  settings: Settings,
  plugNPlay: boolean,
): Promise<DetectedMigrationTool<Settings>> => {
  const folder = await folderWithFiles(root, KNEX_FOLDERS, (names) =>
    names.some((name) => name.endsWith(".cjs")),
  );
  return tool<Settings>(
    settings.kind,
    "Knex",
    folder ?? "migrations",
    ["package.json#knex", ...(folder ? [folder] : [])],
    await packages(root, [
      { name: "knex", version: settings.version },
      { name: settings.driver, version: settings.driverVersion },
    ]),
    folder
      ? null
      : `No folder of .cjs Knex migrations was found in ${KNEX_FOLDERS.join(", ")}. Rehearsal runs Knex migrations saved as .cjs files.`,
    settings,
    plugNPlay,
    root,
  );
};

/**
 * TypeORM with the driver its settings name, from the first folder of compiled
 * migrations, at the release `typeormVersion` proposes.
 */
const typeormTool = async <
  Settings extends TypeormMigrationTool | TypeormMysqlMigrationTool,
>(
  root: string,
  declared: string | undefined,
  settingsFor: (version: TypeormVersion) => Settings,
  plugNPlay: boolean,
): Promise<DetectedMigrationTool<Settings>> => {
  // A run refuses a folder with TypeScript in it, so only a folder of
  // compiled modules alone counts as built.
  const built = await folderWithFiles(
    root,
    [...TYPEORM_BUILT_FOLDERS, ...TYPEORM_SOURCE_FOLDERS],
    (names) =>
      names.some((name) => TYPEORM_MIGRATION_FILE.test(name)) &&
      !names.some((name) => TYPESCRIPT_SOURCE.test(name)),
  );
  const source = built
    ? null
    : await folderWithFiles(root, TYPEORM_SOURCE_FOLDERS, (names) =>
        names.some((name) => TYPEORM_SOURCE_FILE.test(name)),
      );
  const settings = settingsFor(
    typeormVersion((await installedPackage(root, "typeorm")).version, declared),
  );
  return tool<Settings>(
    settings.kind,
    "TypeORM",
    built ?? "dist/migrations",
    ["package.json#typeorm", ...[built ?? source ?? []].flat()],
    await packages(root, [
      { name: "typeorm", version: settings.version },
      { name: settings.driver, version: settings.driverVersion },
    ]),
    built
      ? null
      : source
        ? `The TypeORM migrations in ${source} are TypeScript, and no folder of compiled ones was found, such as dist/migrations. Rehearsal runs the compiled JavaScript from a folder with no .ts files: build your project, then run setup again.`
        : "No compiled TypeORM migrations named <timestamp>-<Name>.js were found in dist/migrations, build/migrations or the other folders setup checks. Build your project, then set migrationDirectory to the folder your build writes them to.",
    settings,
    plugNPlay,
    root,
  );
};

/**
 * Every PostgreSQL migration tool this project shows signs of, Prisma 8 before
 * Prisma 7. Setup writes settings only when exactly one is found and ready.
 */
export const detectMigrationTools = async (
  projectRoot: string,
  dependencies: Readonly<Record<string, string>>,
  hints: MigrationToolHints = {},
): Promise<DetectedMigrationTool[]> => {
  const root = resolve(projectRoot);
  const found: DetectedMigrationTool[] = [];
  const plugNPlay = await usesPlugNPlay(root);

  const prisma8Evidence = await detectPrisma8MigrationMetadata(
    root,
    dependencies,
  );
  if (prisma8Evidence.length > 0) {
    const contractFile = (
      await Promise.all(
        ["src/prisma/contract.json", "prisma/contract.json"].map(
          async (path) =>
            (await conventionalPath(root, path, "file")) ? path : null,
        ),
      )
    ).find(Boolean);
    const hasGraph = await conventionalPath(
      root,
      "migrations/app",
      "directory",
    );
    found.push(
      await tool(
        "prisma8",
        "Prisma 8",
        "migrations",
        prisma8Evidence.map(({ source }) => source),
        await packages(root, [
          { name: "@prisma/orm-toolchain", version: PRISMA8_VERSION },
          { name: "@prisma/orm-postgres", version: PRISMA8_VERSION },
        ]),
        [
          contractFile
            ? null
            : "No compiled contract was found at src/prisma/contract.json or prisma/contract.json. Compile your contract first.",
          hasGraph
            ? null
            : "No compiled migrations were found in migrations/app. Plan your first migration with Prisma first.",
        ]
          .filter(Boolean)
          .join(" ") || null,
        {
          kind: "prisma8",
          ormVersion: PRISMA8_VERSION,
          packageDirectory: "node_modules/@prisma/orm-toolchain",
          postgresPackageDirectory: "node_modules/@prisma/orm-postgres",
          contractFile: contractFile ?? "src/prisma/contract.json",
        },
        plugNPlay,
        root,
      ),
    );
  } else if (
    postgresqlOrUnstated(hints.prismaProvider) &&
    (await conventionalPath(root, "prisma/migrations", "directory"))
  ) {
    if (postgresqlOrUnstated(await prismaLockProvider(root)))
      found.push(
        await tool(
          "prisma",
          "Prisma 7",
          "prisma/migrations",
          ["prisma/migrations"],
          await packages(root, [{ name: "prisma", version: "7.10.1" }]),
          null,
          {
            kind: "prisma",
            version: "7.10.1",
            packageDirectory: "node_modules/prisma",
          },
          plugNPlay,
          root,
        ),
      );
  }

  const drizzleFolder = hints.drizzleMigrationDirectory ?? "drizzle";
  if (
    postgresqlOrUnstated(hints.drizzleDialect) &&
    (await conventionalPath(
      root,
      `${drizzleFolder}/meta/_journal.json`,
      "file",
    ))
  )
    found.push(
      await tool(
        "drizzle",
        "Drizzle",
        drizzleFolder,
        [`${drizzleFolder}/meta/_journal.json`],
        await packages(root, [
          { name: "drizzle-kit", version: "0.31.11" },
          { name: "drizzle-orm", version: "0.45.4" },
          PG,
        ]),
        null,
        {
          kind: "drizzle",
          kitVersion: "0.31.11",
          ormVersion: "0.45.4",
          driver: "pg",
          driverVersion: "8.23.1",
          packageDirectory: "node_modules/drizzle-kit",
          ormPackageDirectory: "node_modules/drizzle-orm",
          driverPackageDirectory: "node_modules/pg",
        },
        plugNPlay,
        root,
      ),
    );

  if (
    "knex" in dependencies &&
    listsDriverOrNoOther(dependencies, "pg", NON_POSTGRESQL_KNEX_DRIVERS)
  )
    found.push(
      await knexTool(
        root,
        {
          kind: "knex",
          version: "3.3.0",
          driver: "pg",
          driverVersion: "8.23.1",
          packageDirectory: "node_modules/knex",
          driverPackageDirectory: "node_modules/pg",
        },
        plugNPlay,
      ),
    );

  if (
    "typeorm" in dependencies &&
    listsDriverOrNoOther(dependencies, "pg", NON_POSTGRESQL_TYPEORM_DRIVERS)
  )
    found.push(
      await typeormTool(
        root,
        dependencies.typeorm,
        (version) => ({
          kind: "typeorm",
          version,
          driver: "pg",
          driverVersion: "8.23.1",
          packageDirectory: "node_modules/typeorm",
          driverPackageDirectory: "node_modules/pg",
        }),
        plugNPlay,
      ),
    );
  return found;
};

/**
 * Knex and TypeORM on MySQL or MariaDB, both through mysql2, for `setup
 * --target=mysql` or `--target=mariadb`: each found from `package.json` unless it
 * lists another database's driver without mysql2. Prisma and Drizzle files there
 * are formats Rehearsal applies itself, found from their configuration instead.
 */
export const detectMysqlMigrationTools = async (
  projectRoot: string,
  dependencies: Readonly<Record<string, string>>,
): Promise<DetectedMysqlMigrationTool[]> => {
  const found: DetectedMysqlMigrationTool[] = [];
  if (!("knex" in dependencies) && !("typeorm" in dependencies)) return found;
  const root = resolve(projectRoot);
  const plugNPlay = await usesPlugNPlay(root);
  if (
    "knex" in dependencies &&
    listsDriverOrNoOther(dependencies, "mysql2", NON_MYSQL_KNEX_DRIVERS)
  )
    found.push(
      await knexTool(
        root,
        {
          kind: "knex",
          version: "3.3.0",
          driver: "mysql2",
          driverVersion: "3.25.0",
          packageDirectory: "node_modules/knex",
          driverPackageDirectory: "node_modules/mysql2",
        },
        plugNPlay,
      ),
    );
  if (
    "typeorm" in dependencies &&
    listsDriverOrNoOther(dependencies, "mysql2", NON_MYSQL_TYPEORM_DRIVERS)
  )
    found.push(
      await typeormTool(
        root,
        dependencies.typeorm,
        (version) => ({
          kind: "typeorm",
          version,
          driver: "mysql2",
          driverVersion: "3.25.0",
          packageDirectory: "node_modules/typeorm",
          driverPackageDirectory: "node_modules/mysql2",
        }),
        plugNPlay,
      ),
    );
  return found;
};
