/** Owner-only, atomic run-result files with bounded retention in the project's `.rehearsal`. */
import { randomBytes, randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import {
  ARTIFACT_DIRECTORY_NAME,
  ensureArtifactDirectory,
} from "../../shared/artifact_directory.mjs";
import {
  parseRunResult,
  type RunResult,
  type RunResultCommand,
} from "./run_result.mjs";

export const RUN_RESULTS_DIRECTORY = "results";
export const LATEST_RUN_RESULT = "latest.json";
export const MAX_RETAINED_RUN_RESULTS = 20;
const MAX_RUN_RESULT_BYTES = 64 * 1024;
const RESULT_FILE = /^\d{8}T\d{6}Z-(?:run|verify|reset)-[a-f0-9]{8}\.json$/u;

const missing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";
const exists = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "EEXIST";
const ownedPrivately = (details: Stats): boolean =>
  (details.mode & 0o077) === 0 &&
  (typeof process.getuid !== "function" || details.uid === process.getuid());

/** Resolve `<artifactDirectory>/results`; the artifact directory must be named `.rehearsal`. */
export const runResultsDirectory = (artifactDirectory: string): string => {
  const root = resolve(artifactDirectory);
  if (basename(root) !== ARTIFACT_DIRECTORY_NAME)
    throw new Error(
      "Run results stay inside a directory named .rehearsal; nothing was written.",
    );
  return join(root, RUN_RESULTS_DIRECTORY);
};

export const createRunResultId = ({
  command,
  finishedAt,
}: {
  readonly command: RunResultCommand;
  readonly finishedAt: Date;
}): string =>
  `${finishedAt
    .toISOString()
    .replace(/[-:]/gu, "")
    .replace(/\.\d{3}Z$/u, "Z")}-${command}-${randomBytes(4).toString("hex")}`;

export const runResultPath = (artifactDirectory: string, resultId: string) =>
  join(runResultsDirectory(artifactDirectory), `${resultId}.json`);

/** Show a result path relative to the project when it is inside it. */
export const projectRelativePath = (projectRoot: string, path: string) => {
  const shown = relative(projectRoot, path);
  return shown === "" || shown.startsWith("..") || isAbsolute(shown)
    ? path
    : shown;
};

const assertPrivateDirectory = (details: Stats): void => {
  if (
    !details.isDirectory() ||
    details.isSymbolicLink() ||
    !ownedPrivately(details)
  )
    throw new Error(
      "The run results directory is not a private directory owned by you",
    );
};

/**
 * The shared helper creates or adopts `.rehearsal` (owner-only, never through a
 * symbolic link) with its self-ignoring `.gitignore`, so results stay out of Git.
 */
export const ensureResultsDirectory = async (
  artifactDirectory: string,
): Promise<string> => {
  const directory = runResultsDirectory(artifactDirectory);
  ensureArtifactDirectory(artifactDirectory);
  await mkdir(directory, { mode: 0o700 }).catch((error) => {
    if (!exists(error)) throw error;
  });
  assertPrivateDirectory(await lstat(directory));
  return directory;
};

/** Write through an owner-only temporary file and an atomic rename. */
export const replaceAtomically = async (path: string, bytes: string) => {
  const temporary = join(
    resolve(path, ".."),
    `.${basename(path)}.${randomUUID()}.tmp`,
  );
  try {
    await writeFile(temporary, bytes, { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
};

/** Keep the newest results; one undeletable entry never fails a saved result. */
const pruneRunResults = async (directory: string): Promise<void> => {
  const results = (await readdir(directory))
    .filter((name) => RESULT_FILE.test(name))
    .sort();
  for (const name of results.slice(
    0,
    Math.max(0, results.length - MAX_RETAINED_RUN_RESULTS),
  ))
    await rm(join(directory, name), { force: true }).catch(() => undefined);
};

/** Save one validated summary as `<resultId>.json` and as `latest.json`. */
export const writeRunResult = async ({
  artifactDirectory,
  result,
}: {
  readonly artifactDirectory: string;
  readonly result: RunResult;
}): Promise<string> => {
  const validated = parseRunResult(result);
  const bytes = `${JSON.stringify(validated, null, 2)}\n`;
  if (Buffer.byteLength(bytes) > MAX_RUN_RESULT_BYTES)
    throw new Error("The run result exceeds its size bound");
  const directory = await ensureResultsDirectory(artifactDirectory);
  const path = join(directory, `${validated.resultId}.json`);
  await replaceAtomically(path, bytes);
  await replaceAtomically(join(directory, LATEST_RUN_RESULT), bytes);
  await pruneRunResults(directory);
  return path;
};

/** Read `latest.json`; `null` means no result was saved yet. Unsafe files are refused. */
export const readLatestRunResult = async (
  artifactDirectory: string,
): Promise<RunResult | null> => {
  const directory = runResultsDirectory(artifactDirectory);
  try {
    assertPrivateDirectory(await lstat(directory));
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
  const path = join(directory, LATEST_RUN_RESULT);
  let details: Stats;
  try {
    details = await lstat(path);
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
  if (
    !details.isFile() ||
    details.isSymbolicLink() ||
    details.size > MAX_RUN_RESULT_BYTES ||
    !ownedPrivately(details)
  )
    throw new Error(
      "The latest run result is not a private regular file owned by you; it was not read.",
    );
  return parseRunResult(JSON.parse(await readFile(path, "utf8")));
};
