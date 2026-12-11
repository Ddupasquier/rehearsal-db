/** The guide's offer to draft a first baseline from the project's own migrations. */
import * as prompts from "@clack/prompts";
import { sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  POSTGRESQL_DRAFT_RECORDS,
  draftPostgresqlBaseline,
} from "../baseline/producers/postgresql_draft.mjs";
import { nativeDraftChoices } from "../baseline/producers/native_draft.mjs";
import { readSqliteMigrations } from "../baseline/producers/sqlite_baseline.mjs";
import {
  SQLITE_DRAFT_LEDGER,
  SQLITE_DRAFT_RECORDS,
  draftSqliteBaseline,
} from "../baseline/producers/sqlite_draft.mjs";
import type { loadRehearsalConfig } from "../project/configuration.mjs";
import { readMigrationFileInventory } from "../runtime/migrations/migration_history.mjs";
import {
  redactDiagnosticValue,
  RehearsalError,
} from "../shared/diagnostics.mjs";
import type { RehearsalCliFlags } from "./arguments.mjs";
import { renderBaselineDraft } from "./presentation/baseline_draft_rendering.mjs";
import {
  promptForChoice,
  promptForConfirmation,
  useStyledPrompts,
} from "./presentation/terminal.mjs";
import { explainSqliteDraftFailure } from "./runtime/sqlite_failure.mjs";

type Loaded = Awaited<ReturnType<typeof loadRehearsalConfig>>;

const MIGRATION_CHOICES = 30;

/** A PostgreSQL project's native tool that `baseline draft` supports, if it has one. */
const nativeTool = (loaded: Loaded) => {
  const tool = loaded.config.postgresql?.migrationTool?.kind;
  return loaded.config.runtime.target === "postgresql" &&
    (tool === "prisma" || tool === "drizzle")
    ? tool
    : undefined;
};

/**
 * `baseline draft` supports SQLite, Supabase and PostgreSQL with plain SQL, Prisma
 * Migrate 7 or Drizzle migrations.
 */
export const isDraftable = (loaded: Loaded) =>
  loaded.config.runtime.target === "sqlite" ||
  (loaded.config.runtime.target === "supabase" &&
    Boolean(loaded.paths.rehearsalConfig)) ||
  (loaded.config.runtime.target === "postgresql" &&
    Boolean(loaded.config.postgresql) &&
    (!loaded.config.postgresql?.migrationTool || Boolean(nativeTool(loaded))));

/** The records file a draft writes, relative to the project. */
export const draftRecordsPath = (loaded: Loaded) =>
  loaded.config.runtime.target === "sqlite"
    ? SQLITE_DRAFT_RECORDS
    : POSTGRESQL_DRAFT_RECORDS;

/**
 * The migrations a draft can run through, in order: file names, Prisma folders, or
 * Drizzle's last journal entry, since its baseline includes the whole journal. None
 * when the history is missing or unreadable.
 */
export const draftableMigrations = async (
  loaded: Loaded,
): Promise<readonly string[]> => {
  try {
    if (loaded.config.runtime.target === "sqlite")
      return readSqliteMigrations(loaded).map((file) => file.filename);
    const tool = nativeTool(loaded);
    if (tool)
      return await nativeDraftChoices(tool, loaded.paths.migrationDirectory);
    return (
      await readMigrationFileInventory(
        new URL(
          "./",
          pathToFileURL(`${loaded.paths.migrationDirectory}${sep}`),
        ),
      )
    ).map((file) => file.filename);
  } catch {
    return [];
  }
};

/** The exact command to run next, naming the newest migration when there is one. */
export const draftCommand = (migrations: readonly string[]) =>
  `rehearsal baseline draft --through=${migrations.at(-1) ?? "<migration>"}`;

const show = (flags: RehearsalCliFlags, text: string, title: string) => {
  if (useStyledPrompts(flags)) prompts.note(text, title);
  else console.log(`\n${title.toUpperCase()}\n${text}\n`);
};

/**
 * Ask which migration the baseline includes, show the draft, and only on approval
 * return the `baseline draft --write` command for the guide to run.
 */
export const guideBaselineDraft = async ({
  loaded,
  flags,
}: {
  loaded: Loaded;
  flags: RehearsalCliFlags;
}): Promise<string> => {
  const migrations = await draftableMigrations(loaded);
  if (!migrations.length) {
    show(
      flags,
      "Add your schema migrations first; the draft builds its database from them.",
      "No migrations yet",
    );
    return "home";
  }
  const choice = await promptForChoice({
    message:
      "Which migration does the baseline already include? Later ones become rehearsal candidates.",
    flags,
    options: [
      ...migrations
        .slice(-MIGRATION_CHOICES)
        .reverse()
        .map((filename) => ({ label: filename, command: filename })),
      { label: "Back", command: "exit" },
    ],
  });
  if (!choice || choice.command === "exit") return "home";
  try {
    const options = { through: choice.command, write: false };
    const preview =
      loaded.config.runtime.target === "sqlite"
        ? await draftSqliteBaseline(loaded, options)
        : await draftPostgresqlBaseline(loaded, options);
    console.log(`\n${renderBaselineDraft(preview)}\n`);
    if (
      [preview.records, preview.ledgerFile].some(
        (file) => file.action === "exists",
      )
    )
      return "home";
    const accepted = await promptForConfirmation(
      "Write these files? Rehearsal never overwrites an existing file.",
      flags,
    );
    if (!accepted) {
      console.log("No changes made.");
      return "home";
    }
    flags.throughMigration = choice.command;
    flags.write = true;
    return "baseline draft";
  } catch (caught) {
    const error = explainSqliteDraftFailure(caught);
    const lines =
      error instanceof RehearsalError
        ? [error.message, ...error.suggestions]
        : [error instanceof Error ? error.message : String(error)];
    show(
      flags,
      lines.map((line) => String(redactDiagnosticValue(line))).join("\n"),
      "The draft needs attention",
    );
    return "home";
  }
};

/** Confirm, then create the baseline from the drafted SQLite files. */
export const guideSqliteDraftCreate = async (
  flags: RehearsalCliFlags,
): Promise<string> => {
  const accepted = await promptForConfirmation(
    `Create and activate the baseline from ${SQLITE_DRAFT_RECORDS} and ${SQLITE_DRAFT_LEDGER}?`,
    flags,
  );
  if (!accepted) {
    console.log("No changes made.");
    return "home";
  }
  flags.recordsPath = SQLITE_DRAFT_RECORDS;
  flags.ledgerPath = SQLITE_DRAFT_LEDGER;
  return "baseline create";
};
