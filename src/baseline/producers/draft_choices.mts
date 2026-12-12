/**
 * Which projects `baseline draft` supports, the migrations a draft can run through,
 * and the command that drafts a first baseline. Setup, the guide and doctor name the
 * same command.
 */
import { sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { loadRehearsalConfig } from "../../project/configuration.mjs";
import { readMigrationFileInventory } from "../../runtime/migrations/migration_history.mjs";
import { nativeDraftChoices } from "./native_draft.mjs";
import { readSqliteMigrations } from "./sqlite_baseline.mjs";

type Loaded = Awaited<ReturnType<typeof loadRehearsalConfig>>;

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

/**
 * The migrations a draft can run through, in order: file names, Prisma folders or
 * Drizzle journal entries. None when the history is missing or unreadable.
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
