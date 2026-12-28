/**
 * `baseline draft` for Knex, TypeORM and Prisma 8, whose migrations only their own tool can
 * apply. The draft database runs that tool through the isolated runner a rehearsal
 * uses, and the drafted ledger is what the tool recorded there, never the history of
 * the project's own database.
 */
import { mkdir, mkdtemp, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { loadRehearsalConfig } from "../../project/configuration.mjs";
import type { MigrationCutoff } from "../../runtime/migrations/migration_identity.mjs";
import {
  isIsolatedMigrationTool,
  isolatedBaselineFiles,
  isolatedToolProfile,
  type IsolatedInventory,
} from "../../runtime/migrations/native/isolated_migration_tools.mjs";
import { withIsolatedToolLabel } from "../../runtime/migrations/native/isolated_worker_label.mjs";
import { readKnexFailure } from "../../runtime/migrations/native/knex/knex_failure_diagnostic.mjs";
import { knexUnsharedFolderFailure } from "../../runtime/migrations/native/knex/knex_unshared_folder.mjs";
import {
  parsePrisma8CompiledBundle,
  readPrisma8CompiledFiles,
} from "../../runtime/migrations/native/prisma8/prisma8_inventory.mjs";
import { readConfiguredPrisma8Source } from "../../runtime/migrations/native/prisma8_source.mjs";
import { RehearsalError } from "../../shared/diagnostics.mjs";
import { deployIsolatedMigrations } from "../../targets/native/knex/knex_migration_process.mjs";
import { withKnexMigrationPhase } from "../../targets/native/knex/knex_migration_phase.mjs";
import { withKnexRestrictedRole } from "../../targets/native/knex/knex_restricted_role.mjs";
import { deployPrisma8Migrations } from "../../targets/native/prisma8_migration_process.mjs";
import type {
  PostgresqlDraftExecution,
  PostgresqlDraftTarget,
} from "../../targets/postgresql/postgresql_draft_database.mjs";
import { postgresqlDraftSchemaSql } from "../../targets/postgresql/postgresql_draft_rows.mjs";
import { PRISMA8_LEDGER_SQL } from "../../targets/postgresql/postgresql_prisma8_migrations.mjs";
import {
  draftError,
  passesCheck,
  resolveDraftThrough,
} from "./draft_common.mjs";
import {
  assertCompletePrisma8Ledger,
  verifyPrisma8Ledger,
} from "./prisma8_ledger.mjs";

type Loaded = Awaited<ReturnType<typeof loadRehearsalConfig>>;

export type ExecutedDraftTool = "knex" | "typeorm" | "prisma8";

export interface ExecutedDraftHistory {
  readonly tool: ExecutedDraftTool;
  /** What each migration is called: its Knex or TypeORM file, or Prisma 8 migration folder. */
  readonly names: readonly string[];
  /** The index of the last migration the baseline includes. */
  readonly through: number;
  readonly cutoff: MigrationCutoff;
  /** Applies the included migrations with the tool and returns its ledger. */
  readonly execution: PostgresqlDraftExecution<unknown>;
  /** Whether a ledger already records exactly the included migrations. */
  readonly records: (ledger: unknown) => boolean;
}

const TOOL_LABEL = {
  knex: "Knex",
  typeorm: "TypeORM",
  prisma8: "Prisma 8",
} as const;

const UNREADABLE = {
  knex: [
    "the Knex migrations",
    "Keep one <name>.cjs file per migration at the top of the folder and support files in subfolders, with no links or hidden files.",
  ],
  typeorm: [
    "the compiled TypeORM migrations",
    "Build your project first: Rehearsal reads the built .js files, not .ts. Keep one <13-digit timestamp>-<Name>.js file per migration at the top of the folder and support files in subfolders, with no links or hidden files.",
  ],
  prisma8: [
    "the compiled Prisma 8 migrations",
    "Install the project's dependencies and keep the compiled contract and migration folders as Prisma 8 writes them.",
  ],
} as const;
const unreadable = (tool: ExecutedDraftTool, migrationDirectory: string) =>
  draftError(
    "BASELINE_DRAFT_HISTORY_UNREADABLE",
    `Rehearsal could not read ${UNREADABLE[tool][0]} in ${migrationDirectory}${tool === "prisma8" ? " with the project's installed Prisma 8" : ""}.`,
    [UNREADABLE[tool][1]],
    "Rehearsal did not run a migration or write a file.",
  );
const changed = () =>
  draftError(
    "BASELINE_DRAFT_MIGRATION_CHANGED",
    "Your migrations changed while the draft was applying them.",
    ["Run baseline draft again once your migrations stop changing."],
    "Rehearsal wrote no file and removed the draft database.",
  );
const ledgerMismatch = (tool: ExecutedDraftTool) =>
  draftError(
    "BASELINE_DRAFT_LEDGER_MISMATCH",
    `${TOOL_LABEL[tool]} recorded a different migration history than the migrations the draft applied.`,
    ["Run baseline draft again; if it repeats, report it with this message."],
    "Rehearsal wrote no file and removed the draft database.",
  );

/**
 * Remove the folders the draft created on the way to its private folder, innermost
 * first, while each is empty. Anything another command put there since stays.
 */
const removeCreatedFolders = async (
  runtimeWorkdir: string,
  created: string | undefined,
) => {
  if (!created) return;
  const outermost = resolve(created);
  for (
    let folder = resolve(runtimeWorkdir);
    folder === outermost || folder.startsWith(`${outermost}${sep}`);
    folder = dirname(folder)
  ) {
    try {
      await rmdir(folder);
    } catch {
      return;
    }
  }
};

/**
 * A private folder for the tool's runner, inside the project's runtime folder, and the
 * outermost folder created on the way there when the runtime folder was new.
 */
const draftWorkdir = async (loaded: Loaded) => {
  const created = await mkdir(loaded.paths.runtimeWorkdir, {
    recursive: true,
    mode: 0o700,
  });
  try {
    return {
      workdir: await mkdtemp(
        join(loaded.paths.runtimeWorkdir, "baseline-draft-"),
      ),
      created,
    };
  } catch (error) {
    await removeCreatedFolders(loaded.paths.runtimeWorkdir, created);
    throw error;
  }
};

/**
 * Run the tool, then remove its private folder and the runtime folders the draft
 * created, so a preview leaves the project as it found it. A cleanup the runner could
 * not confirm keeps that folder, and the failure says where it is.
 */
const withDraftWorkdir = async <T,>(
  loaded: Loaded,
  tool: ExecutedDraftTool,
  work: (workdir: string) => Promise<T>,
): Promise<T> => {
  const { workdir, created } = await draftWorkdir(loaded);
  let keep = false;
  try {
    return await work(workdir);
  } catch (error) {
    if (error instanceof AggregateError) keep = true;
    if (error instanceof RehearsalError) throw error;
    // As in a rehearsal, an engine that cannot see the project is named; no migration ran.
    const unshared = knexUnsharedFolderFailure(
      { nativeFailure: readKnexFailure(error) },
      loaded,
    );
    if (unshared)
      throw new RehearsalError({
        category: "runtime_dependency_failure",
        code: "BASELINE_DRAFT_ENGINE_FOLDER_UNSHARED",
        message: unshared.message,
        expected: "the Docker engine shares the project folder",
        actual: error instanceof Error ? error.message : "unknown failure",
        refused: "Rehearsal wrote no file and removed the draft database.",
        suggestions: unshared.suggestions,
      });
    const kept = relative(loaded.projectRoot, workdir);
    throw new RehearsalError({
      category: "migration_candidate_failure",
      code: "BASELINE_DRAFT_MIGRATION_FAILED",
      message: `${TOOL_LABEL[tool]} could not apply your migrations through --through on a new, empty PostgreSQL database.`,
      expected:
        "every migration through --through runs on a new, empty database",
      actual: error instanceof Error ? error.message : "unknown failure",
      refused: keep
        ? `Rehearsal wrote no file and removed the draft database. It could not confirm the ${TOOL_LABEL[tool]} runner cleaned up, so it kept the runner's private files in ${kept}.`
        : "Rehearsal wrote no file and removed the draft database. SQL text and values are not shown.",
      suggestions: [
        keep
          ? `Check for a leftover runner with docker ps --all --filter label=com.rehearsal-db.project=${loaded.config.runtime.projectId}, then delete ${kept}.`
          : "Fix the failing migration, or choose an earlier --through. Then run baseline draft again.",
      ],
    });
  } finally {
    if (!keep) {
      await rm(workdir, { recursive: true, force: true });
      await removeCreatedFolders(loaded.paths.runtimeWorkdir, created);
    }
  }
};

/** The tables each isolated tool keeps its own history in, left out of drafted rows. */
const LEDGER_TABLES = {
  knex: ["public.knex_migrations", "public.knex_migrations_lock"],
  typeorm: ["public.migrations"],
} as const;

const isolatedHistory = async (
  loaded: Loaded,
  migrationDirectory: string,
  through: string,
): Promise<ExecutedDraftHistory> => {
  const tool = loaded.config.postgresql?.migrationTool;
  if (!isIsolatedMigrationTool(tool))
    throw unreadable("knex", migrationDirectory);
  const profile = isolatedToolProfile(tool.kind);
  const source = pathToFileURL(`${loaded.paths.migrationDirectory}/`);
  const contents = new Map<string, Buffer>();
  let inventory: IsolatedInventory;
  try {
    inventory = await profile.readInventory(source, {
      onBytes: (name, bytes) => {
        contents.set(name, Buffer.from(bytes));
      },
    });
  } catch {
    throw unreadable(tool.kind, migrationDirectory);
  }
  const names = inventory.entries.map((entry) => entry.filename);
  const index = resolveDraftThrough(
    inventory.entries.map((entry) => ({
      filename: entry.filename,
      version: entry.filename.replace(/\.(?:c|m)?js$/u, ""),
    })),
    through,
    migrationDirectory,
    {
      names,
      accepts:
        tool.kind === "knex"
          ? "its file name, with or without .cjs"
          : "its built file name, with or without .js",
    },
  );
  const included = inventory.entries.slice(0, index + 1);
  const includedNames = new Set(included.map((entry) => entry.filename));
  // What a baseline through this migration keeps: these migrations, their TypeORM
  // source maps and declarations, and every support file.
  const kept = (files: IsolatedInventory["files"]) =>
    isolatedBaselineFiles(profile, files, includedNames);
  const files = kept(inventory.files);
  const assertUnchanged = async () => {
    let now: IsolatedInventory;
    try {
      now = await profile.readInventory(source);
    } catch {
      throw changed();
    }
    if (JSON.stringify(kept(now.files)) !== JSON.stringify(files))
      throw changed();
  };
  const projectId = loaded.config.runtime.projectId;
  const database = loaded.config.postgresql!.database;
  return {
    tool: tool.kind,
    names,
    through: index,
    cutoff: { kind: tool.kind, name: included.at(-1)!.filename },
    records: (ledger) =>
      passesCheck(() => {
        if (
          profile.verifyLedger({ rows: ledger, entries: inventory.entries })
            .length !== included.length
        )
          throw new Error("A different number of migrations.");
      }),
    execution: {
      schemaSql: postgresqlDraftSchemaSql([], LEDGER_TABLES[tool.kind]),
      apply: (target: PostgresqlDraftTarget, prepare) =>
        // The worker's messages name the tool, as in a rehearsal.
        withIsolatedToolLabel(tool, () =>
          withDraftWorkdir(loaded, tool.kind, async (workdir) => {
            // The tool applies every migration in its folder, so it gets a copy holding
            // exactly the included ones and every file a baseline keeps.
            const directory = join(workdir, "migrations");
            for (const file of files) {
              const path = join(directory, ...file.filename.split("/"));
              await mkdir(dirname(path), { recursive: true, mode: 0o700 });
              await writeFile(path, contents.get(file.filename)!, {
                flag: "wx",
                mode: 0o600,
              });
            }
            contents.clear();
            const copy = await profile.readInventory(
              pathToFileURL(`${directory}/`),
            );
            if (JSON.stringify(copy.files) !== JSON.stringify(files))
              throw changed();
            const binding = profile.binding({
              tool,
              codeFiles: copy.files,
              toolchainSha256: (
                await profile.inspectToolchain({
                  projectRoot: loaded.projectRoot,
                  tool,
                })
              ).sha256,
            });
            // As in a rehearsal, prerequisites run inside the restricted worker phase,
            // which the deploy then joins. Like a rehearsal's replay, it is the baseline
            // phase, named once the role is cleaned up.
            await withKnexMigrationPhase("baseline", () =>
              withKnexRestrictedRole({
                projectId,
                database,
                runtimeWorkdir: workdir,
                runSql: target.runSql,
                assertOwnedTarget: target.assertOwnedTarget,
                verifyTarget: async () => target.assertOwnedTarget(),
                work: async () => {
                  await prepare();
                  await deployIsolatedMigrations({
                    projectRoot: loaded.projectRoot,
                    tool,
                    directory,
                    runtimeWorkdir: workdir,
                    projectId,
                    entries: copy.entries,
                    binding,
                    databaseUrl: target.databaseUrl,
                    runSql: target.runSql,
                    assertOwnedTarget: target.assertOwnedTarget,
                    assertExpectedBaseline: assertUnchanged,
                  });
                },
              }),
            );
            let rows: readonly unknown[];
            try {
              rows = profile.verifyLedger({
                rows: profile.ledgerRows(target.runSql(profile.ledgerSql)),
                entries: copy.entries,
              });
            } catch {
              throw ledgerMismatch(tool.kind);
            }
            if (rows.length !== included.length)
              throw ledgerMismatch(tool.kind);
            return rows;
          }),
        ),
    },
  };
};

const prisma8History = async (
  loaded: Loaded,
  migrationDirectory: string,
  through: string,
): Promise<ExecutedDraftHistory> => {
  const tool = loaded.config.postgresql?.migrationTool;
  if (tool?.kind !== "prisma8") throw unreadable("prisma8", migrationDirectory);
  let source: Awaited<ReturnType<typeof readConfiguredPrisma8Source>>;
  try {
    source = await readConfiguredPrisma8Source(loaded);
  } catch {
    throw unreadable("prisma8", migrationDirectory);
  }
  const names = source.entries.map((entry) => entry.name);
  const index = resolveDraftThrough(
    source.entries.map((entry) => ({
      filename: entry.filename,
      version: entry.name,
    })),
    through,
    migrationDirectory,
    { names, accepts: "its migration folder" },
  );
  if (index !== source.entries.length - 1)
    throw draftError(
      "BASELINE_DRAFT_PRISMA8_PARTIAL",
      `A Prisma 8 baseline holds the whole compiled migration graph, so --through must name its newest migration, ${names.at(-1)}.`,
      [
        `Run rehearsal baseline draft --through=${names.at(-1)}. Prisma 8's compiled head contract names the newest migration, and Rehearsal does not rewrite it to stop earlier.`,
      ],
      "Rehearsal did not run a migration or write a file.",
    );
  const contractFile = resolve(loaded.projectRoot, tool.contractFile);
  const assertUnchanged = async () => {
    let now: ReturnType<typeof parsePrisma8CompiledBundle>;
    try {
      now = parsePrisma8CompiledBundle(
        await readPrisma8CompiledFiles(
          pathToFileURL(`${loaded.paths.migrationDirectory}/`),
          { contractFile: pathToFileURL(contractFile) },
        ),
      );
    } catch {
      throw changed();
    }
    if (JSON.stringify(now.entries) !== JSON.stringify(source.entries))
      throw changed();
  };
  const complete = (ledger: unknown) =>
    assertCompletePrisma8Ledger(
      verifyPrisma8Ledger({
        value: ledger,
        entries: source.entries,
        profileHash: source.binding.profileHash,
      }),
      source.entries.length,
    );
  return {
    tool: "prisma8",
    names,
    through: index,
    cutoff: source.entries.at(-1)!.nativeIdentity,
    records: (ledger) => passesCheck(() => complete(ledger)),
    execution: {
      schemaSql: postgresqlDraftSchemaSql(["prisma_contract"]),
      apply: async (target: PostgresqlDraftTarget, prepare) => {
        // As in a rehearsal, prerequisites run before the tool.
        await prepare();
        return withDraftWorkdir(loaded, "prisma8", async (workdir) => {
          // Like a plain SQL draft, the tool replays the future baseline's migrations.
          await deployPrisma8Migrations({
            phase: "baseline",
            projectRoot: loaded.projectRoot,
            tool,
            directory: loaded.paths.migrationDirectory,
            contractFile,
            runtimeWorkdir: workdir,
            entries: source.entries,
            binding: source.binding,
            databaseUrl: target.databaseUrl,
            assertOwnedTarget: target.assertOwnedTarget,
            assertExpectedBaseline: assertUnchanged,
          });
          try {
            return complete(JSON.parse(target.runSql(PRISMA8_LEDGER_SQL)));
          } catch {
            throw ledgerMismatch("prisma8");
          }
        });
      },
    },
  };
};

/**
 * The migrations `--through` can name: every Knex or TypeORM migration file, or a
 * Prisma 8 graph's newest migration, since its baseline holds the whole graph.
 */
export const executedDraftChoices = async (
  tool: ExecutedDraftTool,
  loaded: Loaded,
): Promise<readonly string[]> => {
  const directory = pathToFileURL(`${loaded.paths.migrationDirectory}/`);
  if (tool !== "prisma8")
    return (
      await isolatedToolProfile(tool).readInventory(directory)
    ).entries.map((entry) => entry.filename);
  const migrationTool = loaded.config.postgresql?.migrationTool;
  if (migrationTool?.kind !== "prisma8") return [];
  const newest = parsePrisma8CompiledBundle(
    await readPrisma8CompiledFiles(directory, {
      contractFile: pathToFileURL(
        resolve(loaded.projectRoot, migrationTool.contractFile),
      ),
    }),
  ).entries.at(-1);
  return newest ? [newest.name] : [];
};

/** Read the history and resolve `--through` before any database starts. */
export const readExecutedDraftHistory = (
  tool: ExecutedDraftTool,
  {
    loaded,
    migrationDirectory,
    through,
  }: { loaded: Loaded; migrationDirectory: string; through: string },
): Promise<ExecutedDraftHistory> =>
  (tool === "prisma8" ? prisma8History : isolatedHistory)(
    loaded,
    migrationDirectory,
    through,
  );
