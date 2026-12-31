/** The guide's offer to draft a first baseline from the project's own migrations. */
import * as prompts from "@clack/prompts";
import {
  POSTGRESQL_DRAFT_FILES,
  draftPostgresqlBaseline,
} from "../baseline/producers/postgresql_draft.mjs";
import { draftableMigrations } from "../baseline/producers/draft_choices.mjs";
import { draftLocation } from "../baseline/producers/draft_location.mjs";
import {
  SQLITE_DRAFT_FILES,
  draftSqliteBaseline,
} from "../baseline/producers/sqlite_draft.mjs";
import type { loadRehearsalConfig } from "../project/configuration.mjs";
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

/** The records file a draft writes for this config, relative to the project. */
export const draftRecordsPath = async (loaded: Loaded) =>
  `${(await draftLocation(loaded)).folder}/${
    loaded.config.runtime.target === "sqlite"
      ? SQLITE_DRAFT_FILES.records
      : POSTGRESQL_DRAFT_FILES.records
  }`;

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
    console.log(`\n${renderBaselineDraft(preview, { guided: true })}\n`);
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

/** Confirm, then create the baseline from this config's drafted SQLite files. */
export const guideSqliteDraftCreate = async ({
  loaded,
  flags,
}: {
  loaded: Loaded;
  flags: RehearsalCliFlags;
}): Promise<string> => {
  const { folder } = await draftLocation(loaded);
  const records = `${folder}/${SQLITE_DRAFT_FILES.records}`;
  const ledger = `${folder}/${SQLITE_DRAFT_FILES.ledger}`;
  const accepted = await promptForConfirmation(
    `Create and activate the baseline from ${records} and ${ledger}?`,
    flags,
  );
  if (!accepted) {
    console.log("No changes made.");
    return "home";
  }
  flags.recordsPath = records;
  flags.ledgerPath = ledger;
  return "baseline create";
};
