/**
 * Create a Rehearsal artifact directory that keeps its local data copies out of
 * Git. Every target writes baselines, runtimes, receipts and secrets below one
 * `.rehearsal` directory, so a single self-ignoring file covers all of them.
 */
import * as fs from "node:fs";
import { basename, join, resolve } from "node:path";
import { RehearsalError } from "./diagnostics.mjs";

export const ARTIFACT_DIRECTORY_NAME = ".rehearsal";
export const ARTIFACT_IGNORE_FILENAME = ".gitignore";
/** `*` also matches this file, so the directory never appears in `git status`. */
export const ARTIFACT_IGNORE_CONTENT =
  "# Created by Rehearsal. Local data copies in this directory stay out of Git.\n*\n";

const refuse = (code: string, message: string, suggestion: string) =>
  new RehearsalError({
    category: "unsafe_environment",
    code,
    message,
    refused: "Rehearsal did not create, replace, or write through it.",
    suggestions: [suggestion],
  });

const unsafeDirectory = () =>
  refuse(
    "ARTIFACT_DIRECTORY_UNSAFE",
    "The Rehearsal artifact directory must be a real directory named .rehearsal, not a symbolic link or file.",
    "Move the existing .rehearsal entry aside, then retry so Rehearsal can create the directory.",
  );

const unsafeIgnoreFile = () =>
  refuse(
    "ARTIFACT_IGNORE_FILE_UNSAFE",
    "The .rehearsal/.gitignore entry is a symbolic link or not a regular file, so it cannot keep local data copies out of Git.",
    "Replace .rehearsal/.gitignore with a regular file, or remove it so Rehearsal can recreate it.",
  );

const errorCode = (error: unknown): string | undefined =>
  (error as NodeJS.ErrnoException | undefined)?.code;

const lstatIfPresent = (path: string): fs.Stats | null => {
  try {
    return fs.lstatSync(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
};

const assertRealDirectory = (path: string): void => {
  const details = lstatIfPresent(path);
  if (!details || details.isSymbolicLink() || !details.isDirectory())
    throw unsafeDirectory();
};

/** Remove only the exact file this call created; otherwise preserve evidence. */
const retirePartialIgnoreFile = (path: string, created: fs.Stats): void => {
  try {
    const current = fs.lstatSync(path);
    if (
      current.isFile() &&
      current.dev === created.dev &&
      current.ino === created.ino
    )
      fs.unlinkSync(path);
  } catch {
    // The original write failure is the actionable error.
  }
};

/** Exclusive, no-follow create; an existing regular file is never modified. */
const writeIgnoreFile = (root: string): void => {
  const path = join(root, ARTIFACT_IGNORE_FILENAME);
  const existing = lstatIfPresent(path);
  if (existing) {
    if (existing.isFile()) return;
    throw unsafeIgnoreFile();
  }
  let descriptor: number;
  try {
    descriptor = fs.openSync(
      path,
      fs.constants.O_WRONLY |
        fs.constants.O_CREAT |
        fs.constants.O_EXCL |
        fs.constants.O_NOFOLLOW,
      0o600,
    );
  } catch (error) {
    // A concurrent Rehearsal command may have created it first.
    if (errorCode(error) === "EEXIST" && lstatIfPresent(path)?.isFile()) return;
    if (errorCode(error) === "EEXIST" || errorCode(error) === "ELOOP")
      throw unsafeIgnoreFile();
    throw error;
  }
  let created: fs.Stats | undefined;
  try {
    created = fs.fstatSync(descriptor);
    fs.writeFileSync(descriptor, ARTIFACT_IGNORE_CONTENT);
    fs.fsyncSync(descriptor);
  } catch (error) {
    fs.closeSync(descriptor);
    if (created) retirePartialIgnoreFile(path, created);
    throw error;
  }
  fs.closeSync(descriptor);
};

/**
 * Create (or adopt) the configured `.rehearsal` directory with owner-only
 * permissions and make sure it carries a self-ignoring `.gitignore`. Call it
 * wherever Rehearsal is about to write into the directory. Symbolic links are
 * refused rather than followed.
 */
export const ensureArtifactDirectory = (artifactDirectory: string): string => {
  const root = resolve(artifactDirectory);
  if (basename(root) !== ARTIFACT_DIRECTORY_NAME) throw unsafeDirectory();
  if (!lstatIfPresent(root))
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  assertRealDirectory(root);
  writeIgnoreFile(root);
  return root;
};
