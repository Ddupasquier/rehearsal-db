/** Project-wide mutation lock and installed-package integrity guard. */

import { createHash, randomBytes } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { REHEARSAL_VERSION, RehearsalError } from "./diagnostics.mjs";
import type { MigrationFailureDiagnostic } from "../runtime/migrations/migration_failure.mjs";
import {
  refreshLiveOperationProgress,
  type OperationProgressSnapshot,
  type RecentOperationProgress,
} from "./operation_progress_contract.mjs";
import {
  archiveOperationProgress,
  readOwnedOperationProgress,
  readOwnedOperationProgressRecord,
  readRecentOperationHistory,
  writeOwnedOperationProgress,
  type RecentOperationFailure,
} from "./operation_progress_storage.mjs";
import { rehearsalCoordinationDirectory } from "./development_storage.mjs";

const lockRoot = () =>
  rehearsalCoordinationDirectory("rehearsal-db-operation-locks");
const OPERATION_KINDS = new Set([
  "stop-stale",
  "baseline create",
  "baseline draft",
  "baseline prepare",
  "baseline refresh",
  "cleanup",
  "discard",
  "guide",
  "help",
  "identity claim",
  "identity connect",
  "identity draft",
  "identity sign-in",
  "init",
  "migrate",
  "measure impact",
  "open",
  "privacy key",
  "refresh",
  "reset",
  "run",
  "setup",
  "source apply",
  "source retire",
  "start",
  "stop",
]);

/** The lock kind for a command; any other guided step records the session kind. */
export const projectOperationKind = (command: string): string =>
  OPERATION_KINDS.has(command) ? command : "guide";

const operationInProgressError = (owner: LockOwner): RehearsalError => {
  const holder =
    owner.command === "guide"
      ? "a guided session"
      : `rehearsal ${owner.command}`;
  return new RehearsalError({
    category: "operation_in_progress",
    code: "PROJECT_OPERATION_IN_PROGRESS",
    message: `Another Rehearsal operation is already running for this project: ${holder} (PID ${owner.pid}), started ${owner.startedAt}.`,
    expected: "no other Rehearsal operation changing this project",
    actual: `${holder} holds the project lock`,
    context: {
      operation: owner.command,
      pid: owner.pid,
      startedAt: owner.startedAt,
    },
    refused: "This command did not start, so nothing was changed.",
    suggestions: [
      owner.command === "open"
        ? "Close that rehearsal open session with Ctrl+C in its terminal, then retry."
        : owner.command === "guide"
          ? "Let that guided session finish its current action or exit it, then retry."
          : "Wait for that operation to finish, then retry. rehearsal activity shows its progress.",
    ],
  });
};

export interface InstalledPackageFingerprint {
  readonly files: number;
  readonly sha256: string;
}

export interface ProjectOperation {
  readonly command: string;
  readonly id: string;
  readonly startedAt: string;
  writeProgress(
    progress: OperationProgressSnapshot,
    migrationFailure?: MigrationFailureDiagnostic,
  ): Promise<void>;
  release(): Promise<void>;
  releaseSync(): void;
}

interface LockOwner {
  formatVersion: number;
  pid: number;
  command: string;
  projectHash: string;
  token: string;
  startedAt: string;
  rehearsalVersion?: string;
}

export type ProjectOperationState = Readonly<{
  schemaVersion: 1;
  state: "idle" | "busy" | "stale" | "invalid";
  operation: Readonly<{
    kind: string;
    startedAt: string;
    rehearsalVersion: string | null;
    progress: OperationProgressSnapshot | null;
  }> | null;
  recent: readonly RecentOperationProgress[] | null;
  recentFailures?: readonly RecentOperationFailure[] | null;
}>;

const hasErrorCode = (error: unknown, code: string): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === code;

const parseLockOwner = (source: string): LockOwner => {
  const value: unknown = JSON.parse(source);
  if (
    typeof value !== "object" ||
    value === null ||
    !("formatVersion" in value) ||
    !Number.isSafeInteger(value.formatVersion) ||
    ![1, 2].includes(value.formatVersion as number) ||
    !("pid" in value) ||
    !Number.isSafeInteger(value.pid) ||
    Number(value.pid) < 1 ||
    !("command" in value) ||
    typeof value.command !== "string" ||
    !OPERATION_KINDS.has(value.command) ||
    !("projectHash" in value) ||
    typeof value.projectHash !== "string" ||
    !/^[a-f0-9]{64}$/u.test(value.projectHash) ||
    !("token" in value) ||
    typeof value.token !== "string" ||
    !/^[a-f0-9]{32}$/u.test(value.token) ||
    !("startedAt" in value) ||
    typeof value.startedAt !== "string" ||
    !Number.isFinite(Date.parse(value.startedAt)) ||
    new Date(value.startedAt).toISOString() !== value.startedAt ||
    ("rehearsalVersion" in value &&
      (typeof value.rehearsalVersion !== "string" ||
        value.rehearsalVersion.length === 0 ||
        value.rehearsalVersion.length > 64 ||
        !/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?(?:\+[a-zA-Z0-9.-]+)?$/u.test(
          value.rehearsalVersion,
        )))
  ) {
    throw new Error("The Rehearsal operation-lock owner is invalid.");
  }
  return value as LockOwner;
};

const digest = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

const readPrivateLockOwner = async (ownerPath: string): Promise<LockOwner> => {
  const details = await lstat(ownerPath);
  if (
    !details.isFile() ||
    details.isSymbolicLink() ||
    details.size > 4096 ||
    (details.mode & 0o077) !== 0 ||
    (typeof process.getuid === "function" && details.uid !== process.getuid())
  )
    throw new Error("The operation-lock owner file is unsafe.");
  return parseLockOwner(await readFile(ownerPath, "utf8"));
};

const packageFiles = async (
  root: string,
  directory: string,
): Promise<string[]> =>
  (
    await Promise.all(
      (await readdir(directory, { withFileTypes: true })).map((entry) => {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) return packageFiles(root, path);
        return entry.isFile() ? [relative(root, path)] : [];
      }),
    )
  ).flat();

/**
 * Reads this many package files at once. On a slow drive whose cache has been evicted,
 * one-by-one reads wait on the drive for every file; concurrent reads let it serve them
 * together. Measured on a USB drive: 1.1 to 2.7 times faster for 400 to 700 files.
 */
const PACKAGE_READ_CONCURRENCY = 16;

/** The path and exact bytes of every packaged file, in sorted order. */
export const createInstalledPackageFingerprint = async ({
  packageRoot,
}: {
  packageRoot: string;
}): Promise<InstalledPackageFingerprint> => {
  const files = [
    "package.json",
    ...(
      await Promise.all(
        ["dist/src", "dist/scripts/runtime"].map((directory) =>
          packageFiles(packageRoot, join(packageRoot, directory)),
        ),
      )
    ).flat(),
  ].sort();
  const contents: Buffer[] = [];
  let next = 0,
    failed = false;
  await Promise.all(
    Array.from(
      { length: Math.min(PACKAGE_READ_CONCURRENCY, files.length) },
      async () => {
        while (!failed && next < files.length) {
          const index = next++;
          try {
            contents[index] = await readFile(join(packageRoot, files[index]!));
          } catch (error) {
            failed = true;
            throw error;
          }
        }
      },
    ),
  );
  const hash = createHash("sha256");
  files.forEach((file, index) => {
    hash.update(file);
    hash.update("\0");
    hash.update(contents[index]!);
    hash.update("\0");
  });
  return Object.freeze({ files: files.length, sha256: hash.digest("hex") });
};

export const assertInstalledPackageFingerprint = async ({
  packageRoot,
  expected,
}: {
  packageRoot: string;
  expected: InstalledPackageFingerprint;
}): Promise<InstalledPackageFingerprint> => {
  const actual = await createInstalledPackageFingerprint({ packageRoot });
  if (actual.files !== expected?.files || actual.sha256 !== expected?.sha256) {
    throw new Error(
      "The installed Rehearsal package changed during this operation. Reinstall the intended version, then start a new command.",
    );
  }
  return actual;
};

const processIsAlive = (pid: unknown): pid is number => {
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid < 1)
    return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return hasErrorCode(error, "EPERM");
  }
};

const assertPrivateLockRoot = async (): Promise<void> => {
  const LOCK_ROOT = lockRoot();
  await mkdir(LOCK_ROOT, { recursive: true, mode: 0o700 });
  const details = await lstat(LOCK_ROOT);
  if (
    !details.isDirectory() ||
    details.isSymbolicLink() ||
    (details.mode & 0o077) !== 0 ||
    (typeof process.getuid === "function" && details.uid !== process.getuid())
  ) {
    throw new Error("The Rehearsal operation-lock directory is not private.");
  }
};

export const acquireProjectOperation = async ({
  projectRoot,
  command,
}: {
  projectRoot: string;
  command: string;
}): Promise<ProjectOperation> => {
  if (!OPERATION_KINDS.has(command)) {
    throw new Error("The Rehearsal operation kind is unsupported.");
  }
  await assertPrivateLockRoot();
  const canonicalRoot = await realpath(projectRoot);
  const projectHash = digest(canonicalRoot);
  const lockDirectory = join(lockRoot(), projectHash);
  const ownerPath = join(lockDirectory, "owner.json");
  const token = randomBytes(16).toString("hex");
  const owner = {
    formatVersion: 2,
    pid: process.pid,
    command,
    projectHash,
    token,
    startedAt: new Date().toISOString(),
    rehearsalVersion: REHEARSAL_VERSION,
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await mkdir(lockDirectory, { mode: 0o700 });
      await writeFile(ownerPath, `${JSON.stringify(owner)}\n`, {
        mode: 0o600,
        flag: "wx",
      });
      const assertOwnership = (current: LockOwner): void => {
        if (current.token !== token || current.pid !== process.pid) {
          throw new Error(
            "The Rehearsal operation lock changed ownership unexpectedly.",
          );
        }
      };
      return Object.freeze({
        command,
        id: digest(token),
        startedAt: owner.startedAt,
        async writeProgress(
          progress: OperationProgressSnapshot,
          migrationFailure?: MigrationFailureDiagnostic,
        ) {
          const current = await readPrivateLockOwner(ownerPath);
          assertOwnership(current);
          if (progress.startedAt !== owner.startedAt)
            throw new Error(
              "Operation progress does not match its verified start time.",
            );
          await writeOwnedOperationProgress({
            lockDirectory,
            token,
            operationId: digest(token),
            progress,
            ...(migrationFailure === undefined ? {} : { migrationFailure }),
          });
        },
        async release() {
          const current = await readPrivateLockOwner(ownerPath);
          assertOwnership(current);
          const stored = await readOwnedOperationProgressRecord({
            lockDirectory,
            token,
            operationId: digest(token),
            startedAt: owner.startedAt,
          });
          if (stored) {
            try {
              await archiveOperationProgress({
                projectHash,
                operationKinds: OPERATION_KINDS,
                kind: command,
                rehearsalVersion: REHEARSAL_VERSION,
                progress: stored.progress,
                ...(stored.migrationFailure === undefined
                  ? {}
                  : { migrationFailure: stored.migrationFailure }),
              });
            } catch {
              /* Missing private history never fabricates success or prevents owned lock release. */
            }
          }
          assertOwnership(await readPrivateLockOwner(ownerPath));
          await rm(lockDirectory, { recursive: true });
        },
        releaseSync() {
          const current = parseLockOwner(readFileSync(ownerPath, "utf8"));
          assertOwnership(current);
          rmSync(lockDirectory, { recursive: true });
        },
      });
    } catch (error) {
      if (!hasErrorCode(error, "EEXIST") || attempt > 0) throw error;
      const details = await lstat(lockDirectory);
      if (!details.isDirectory() || details.isSymbolicLink()) {
        throw new Error("The Rehearsal operation lock is unsafe.");
      }
      let current: LockOwner;
      try {
        current = await readPrivateLockOwner(ownerPath);
      } catch {
        throw new Error(
          "Another Rehearsal operation owns this project, or its lock is incomplete.",
        );
      }
      if (processIsAlive(current.pid)) throw operationInProgressError(current);
      const staleDirectory = `${lockDirectory}.stale-${token}`;
      try {
        await rename(lockDirectory, staleDirectory);
      } catch (renameError) {
        if (hasErrorCode(renameError, "ENOENT")) continue;
        throw renameError;
      }
      await rm(staleDirectory, { recursive: true });
    }
  }
  throw new Error("Rehearsal could not acquire its project operation lock.");
};

const operationState = (
  state: ProjectOperationState["state"],
  owner: LockOwner | null = null,
  progress: OperationProgressSnapshot | null = null,
  recent: readonly RecentOperationProgress[] | null = null,
  recentFailures: readonly RecentOperationFailure[] | null = null,
): ProjectOperationState =>
  Object.freeze({
    schemaVersion: 1,
    state,
    operation: owner
      ? Object.freeze({
          kind: owner.command,
          startedAt: owner.startedAt,
          rehearsalVersion: owner.rehearsalVersion ?? null,
          progress,
        })
      : null,
    recent,
    recentFailures,
  });

export const inspectProjectOperationState = async ({
  projectRoot,
}: {
  projectRoot: string;
}): Promise<ProjectOperationState> => {
  await assertPrivateLockRoot();
  const canonicalRoot = await realpath(projectRoot);
  const projectHash = digest(canonicalRoot);
  const lockDirectory = join(lockRoot(), projectHash);
  const ownerPath = join(lockDirectory, "owner.json");
  const { recent, recentFailures } = await readRecentOperationHistory({
    projectHash,
    operationKinds: OPERATION_KINDS,
  });
  let details;
  try {
    details = await lstat(lockDirectory);
  } catch (error) {
    if (hasErrorCode(error, "ENOENT"))
      return operationState("idle", null, null, recent, recentFailures);
    throw error;
  }
  if (
    !details.isDirectory() ||
    details.isSymbolicLink() ||
    (details.mode & 0o077) !== 0 ||
    (typeof process.getuid === "function" && details.uid !== process.getuid())
  ) {
    return operationState("invalid", null, null, recent, recentFailures);
  }
  let owner: LockOwner;
  try {
    owner = await readPrivateLockOwner(ownerPath);
  } catch (error) {
    if (hasErrorCode(error, "ENOENT"))
      return operationState("idle", null, null, recent, recentFailures);
    return operationState("invalid", null, null, recent, recentFailures);
  }
  if (owner.projectHash !== projectHash)
    return operationState("invalid", null, null, recent, recentFailures);
  const live = processIsAlive(owner.pid);
  const progress = await readOwnedOperationProgress({
    lockDirectory,
    token: owner.token,
    operationId: digest(owner.token),
    startedAt: owner.startedAt,
  });
  return operationState(
    live ? "busy" : "stale",
    owner,
    live && progress ? refreshLiveOperationProgress(progress) : progress,
    recent,
    recentFailures,
  );
};

export const inspectProjectOperationLocks = async (): Promise<string[]> =>
  readdir(lockRoot()).catch((error) => {
    if (hasErrorCode(error, "ENOENT")) return [];
    throw error;
  });

/**
 * The command, process and start time of each project operation holding a lock, for
 * naming what blocks a shared action. Unreadable or unsafe lock owners are skipped.
 */
export const describeProjectOperationLocks = async (): Promise<
  readonly Readonly<{
    command: string;
    pid: number;
    startedAt: string;
    /** False once the owner has exited; that project's next command clears the lock. */
    alive: boolean;
  }>[]
> => {
  const owners = [];
  for (const entry of await inspectProjectOperationLocks()) {
    try {
      const { command, pid, startedAt } = await readPrivateLockOwner(
        join(lockRoot(), entry, "owner.json"),
      );
      owners.push({ command, pid, startedAt, alive: processIsAlive(pid) });
    } catch {
      /* An owner that cannot be read safely is still counted by the lock itself. */
    }
  }
  return owners;
};
