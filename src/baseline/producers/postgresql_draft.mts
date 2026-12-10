/**
 * `baseline draft` for plain PostgreSQL and Supabase: the migration ledger through a
 * named migration, synthetic NDJSON records from a throwaway database built from those
 * migrations, and, when the project has none, a privacy policy for those records.
 * Plain PostgreSQL uses one container; Supabase uses a throwaway local stack whose CLI
 * records the ledger's statements. It never connects to an existing database.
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

type Loaded = Awaited<ReturnType<typeof loadRehearsalConfig>>;

export const POSTGRESQL_DRAFT_RECORDS = "rehearsal/synthetic-data.ndjson";
export const POSTGRESQL_DRAFT_LEDGER = "rehearsal/migration-ledger.json";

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
  readonly through: string;
  /** The ledger's migrations; the file itself also holds their SQL. */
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
const ledgerJson = (ledger: readonly PostgresqlDraftLedgerEntry[]) =>
  `${JSON.stringify(ledger, null, 2)}\n`;

/** Every column KEEP: each value in the drafted records is synthetic. */
const keepPolicy = (
  cutoff: string,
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
  if (!(
    (target === "postgresql" &&
      loaded.config.postgresql &&
      !loaded.config.postgresql.migrationTool) ||
    (target === "supabase" &&
      loaded.config.supabase &&
      loaded.paths.rehearsalConfig)
  ))
    throw draftError(
      "BASELINE_DRAFT_TARGET_UNSUPPORTED",
      "baseline draft supports SQLite, Supabase and PostgreSQL projects with plain SQL migrations.",
      [
        "Prisma and Drizzle keep their own migration history; prepare their records and ledger as described in https://ddupasquier.github.io/rehearsal-db/baselines/, then run rehearsal baseline prepare.",
      ],
      "Rehearsal did not run a migration or write a file.",
    );
  const migrationDirectory = relative(
    loaded.projectRoot,
    loaded.paths.migrationDirectory,
  );
  let files: MigrationFileEntry[];
  try {
    files = await readMigrationFileInventory(
      new URL("./", pathToFileURL(`${loaded.paths.migrationDirectory}${sep}`)),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    files = [];
  }
  const index = resolveDraftThrough(files, through, migrationDirectory);
  const included = files.slice(0, index + 1);
  const fileLedger: PostgresqlDraftLedgerEntry[] = await Promise.all(
    included.map(async (file) => {
      const bytes = await readFile(
        join(loaded.paths.migrationDirectory, file.filename),
      );
      if (createHash("sha256").update(bytes).digest("hex") !== file.fileSha256)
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
  const recordsPath = await projectFile(
    loaded.projectRoot,
    POSTGRESQL_DRAFT_RECORDS,
  );
  const ledgerPath = await projectFile(
    loaded.projectRoot,
    POSTGRESQL_DRAFT_LEDGER,
  );
  const policyPath = await projectFile(
    loaded.projectRoot,
    loaded.paths.sanitizationPolicy,
  );
  const recordsAction: DraftFileAction = exists(recordsPath)
    ? "exists"
    : "create";
  const ledgerActionFor = async (
    ledger: readonly PostgresqlDraftLedgerEntry[],
  ): Promise<DraftFileAction> =>
    !exists(ledgerPath)
      ? "create"
      : (await readFile(ledgerPath, "utf8")) === ledgerJson(ledger)
        ? "unchanged"
        : "exists";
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
    [recordsAction, POSTGRESQL_DRAFT_RECORDS],
    ...(target === "postgresql"
      ? [[await ledgerActionFor(fileLedger), POSTGRESQL_DRAFT_LEDGER] as const]
      : []),
  ]);

  let database: PostgresqlDraftDatabase;
  let ledger: readonly PostgresqlDraftLedgerEntry[] = fileLedger;
  if (target === "supabase") {
    const stack = await draftSupabaseDatabase({ loaded, migrations: included });
    ledger = supabaseLedger(stack.ledger, included);
    database = stack;
  } else
    database = await draftPostgresqlDatabase({ loaded, migrations: included });
  const ledgerAction = await ledgerActionFor(ledger);
  refuseExisting([[ledgerAction, POSTGRESQL_DRAFT_LEDGER]]);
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
          `${JSON.stringify(keepPolicy(included.at(-1)!.version, database.schema), null, 2)}\n`,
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
    through: included.at(-1)!.filename,
    ledger: included.map(({ filename }) => ({ filename })),
    laterMigrations: files
      .slice(index + 1)
      .map((file) => file.filename)
      .slice(0, DRAFT_LIST_LIMIT),
    records: { path: POSTGRESQL_DRAFT_RECORDS, action: recordsAction },
    ledgerFile: { path: POSTGRESQL_DRAFT_LEDGER, action: ledgerAction },
    policy,
    tables: database.tables,
    skipped: database.skipped.slice(0, DRAFT_LIST_LIMIT),
    rowCount: database.records.length,
    nextCommand: `rehearsal baseline create --records=${POSTGRESQL_DRAFT_RECORDS} --ledger=${POSTGRESQL_DRAFT_LEDGER}`,
  };
};
