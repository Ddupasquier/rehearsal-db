/**
 * `baseline draft` for PostgreSQL and Supabase: the migration ledger through a named
 * migration, synthetic NDJSON records from a throwaway database built from those
 * migrations, and, when the project has none, a privacy policy for those records.
 * Plain SQL, Prisma Migrate 7, Drizzle, Knex, TypeORM and Prisma 8 projects use one container,
 * and each native tool gets its own ledger: Prisma Migrate 7 and Drizzle SQL runs
 * through psql, while Knex, TypeORM and Prisma 8 run with the project's own tool. Supabase uses
 * a throwaway local stack whose CLI records the ledger's statements. It never connects
 * to an existing database.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { mkdir, open, readFile, realpath, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { loadRehearsalConfig } from "../../project/configuration.mjs";
import {
  readMigrationFileInventory,
  type MigrationFileEntry,
} from "../../runtime/migrations/migration_history.mjs";
import { migrationFileNaming } from "../../runtime/migrations/formats/migration_file_naming.mjs";
import type { MigrationCutoff } from "../../runtime/migrations/migration_identity.mjs";
import {
  draftPostgresqlDatabase,
  type PostgresqlDraftDatabase,
  type PostgresqlDraftTable,
} from "../../targets/postgresql/postgresql_draft_database.mjs";
import type { PostgresqlDraftSchemaTable } from "../../targets/postgresql/postgresql_draft_rows.mjs";
import { draftSupabaseDatabase } from "../../targets/supabase/supabase_draft_database.mjs";
import {
  DRAFT_LIST_LIMIT,
  draftError,
  resolveDraftThrough,
  reviewExistingDraftPolicy,
  type DraftFileAction,
  type DraftPolicyReview,
} from "./draft_common.mjs";
import { draftLocation } from "./draft_location.mjs";
import {
  readExecutedDraftHistory,
  type ExecutedDraftHistory,
  type ExecutedDraftTool,
} from "./executed_draft.mjs";
import {
  readNativeDraftHistory,
  type NativeDraftHistory,
  type NativeDraftTool,
} from "./native_draft.mjs";

type Loaded = Awaited<ReturnType<typeof loadRehearsalConfig>>;

/** The files a PostgreSQL or Supabase draft writes, in its config's draft folder. */
export const POSTGRESQL_DRAFT_FILES = Object.freeze({
  records: "synthetic-data.ndjson",
  ledger: "migration-ledger.json",
});

export interface PostgresqlDraftLedgerEntry {
  readonly version: string;
  readonly name: string;
  /**
   * Plain PostgreSQL: the migration file's SQL, exactly as the draft database applied
   * it. Supabase: the statements the Supabase CLI recorded for it.
   */
  readonly statements: readonly string[];
}
export interface PostgresqlDraftResult {
  readonly mode: "preview" | "written";
  readonly target: "postgresql" | "supabase";
  /** Set when the ledger is a Prisma Migrate 7, Drizzle, Knex, TypeORM or Prisma 8 native ledger. */
  readonly migrationTool?: NativeDraftTool | ExecutedDraftTool;
  readonly through: string;
  /**
   * The ledger's migrations, by file name or migration folder. A plain ledger file
   * also holds their SQL; a native one holds what the tool records for them.
   */
  readonly ledger: readonly { readonly filename: string }[];
  /** Migrations after `through`; they become rehearsal candidates. */
  readonly laterMigrations: readonly string[];
  readonly records: { readonly path: string; readonly action: DraftFileAction };
  readonly ledgerFile: {
    readonly path: string;
    readonly action: DraftFileAction;
  };
  readonly policy: DraftPolicyReview;
  readonly tables: readonly PostgresqlDraftTable[];
  /** Tables left out because a policy can name only lowercase identifiers. */
  readonly skipped: readonly string[];
  readonly rowCount: number;
  readonly nextCommand: string;
}

const identifier = /^[a-z][a-z0-9_]{0,62}$/u;
const ledgerJson = (ledger: unknown) => `${JSON.stringify(ledger, null, 2)}\n`;

/** Every column KEEP: each value in the drafted records is synthetic. */
const keepPolicy = (
  cutoff: MigrationCutoff,
  schema: readonly PostgresqlDraftSchemaTable[],
) => ({
  policyVersion: 1,
  migrationCutoff: cutoff,
  tables: schema.map((table) => ({
    ...(table.schema === "public" ? {} : { schema: table.schema }),
    name: table.name,
    sourceRows: "STREAM AND SANITIZE",
    columns: table.columns.map((column) => {
      const key = table.foreignKeys.find(
        (entry) =>
          entry.columns.length === 1 && entry.columns[0] === column.name,
      );
      return {
        name: column.name,
        action: "KEEP",
        generated: column.generated ? "ALWAYS" : "NEVER",
        identity: column.identity ? "YES" : "NO",
        foreignKey:
          key &&
          [key.refSchema, key.refTable, key.refColumns[0]!].every((name) =>
            identifier.test(name),
          )
            ? {
                schema: key.refSchema,
                table: key.refTable,
                column: key.refColumns[0]!,
              }
            : null,
      };
    }),
  })),
});

/** A path inside the project whose existing folders are not links elsewhere. */
const projectFile = async (projectRoot: string, path: string) => {
  const absolute = resolve(projectRoot, path);
  const suffix = relative(resolve(projectRoot), absolute);
  if (!suffix || suffix.startsWith("..") || isAbsolute(suffix))
    throw draftError(
      "BASELINE_DRAFT_PATH_UNSAFE",
      `${path} is outside the project.`,
      ["Keep the privacy policy and the drafted files inside the project."],
    );
  return absolute;
};
const exists = (path: string) => {
  try {
    fs.lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
};
/** Create one file exclusively, after proving its folder resolves inside the project. */
const createFile = async (projectRoot: string, path: string, text: string) => {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const root = await realpath(projectRoot);
  const folder = await realpath(dirname(path));
  if (folder !== root && !folder.startsWith(`${root}${sep}`))
    throw draftError(
      "BASELINE_DRAFT_PATH_UNSAFE",
      `${relative(projectRoot, path)} resolves outside the project.`,
      ["Replace the linked folder with a plain project folder, then retry."],
    );
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.writeFile(text);
    await handle.sync();
  } finally {
    await handle.close();
  }
};

/** The CLI's ledger, which must name exactly the migrations the draft applied. */
const supabaseLedger = (
  ledger: readonly PostgresqlDraftLedgerEntry[],
  included: readonly MigrationFileEntry[],
) => {
  if (
    ledger.length !== included.length ||
    ledger.some(
      (entry, index) =>
        entry.version !== included[index]!.version ||
        entry.name !== included[index]!.name,
    )
  )
    throw draftError(
      "BASELINE_DRAFT_LEDGER_MISMATCH",
      "The Supabase CLI recorded a different migration history than the migrations the draft applied.",
      [
        "Check that every migration file is named <timestamp>_<name>.sql, then run baseline draft again.",
      ],
    );
  return ledger;
};

export const draftPostgresqlBaseline = async (
  loaded: Loaded,
  { through, write }: { through: string; write: boolean },
): Promise<PostgresqlDraftResult> => {
  const target = loaded.config.runtime.target;
  const tool = loaded.config.postgresql?.migrationTool?.kind;
  const nativeTool: NativeDraftTool | undefined =
    target === "postgresql" && (tool === "prisma" || tool === "drizzle")
      ? tool
      : undefined;
  const executedTool: ExecutedDraftTool | undefined =
    target === "postgresql" &&
    (tool === "knex" || tool === "typeorm" || tool === "prisma8")
      ? tool
      : undefined;
  if (!(
    (target === "postgresql" &&
      loaded.config.postgresql &&
      (!tool || nativeTool || executedTool)) ||
    (target === "supabase" &&
      loaded.config.supabase &&
      loaded.paths.rehearsalConfig)
  ))
    throw draftError(
      "BASELINE_DRAFT_TARGET_UNSUPPORTED",
      "baseline draft supports SQLite, Supabase and PostgreSQL projects with plain SQL, Prisma Migrate 7, Prisma 8, Drizzle, Knex or TypeORM migrations.",
      [
        "Prepare this project's records and ledger as described in https://ddupasquier.github.io/rehearsal-db/baselines/, then run rehearsal baseline create.",
      ],
      "Rehearsal did not run a migration or write a file.",
    );
  const migrationDirectory = relative(
    loaded.projectRoot,
    loaded.paths.migrationDirectory,
  );
  let native: NativeDraftHistory | undefined;
  let executed: ExecutedDraftHistory | undefined;
  let files: readonly MigrationFileEntry[];
  let index: number;
  if (executedTool) {
    executed = await readExecutedDraftHistory(executedTool, {
      loaded,
      migrationDirectory,
      through,
    });
    // The tool applies its own migrations; none run through psql.
    files = [];
    index = executed.through;
  } else if (nativeTool) {
    native = await readNativeDraftHistory(nativeTool, {
      directory: loaded.paths.migrationDirectory,
      migrationDirectory,
      through,
    });
    files = native.files;
    index = native.through;
  } else {
    try {
      files = await readMigrationFileInventory(
        new URL(
          "./",
          pathToFileURL(`${loaded.paths.migrationDirectory}${sep}`),
        ),
        {
          naming: migrationFileNaming(
            loaded.config.postgresql?.migrationFormat,
          ),
        },
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      files = [];
    }
    index = resolveDraftThrough(files, through, migrationDirectory);
  }
  const included = files.slice(0, index + 1);
  const recorded = native ?? executed;
  const names = recorded?.names ?? files.map((file) => file.filename);
  // A plain ledger holds each included file's SQL; a native one holds what its tool records.
  const fileLedger: PostgresqlDraftLedgerEntry[] = recorded
    ? []
    : await Promise.all(
        included.map(async (file) => {
          const bytes = await readFile(
            join(loaded.paths.migrationDirectory, file.filename),
          );
          if (
            createHash("sha256").update(bytes).digest("hex") !== file.fileSha256
          )
            throw draftError(
              "BASELINE_DRAFT_MIGRATION_CHANGED",
              `${file.filename} changed while the draft was reading it.`,
              ["Run baseline draft again once your migrations stop changing."],
            );
          return {
            version: file.version,
            name: file.name,
            statements: [bytes.toString("utf8")],
          };
        }),
      );
  const location = await draftLocation(loaded);
  const recordsFile = `${location.folder}/${POSTGRESQL_DRAFT_FILES.records}`;
  const ledgerFile = `${location.folder}/${POSTGRESQL_DRAFT_FILES.ledger}`;
  const recordsPath = await projectFile(loaded.projectRoot, recordsFile);
  const ledgerPath = await projectFile(loaded.projectRoot, ledgerFile);
  const policyPath = await projectFile(
    loaded.projectRoot,
    loaded.paths.sanitizationPolicy,
  );
  const recordsAction: DraftFileAction = exists(recordsPath)
    ? "exists"
    : "create";
  const ledgerActionFor = async (
    holds: (text: string) => boolean,
  ): Promise<DraftFileAction> =>
    !exists(ledgerPath)
      ? "create"
      : holds(await readFile(ledgerPath, "utf8"))
        ? "unchanged"
        : "exists";
  const holdsExactly = (ledger: unknown) => (text: string) =>
    text === ledgerJson(ledger);
  // A native ledger already holds the draft when it records the same migrations,
  // whenever they finished.
  const holdsNative =
    (history: Pick<NativeDraftHistory, "records">) => (text: string) => {
      try {
        return history.records(JSON.parse(text));
      } catch {
        return false;
      }
    };
  const refuseExisting = (
    entries: readonly (readonly [DraftFileAction, string])[],
  ) => {
    if (write)
      for (const [action, path] of entries)
        if (action === "exists")
          throw draftError(
            "BASELINE_DRAFT_FILE_EXISTS",
            `${path} already exists, and Rehearsal never overwrites it.`,
            [
              `Review ${path}; delete or rename it if you want a new draft, then rerun with --write.`,
            ],
          );
  };
  // A Supabase ledger is known only after the CLI applies the migrations.
  refuseExisting([
    [recordsAction, recordsFile],
    ...(target === "postgresql"
      ? [
          [
            await ledgerActionFor(
              recorded ? holdsNative(recorded) : holdsExactly(fileLedger),
            ),
            ledgerFile,
          ] as const,
        ]
      : []),
  ]);

  let database: PostgresqlDraftDatabase;
  let ledger: unknown = fileLedger;
  if (target === "supabase") {
    const stack = await draftSupabaseDatabase({ loaded, migrations: included });
    ledger = supabaseLedger(stack.ledger, included);
    database = stack;
  } else if (executed) {
    const drafted = await draftPostgresqlDatabase({
      loaded,
      migrations: [],
      execution: executed.execution,
    });
    ledger = drafted.ledger;
    database = drafted;
  } else {
    database = await draftPostgresqlDatabase({ loaded, migrations: included });
    // The draft database has just finished applying each native migration.
    if (native) ledger = native.ledger(new Date().toISOString());
  }
  const ledgerAction = await ledgerActionFor(
    recorded ? holdsNative(recorded) : holdsExactly(ledger),
  );
  refuseExisting([[ledgerAction, ledgerFile]]);
  const policyRelative = relative(loaded.projectRoot, policyPath);
  const policyTables = database.schema.map((table) => ({
    name:
      table.schema === "public" ? table.name : `${table.schema}.${table.name}`,
    columns: table.columns.map((column) => column.name),
  }));
  let policy: DraftPolicyReview;
  if (!exists(policyPath))
    policy = {
      path: policyRelative,
      action: "create",
      missing: [],
      extra: [],
      readable: true,
    };
  else {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(policyPath, "utf8"));
    } catch {
      parsed = undefined;
    }
    policy = reviewExistingDraftPolicy(policyRelative, parsed, policyTables);
  }

  if (write) {
    // Each file is created exclusively; a later failure removes this run's files.
    const created: string[] = [];
    try {
      if (ledgerAction === "create") {
        await createFile(loaded.projectRoot, ledgerPath, ledgerJson(ledger));
        created.push(ledgerPath);
      }
      if (policy.action === "create") {
        await createFile(
          loaded.projectRoot,
          policyPath,
          `${JSON.stringify(keepPolicy(recorded?.cutoff ?? included.at(-1)!.version, database.schema), null, 2)}\n`,
        );
        created.push(policyPath);
      }
      await createFile(
        loaded.projectRoot,
        recordsPath,
        database.records.map((line) => `${line}\n`).join(""),
      );
    } catch (error) {
      for (const path of created.reverse()) await rm(path, { force: true });
      throw error;
    }
  }
  return {
    mode: write ? "written" : "preview",
    target,
    ...(recorded ? { migrationTool: recorded.tool } : {}),
    through: names[index]!,
    ledger: names.slice(0, index + 1).map((filename) => ({ filename })),
    laterMigrations: names.slice(index + 1, index + 1 + DRAFT_LIST_LIMIT),
    records: { path: recordsFile, action: recordsAction },
    ledgerFile: { path: ledgerFile, action: ledgerAction },
    policy,
    tables: database.tables,
    skipped: database.skipped.slice(0, DRAFT_LIST_LIMIT),
    rowCount: database.records.length,
    nextCommand: `rehearsal baseline create${location.configFlag} --records=${recordsFile} --ledger=${ledgerFile}`,
  };
};
