/**
 * The database's first error line for a failed migration, kept privately next to the
 * saved result so `result explain` can show it. It is never part of the summary.
 */
import { lstat, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { redactDiagnosticValue } from "../../shared/diagnostics.mjs";
import {
  ensureResultsDirectory,
  replaceAtomically,
  runResultsDirectory,
} from "./run_result_storage.mjs";

export const MAX_RETAINED_DATABASE_ERRORS = 20;
const MAX_DATABASE_ERROR_BYTES = 4096;
const MAXIMUM_MESSAGE = 300;
const MAXIMUM_TOKEN = 64;
const RESULT_ID = /^\d{8}T\d{6}Z-(?:run|verify|reset)-[a-f0-9]{8}$/u;
const DATABASE_ERROR_FILE =
  /^\d{8}T\d{6}Z-(?:run|verify|reset)-[a-f0-9]{8}-database-error\.json$/u;

export interface DatabaseError {
  /** The first error line the database tool printed, with secrets masked. */
  readonly message: string;
  /** The token at the error position, when the tool reported one. */
  readonly token: string | null;
}

const reported = new WeakMap<object, DatabaseError>();

/** Carry the line with a failure or its diagnostic, outside every printed and serialized field. */
export const attachDatabaseError = (
  error: object,
  detail: DatabaseError,
): void => {
  reported.set(error, detail);
};

/**
 * The line a failure carries. The runtime manager's reader attaches it to the migration
 * diagnostic, which the thrown failure keeps as `context.migrationFailure`.
 */
export const attachedDatabaseError = (error: unknown): DatabaseError | null => {
  if (error === null || typeof error !== "object") return null;
  const direct = reported.get(error);
  if (direct) return direct;
  const context = (error as { context?: unknown }).context;
  const diagnostic =
    context !== null && typeof context === "object"
      ? (context as { migrationFailure?: unknown }).migrationFailure
      : null;
  return diagnostic !== null && typeof diagnostic === "object"
    ? (reported.get(diagnostic) ?? null)
    : null;
};

const masked = (value: string, maximum: number): string =>
  String(redactDiagnosticValue(value)).slice(0, maximum);

export const databaseErrorPath = (
  artifactDirectory: string,
  resultId: string,
): string => {
  if (!RESULT_ID.test(resultId))
    throw new Error("The database error belongs to an invalid result.");
  return join(
    runResultsDirectory(artifactDirectory),
    `${resultId}-database-error.json`,
  );
};

/** Keep the newest files; one undeletable entry never fails a save. */
const pruneDatabaseErrors = async (directory: string): Promise<void> => {
  const files = (await readdir(directory))
    .filter((name) => DATABASE_ERROR_FILE.test(name))
    .sort();
  for (const name of files.slice(
    0,
    Math.max(0, files.length - MAX_RETAINED_DATABASE_ERRORS),
  ))
    await rm(join(directory, name), { force: true }).catch(() => undefined);
};

/** Save one owner-only file named after its result. */
export const writeDatabaseError = async ({
  artifactDirectory,
  resultId,
  detail,
}: {
  readonly artifactDirectory: string;
  readonly resultId: string;
  readonly detail: DatabaseError;
}): Promise<string> => {
  const path = databaseErrorPath(artifactDirectory, resultId);
  const directory = await ensureResultsDirectory(artifactDirectory);
  await replaceAtomically(
    path,
    `${JSON.stringify(
      {
        schemaVersion: 1,
        resultId,
        message: masked(detail.message, MAXIMUM_MESSAGE),
        token:
          detail.token === null ? null : masked(detail.token, MAXIMUM_TOKEN),
      },
      null,
      2,
    )}\n`,
  );
  await pruneDatabaseErrors(directory);
  return path;
};

/** The saved line for one result, or `null` when none was saved or the file is not safe to read. */
export const readDatabaseError = async (
  artifactDirectory: string,
  resultId: string,
): Promise<DatabaseError | null> => {
  try {
    const path = databaseErrorPath(artifactDirectory, resultId);
    const details = await lstat(path);
    if (
      !details.isFile() ||
      details.size > MAX_DATABASE_ERROR_BYTES ||
      (details.mode & 0o077) !== 0 ||
      (typeof process.getuid === "function" && details.uid !== process.getuid())
    )
      return null;
    const value = JSON.parse(await readFile(path, "utf8")) as Record<
      string,
      unknown
    >;
    if (
      value === null ||
      typeof value !== "object" ||
      Object.keys(value).sort().join(",") !==
        "message,resultId,schemaVersion,token" ||
      value.schemaVersion !== 1 ||
      value.resultId !== resultId ||
      typeof value.message !== "string" ||
      value.message.length === 0 ||
      value.message.length > MAXIMUM_MESSAGE ||
      !(
        value.token === null ||
        (typeof value.token === "string" &&
          value.token.length > 0 &&
          value.token.length <= MAXIMUM_TOKEN)
      )
    )
      return null;
    // Mask again on the way out: the file may have been edited since it was saved.
    return {
      message: masked(value.message, MAXIMUM_MESSAGE),
      token:
        value.token === null
          ? null
          : masked(value.token as string, MAXIMUM_TOKEN),
    };
  } catch {
    return null;
  }
};
