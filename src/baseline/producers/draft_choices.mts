/**
 * Which projects `baseline draft` supports, the migrations a draft can run through,
 * and the command that drafts a first baseline. Setup, the guide and doctor name the
 * same command.
 */
import { sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { loadRehearsalConfig } from "../../project/configuration.mjs";
import { readMigrationFileInventory } from "../../runtime/migrations/migration_history.mjs";
import { migrationFileNaming } from "../../runtime/migrations/formats/migration_file_naming.mjs";
import { executedDraftChoices } from "./executed_draft.mjs";
import { nativeDraftChoices } from "./native_draft.mjs";
import { readSqliteMigrations } from "./sqlite_baseline.mjs";

type Loaded = Awaited<ReturnType<typeof loadRehearsalConfig>>;

/** A PostgreSQL project's native tool that `baseline draft` supports, if it has one. */
const nativeTool = (loaded: Loaded) => {
  const tool = loaded.config.postgresql?.migrationTool?.kind;
  return loaded.config.runtime.target === "postgresql" &&
    (tool === "prisma" ||
      tool === "drizzle" ||
      tool === "knex" ||
      tool === "typeorm" ||
      tool === "prisma8")
    ? tool
    : undefined;
};

/**
 * `baseline draft` supports SQLite, Supabase and PostgreSQL with plain SQL, Prisma
 * Migrate 7, Prisma 8, Drizzle, Knex or TypeORM migrations.
 */
export const isDraftable = (loaded: Loaded) =>
  loaded.config.runtime.target === "sqlite" ||
  (loaded.config.runtime.target === "supabase" &&
    Boolean(loaded.paths.rehearsalConfig)) ||
  (loaded.config.runtime.target === "postgresql" &&
    Boolean(loaded.config.postgresql) &&
    (!loaded.config.postgresql?.migrationTool || Boolean(nativeTool(loaded))));

/**
 * The migrations a draft can run through, in order: file names, Prisma folders,
 * Drizzle journal entries or Knex or TypeORM files, or a Prisma 8 graph's newest migration.
 * None when the history is missing or unreadable.
 */
export const draftableMigrations = async (
  loaded: Loaded,
): Promise<readonly string[]> => {
  try {
    if (loaded.config.runtime.target === "sqlite")
      return readSqliteMigrations(loaded).map((file) => file.filename);
    const tool = nativeTool(loaded);
    if (tool === "knex" || tool === "typeorm" || tool === "prisma8")
      return await executedDraftChoices(tool, loaded);
    if (tool)
      return await nativeDraftChoices(tool, loaded.paths.migrationDirectory);
    return (
      await readMigrationFileInventory(
        new URL(
          "./",
          pathToFileURL(`${loaded.paths.migrationDirectory}${sep}`),
        ),
        {
          naming: migrationFileNaming(
            loaded.config.postgresql?.migrationFormat,
          ),
        },
      )
    ).map((file) => file.filename);
  } catch {
    return [];
  }
};

/** The exact command to run next, naming the newest migration when there is one. */
export const draftCommand = (migrations: readonly string[]) =>
  `rehearsal baseline draft --through=${migrations.at(-1) ?? "<migration>"}`;
