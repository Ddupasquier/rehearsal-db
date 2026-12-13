/**
 * Purpose: Resolve and check the project-local files a baseline is prepared or
 * created from. A bad path is the caller's input, so it is refused as a
 * configuration error that names the path and the fix, never as an internal one.
 */

import { lstat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { RehearsalError } from "../shared/diagnostics.mjs";

const PROJECT_RELATIVE =
  "Check the path; it is relative to the project root and must name a file inside the project.";
const DRAFT =
  "`rehearsal baseline draft --through=<migration> --write` creates a first records file and ledger for plain SQL, Supabase, Prisma Migrate 7, Prisma 8, Drizzle and Knex projects.";

const invalidInput = (message: string, suggestions: readonly string[]) =>
  new RehearsalError({
    category: "configuration_invalid",
    code: "BASELINE_INPUT_INVALID",
    message,
    refused: "No further Rehearsal action was performed.",
    suggestions,
  });

const hasErrorCode = (error: unknown, code: string): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === code;

/** Resolve a required input path that must stay inside the project root. */
export const resolveProjectInput = (
  projectRoot: string,
  value: unknown,
  label: string,
): string => {
  if (typeof value !== "string" || value.trim() === "")
    throw invalidInput(`${label} is required.`, [PROJECT_RELATIVE]);
  const path = resolve(projectRoot, value);
  const owned = relative(projectRoot, path);
  if (
    owned === "" ||
    owned === ".." ||
    owned.startsWith(`..${sep}`) ||
    isAbsolute(owned)
  )
    throw invalidInput(`${label} must be a file inside the project root.`, [
      PROJECT_RELATIVE,
    ]);
  return path;
};

/**
 * Require an existing regular file. `draftable` inputs (records and ledger)
 * also point to `baseline draft`, which can create them.
 */
export const assertRegularInput = async (
  path: string,
  label: string,
  projectRoot: string,
  { draftable = false }: { readonly draftable?: boolean } = {},
): Promise<void> => {
  let stats: Awaited<ReturnType<typeof lstat>>;
  try {
    stats = await lstat(path);
  } catch (error) {
    if (hasErrorCode(error, "ENOENT"))
      throw invalidInput(
        `${label} ${JSON.stringify(relative(projectRoot, path))} does not exist.`,
        [PROJECT_RELATIVE, ...(draftable ? [DRAFT] : [])],
      );
    throw error;
  }
  if (stats.isSymbolicLink() || !stats.isFile())
    throw invalidInput(`${label} must be a regular project-local file.`, [
      "Pass the file itself, not a folder or a symbolic link.",
    ]);
};
