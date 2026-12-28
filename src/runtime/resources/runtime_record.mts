/**
 * Purpose: Keep a durable per-machine record of the database runtimes Rehearsal
 * starts, so cleanup can still find a runtime after the configuration that
 * created it names a different runtime ID or is removed.
 *
 * A record says only that Rehearsal started this runtime ID for this project
 * root and configuration. Cleanup still proves Docker ownership from labels
 * before it selects anything.
 */
import { randomBytes } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { rehearsalUserStateDirectory } from "../../shared/user_state_directory.mjs";

export type RecordedRuntimeTarget =
  "supabase" | "postgresql" | "mysql" | "mariadb";

export interface RecordedRuntime {
  readonly schemaVersion: 1;
  readonly target: RecordedRuntimeTarget;
  readonly runtimeId: string;
  /** Real path of the project root that started the runtime. */
  readonly projectRoot: string;
  /** Real path of the configuration that named the runtime. */
  readonly configPath: string;
  readonly recordedAt: string;
}

const runtimeIdPattern = /^[a-z0-9][a-z0-9-]{1,62}$/u;
const recordNamePattern =
  /^(supabase|postgresql|mysql|mariadb)--([a-z0-9][a-z0-9-]{1,62})\.json$/u;
const recordKeys =
  "configPath,projectRoot,recordedAt,runtimeId,schemaVersion,target";
const MAXIMUM_RECORDS = 1000;
const MAXIMUM_RECORD_BYTES = 8192;

const hasErrorCode = (error: unknown, code: string): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === code;

const safePath = (value: unknown): value is string =>
  typeof value === "string" &&
  isAbsolute(value) &&
  value.length <= 4096 &&
  !value.includes("\0");

export const runtimeRecordDirectory = (stateDirectory?: string): string =>
  join(rehearsalUserStateDirectory(stateDirectory), "runtimes-v1");

const recordFileName = (target: RecordedRuntimeTarget, runtimeId: string) =>
  `${target}--${runtimeId}.json`;

const parseRecord = (text: string, name: string): RecordedRuntime | null => {
  const match = recordNamePattern.exec(name);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!match || !value || typeof value !== "object" || Array.isArray(value))
    return null;
  const record = value as Record<string, unknown>;
  return Object.keys(record).sort().join(",") === recordKeys &&
    record.schemaVersion === 1 &&
    record.target === match[1] &&
    record.runtimeId === match[2] &&
    safePath(record.projectRoot) &&
    safePath(record.configPath) &&
    typeof record.recordedAt === "string" &&
    Number.isFinite(Date.parse(record.recordedAt))
    ? (record as unknown as RecordedRuntime)
    : null;
};

/** A missing, oversized, linked or malformed record reads as absent. */
const readRecordFile = async (
  path: string,
): Promise<RecordedRuntime | null> => {
  try {
    const details = await lstat(path);
    if (!details.isFile() || details.size > MAXIMUM_RECORD_BYTES) return null;
    return parseRecord(await readFile(path, "utf8"), basename(path));
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return null;
    throw error;
  }
};

const assertPlainDirectory = async (directory: string): Promise<void> => {
  const details = await lstat(directory);
  if (!details.isDirectory() || details.isSymbolicLink())
    throw new Error(
      `Rehearsal's runtime record ${directory} is not a plain directory.`,
    );
};

/**
 * Record a runtime before its resources are created. Repeating it for the same
 * project and configuration keeps the original record.
 */
export const recordRuntime = async ({
  target,
  runtimeId,
  projectRoot,
  configPath,
  stateDirectory,
  now = new Date(),
}: {
  target: RecordedRuntimeTarget;
  runtimeId: string;
  projectRoot: string;
  configPath: string;
  stateDirectory?: string;
  now?: Date;
}): Promise<RecordedRuntime> => {
  if (!runtimeIdPattern.test(runtimeId) || !safePath(configPath))
    throw new Error(
      "Rehearsal can record a runtime only with its exact runtime ID and configuration path.",
    );
  const directory = runtimeRecordDirectory(stateDirectory);
  try {
    const owner = {
      projectRoot: await realpath(projectRoot),
      configPath: await realpath(configPath),
    };
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await assertPlainDirectory(directory);
    const path = join(directory, recordFileName(target, runtimeId));
    const existing = await readRecordFile(path);
    if (
      existing?.projectRoot === owner.projectRoot &&
      existing.configPath === owner.configPath
    )
      return existing;
    const record: RecordedRuntime = {
      schemaVersion: 1,
      target,
      runtimeId,
      ...owner,
      recordedAt: now.toISOString(),
    };
    const temporary = join(
      directory,
      `.${recordFileName(target, runtimeId)}.${randomBytes(6).toString("hex")}.tmp`,
    );
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(record)}\n`);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path).catch(async (error: unknown) => {
      await rm(temporary, { force: true });
      throw error;
    });
    return record;
  } catch (error) {
    throw new Error(
      `Rehearsal could not record this runtime in ${directory}, so it did not create it. Make that directory writable, or set REHEARSAL_USER_STATE_DIRECTORY to a writable absolute directory, then retry.`,
      { cause: error },
    );
  }
};

/** Record the runtime a loaded configuration names, before its resources exist. */
export const recordConfiguredRuntime = (
  target: RecordedRuntimeTarget,
  loaded: {
    readonly projectRoot: string;
    readonly configPath: string;
    readonly config: { readonly runtime: { readonly projectId: string } };
  },
): Promise<RecordedRuntime> =>
  recordRuntime({
    target,
    runtimeId: loaded.config.runtime.projectId,
    projectRoot: loaded.projectRoot,
    configPath: loaded.configPath,
  });

/** Read every well-formed record; malformed files are counted, never trusted. */
export const readRecordedRuntimes = async ({
  stateDirectory,
}: { stateDirectory?: string } = {}): Promise<{
  records: RecordedRuntime[];
  unreadable: number;
}> => {
  const directory = runtimeRecordDirectory(stateDirectory);
  let names: string[];
  try {
    await assertPlainDirectory(directory);
    names = await readdir(directory);
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return { records: [], unreadable: 0 };
    throw error;
  }
  const candidates = names.filter((name) => recordNamePattern.test(name));
  if (candidates.length > MAXIMUM_RECORDS)
    throw new Error(
      `Rehearsal's runtime record ${directory} holds more than ${MAXIMUM_RECORDS} entries; review it before cleanup.`,
    );
  const records: RecordedRuntime[] = [];
  let unreadable = 0;
  for (const name of candidates.sort()) {
    const record = await readRecordFile(join(directory, name));
    if (record) records.push(record);
    else unreadable += 1;
  }
  return { records, unreadable };
};

export const forgetRecordedRuntime = async ({
  target,
  runtimeId,
  stateDirectory,
}: {
  target: RecordedRuntimeTarget;
  runtimeId: string;
  stateDirectory?: string;
}): Promise<void> => {
  if (!runtimeIdPattern.test(runtimeId)) return;
  await rm(
    join(
      runtimeRecordDirectory(stateDirectory),
      recordFileName(target, runtimeId),
    ),
    { force: true },
  );
};
