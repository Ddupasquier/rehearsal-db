/** Exact, bounded project-local SQL input. Contents never enter public findings. */
import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, open, readFile, readlink, realpath } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readMigrationFileInventory } from "../migration_history.mjs";
import { readDrizzleMigrationInventory } from "../native/drizzle/drizzle_history.mjs";
import { readPrismaMigrationInventory } from "../native/prisma/prisma_history.mjs";
import { RehearsalError } from "../../../shared/diagnostics.mjs";
import {
  holdPathAncestry,
  type HeldPathAncestry,
} from "../../../shared/held_path_ancestry.mjs";

export const MIGRATION_INSIGHTS_LIMITS = Object.freeze({
  maximumFiles: 10000,
  maximumDirectoryEntries: 10000,
  maximumCandidates: 1000,
  maximumFileBytes: 2 * 1024 * 1024,
  maximumTotalBytes: 16 * 1024 * 1024,
  maximumFindings: 5000,
});

/** The check an input refusal failed, reported as `error.context.rule`. */
export type MigrationInsightsInputRule =
  | "outside_project"
  | "path_alias"
  | "missing"
  | "not_a_folder"
  | "unsafe_filename"
  | "not_regular_file"
  | "file_limit"
  | "file_size_limit"
  | "total_size_limit"
  | "changed_during_read"
  | "not_utf8"
  | "unreadable"
  | "invalid_migration_set";

const RULES: Readonly<
  Record<
    MigrationInsightsInputRule,
    readonly [reason: string, suggestion: string]
  >
> = {
  outside_project: [
    "it is outside the project",
    "Keep each target's migration folder inside the project.",
  ],
  path_alias: [
    "it is or passes through a symbolic link, and Insights follows only Rehearsal's own .rehearsal/current link",
    "Point migrationDirectory at the real folder or at a Rehearsal .rehearsal/current link, and keep the migration files themselves in it.",
  ],
  missing: ["it does not exist", "Check the target's migrationDirectory."],
  not_a_folder: [
    "it is not a folder",
    "Check the target's migrationDirectory.",
  ],
  unsafe_filename: [
    "its name is longer than 255 bytes or contains a slash, backslash, %, :, #, ? or a control or text-direction character",
    "Rename the file using letters, digits, underscores and hyphens.",
  ],
  not_regular_file: [
    "it is not a regular file",
    "Keep only regular .sql files in the migration folder.",
  ],
  file_limit: [
    `the migration folders hold more than ${MIGRATION_INSIGHTS_LIMITS.maximumFiles.toLocaleString("en-US")} files`,
    "Review these migrations without Insights; it reads at most 10,000 files across all targets.",
  ],
  file_size_limit: [
    "it is larger than 2 MiB",
    "Split the change into smaller migration files, or review this one without Insights.",
  ],
  total_size_limit: [
    "it takes the SQL Insights reads past 16 MiB",
    "Review these migrations without Insights; it reads at most 16 MiB of SQL across all targets.",
  ],
  changed_during_read: [
    "it changed while Insights read it",
    "Wait until nothing is changing the migration files, then run the inspection again.",
  ],
  not_utf8: ["it is not valid UTF-8", "Save the file as UTF-8."],
  unreadable: [
    "it could not be read",
    "Check that you can read the file and its folder, then run the inspection again.",
  ],
  invalid_migration_set: [
    "its migrations are not a valid ordered set",
    "Give each migration a unique 14-digit version, in increasing order.",
  ],
};

const unsafeFilename =
  /[\\/%:#?\u0000-\u001f\u007f-\u009f\u2028\u2029\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
const invisible =
  /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
// Rehearsal writes `current` as exactly this relative link beside `generations`.
const generationLink = /^generations\/(\d{8}T\d{6}Z-[a-f0-9]{12})$/u;
const MAXIMUM_MANIFEST_BYTES = 16 * 1024 * 1024;

const inside = (root: string, path: string): boolean => {
  const value = relative(root, path);
  return value !== ".." && !value.startsWith(`..${sep}`) && !isAbsolute(value);
};
const errnoOf = (error: unknown): string | undefined =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  typeof error.code === "string"
    ? error.code
    : undefined;

class InputRefusal extends Error {
  constructor(
    readonly rule: MigrationInsightsInputRule,
    readonly path: string,
    readonly detail: { cause?: unknown; errno?: string; reason?: string } = {},
  ) {
    super(rule);
  }
}
const refuse = (
  rule: MigrationInsightsInputRule,
  path: string,
  detail?: InputRefusal["detail"],
) => new InputRefusal(rule, path, detail);
/** A filesystem failure, named by what it means for this read. */
const fromFilesystem = (
  error: unknown,
  path: string,
  absent: MigrationInsightsInputRule,
) => {
  const errno = errnoOf(error);
  return refuse(
    errno === "ENOENT"
      ? absent
      : errno === "ENOTDIR"
        ? "not_a_folder"
        : "unreadable",
    path,
    { cause: error, ...(errno ? { errno } : {}) },
  );
};
/** Errors from the shared inventory reader keep their meaning; SQL never enters them. */
const classify = (error: unknown, folder: string) => {
  if (error instanceof InputRefusal || error instanceof RehearsalError)
    return error;
  const message = error instanceof Error ? error.message : "";
  if (
    /^Migration inspection exceeds its bounded (?:directory|file) inventory\.$/u.test(
      message,
    )
  )
    return refuse("file_limit", folder, { cause: error });
  if (/^Migration files /u.test(message))
    return refuse("invalid_migration_set", folder, {
      cause: error,
      reason: message.replace(/\.$/u, ""),
    });
  if (errnoOf(error)) return fromFilesystem(error, folder, "missing");
  return refuse("unreadable", folder, { cause: error });
};

export const createMigrationInsightsInput = (projectRoot: string) => {
  const lexicalRoot = resolve(projectRoot);
  const contents = new Map<string, { sha256: string; text: string }>();
  /** A configured folder and the real folder read for it, when they differ. */
  const aliases = new Map<string, string>();
  let totalBytes = 0;
  let totalFiles = 0;

  const shown = (path: string): string =>
    (relative(lexicalRoot, path) || ".")
      .split(sep)
      .join("/")
      .replace(
        invisible,
        (character) => `\\u{${character.codePointAt(0)!.toString(16)}}`,
      );
  /** The specific check that failed; `--debug` shows it as the cause. */
  const check = (text: string) => ({ cause: new Error(text) });
  const publicError = (refusal: InputRefusal, target: string | undefined) => {
    const path = shown(refusal.path);
    const [reason, suggestion] = RULES[refusal.rule];
    return new RehearsalError({
      category: "configuration_invalid",
      code: "CONFIGURATION_INVALID",
      message: `Migration Insights cannot read ${path}${target ? ` for target ${target}` : ""}: ${refusal.detail.reason ?? reason}.`,
      context: {
        ...(target ? { target } : {}),
        rule: refusal.rule,
        path,
        ...(refusal.detail.errno ? { errno: refusal.detail.errno } : {}),
      },
      refused: "No SQL was executed and no database or engine was contacted.",
      suggestions: [suggestion],
      ...(refusal.detail.cause === undefined
        ? {}
        : { cause: refusal.detail.cause }),
    });
  };

  /**
   * Rehearsal's own `.rehearsal/current` link: exactly `generations/<id>` beside it,
   * naming a real generation folder whose manifest has that id. Anything else is an alias.
   */
  const rehearsalGeneration = async (
    link: string,
    shownLink: string,
    configured: string,
  ): Promise<string> => {
    const alias = (cause: unknown) =>
      refuse("path_alias", configured, { cause });
    const failed = (text: string) => alias(new Error(text));
    // Rehearsal names every artifact root .rehearsal and its link current.
    if (
      basename(link) !== "current" ||
      basename(dirname(link)) !== ".rehearsal"
    )
      throw failed(
        `${shown(shownLink)} is a symbolic link other than Rehearsal's .rehearsal/current link`,
      );
    let target: string;
    try {
      target = await readlink(link);
    } catch (error) {
      throw alias(error);
    }
    const match = generationLink.exec(target);
    if (!match)
      throw failed(
        `${shown(shownLink)} does not point to generations/<generation id>`,
      );
    const generationId = match[1]!;
    const generations = join(dirname(link), "generations");
    const generation = join(generations, generationId);
    const manifestPath = join(generation, "baseline-manifest.json");
    const shownGeneration = join(
      dirname(shownLink),
      "generations",
      generationId,
    );
    const shownManifest = shown(
      join(shownGeneration, "baseline-manifest.json"),
    );
    try {
      for (const [path, shownPath] of [
        [generations, dirname(shownGeneration)],
        [generation, shownGeneration],
      ] as const) {
        const details = await lstat(path);
        if (!details.isDirectory() || details.isSymbolicLink())
          throw failed(`${shown(shownPath)} is not a real folder`);
      }
      const manifest = await lstat(manifestPath);
      if (
        !manifest.isFile() ||
        manifest.isSymbolicLink() ||
        manifest.size > MAXIMUM_MANIFEST_BYTES
      )
        throw failed(
          `${shownManifest} is not a regular file of at most 16 MiB`,
        );
      let parsed: unknown;
      try {
        parsed = JSON.parse(await readFile(manifestPath, "utf8"));
      } catch {
        // The parser's message can quote the file; name the check instead.
        throw failed(`${shownManifest} is not a baseline manifest`);
      }
      if (
        !parsed ||
        typeof parsed !== "object" ||
        (parsed as { generationId?: unknown }).generationId !== generationId
      )
        throw failed(
          `${shownManifest} does not name generation ${generationId}`,
        );
    } catch (error) {
      throw error instanceof InputRefusal ? error : alias(error);
    }
    return generation;
  };

  /** The real folder to read: every component is a real folder but one Rehearsal link. */
  const resolveFolder = async (configured: string): Promise<string> => {
    if (!inside(lexicalRoot, configured))
      throw refuse("outside_project", configured);
    let actual: string;
    try {
      actual = await realpath(lexicalRoot);
    } catch (error) {
      throw fromFilesystem(error, configured, "missing");
    }
    let followed = false;
    // Messages name the path as configured; the walk follows the real one.
    let spelled = lexicalRoot;
    for (const segment of relative(lexicalRoot, configured)
      .split(sep)
      .filter(Boolean)) {
      const next = join(actual, segment);
      spelled = join(spelled, segment);
      let details: Awaited<ReturnType<typeof lstat>>;
      try {
        details = await lstat(next);
      } catch (error) {
        throw fromFilesystem(error, configured, "missing");
      }
      if (details.isSymbolicLink()) {
        if (followed)
          throw refuse(
            "path_alias",
            configured,
            check(`${shown(spelled)} is a second symbolic link in the path`),
          );
        actual = await rehearsalGeneration(next, spelled, configured);
        followed = true;
      } else if (details.isDirectory()) actual = next;
      else
        throw refuse(
          "not_a_folder",
          configured,
          check(`${shown(spelled)} is not a folder`),
        );
    }
    let canonical: string;
    try {
      canonical = await realpath(configured);
    } catch (error) {
      throw fromFilesystem(error, configured, "missing");
    }
    // A link swapped in after the walk, or any other alias, is refused.
    if (canonical !== actual)
      throw refuse(
        "path_alias",
        configured,
        check(
          `${shown(configured)} resolved to a different folder than the one checked`,
        ),
      );
    return canonical;
  };

  const accept = (key: string, bytes: Buffer, path: string) => {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (error) {
      throw refuse("not_utf8", path, { cause: error });
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const prior = contents.get(key);
    if (prior && prior.sha256 !== sha256)
      throw refuse(
        "changed_during_read",
        path,
        check("its bytes differ from an earlier read in this inspection"),
      );
    totalBytes += bytes.length;
    contents.set(key, { sha256, text });
  };

  const readerFor = (target?: string) => {
    const readInventory: typeof readMigrationFileInventory = async (
      directory,
      options,
    ) => {
      const configured = resolve(fileURLToPath(directory));
      let ancestry: HeldPathAncestry | undefined;
      try {
        const canonicalDirectory = await resolveFolder(configured);
        const changed = (error: unknown) =>
          refuse("changed_during_read", configured, { cause: error });
        const held = await holdPathAncestry(canonicalDirectory).catch(
          (error: unknown) => {
            throw changed(error);
          },
        );
        ancestry = held;
        await held.assertUnchanged().catch((error: unknown) => {
          throw changed(error);
        });
        const parentBefore = await lstat(canonicalDirectory).catch(
          (error: unknown) => {
            throw fromFilesystem(error, configured, "changed_during_read");
          },
        );
        if (!parentBefore.isDirectory() || parentBefore.isSymbolicLink())
          throw refuse(
            "changed_during_read",
            configured,
            check("the folder stopped being a real folder"),
          );
        const inventory = await readMigrationFileInventory(
          pathToFileURL(`${held.path}${sep}`),
          {
            ...(options?.naming ? { naming: options.naming } : {}),
            maximumFiles: MIGRATION_INSIGHTS_LIMITS.maximumFiles,
            maximumDirectoryEntries:
              MIGRATION_INSIGHTS_LIMITS.maximumDirectoryEntries,
            readBytes: async (url, filename) => {
              const file = join(configured, filename);
              if (++totalFiles > MIGRATION_INSIGHTS_LIMITS.maximumFiles)
                throw refuse("file_limit", file);
              if (
                Buffer.byteLength(filename) > 255 ||
                unsafeFilename.test(filename)
              )
                throw refuse("unsafe_filename", file);
              const suppliedPath = fileURLToPath(url);
              if (
                suppliedPath !== join(held.path, filename) ||
                basename(suppliedPath) !== filename
              )
                throw refuse(
                  "path_alias",
                  file,
                  check("the inventory named the file through another path"),
                );
              // Read through the canonical directory, never a caller's root alias.
              const path = join(canonicalDirectory, filename);
              const fileChanged = (cause: unknown) =>
                refuse("changed_during_read", file, { cause });
              await held.assertUnchanged().catch((error: unknown) => {
                throw fileChanged(error);
              });
              const leafBefore = await lstat(path).catch((error: unknown) => {
                throw fromFilesystem(error, file, "changed_during_read");
              });
              if (leafBefore.isSymbolicLink())
                throw refuse(
                  "path_alias",
                  file,
                  check("the file itself is a symbolic link"),
                );
              if (!leafBefore.isFile()) throw refuse("not_regular_file", file);
              const handle = await open(
                path,
                constants.O_RDONLY |
                  constants.O_NOFOLLOW |
                  constants.O_NONBLOCK,
              ).catch((error: unknown) => {
                // It was a regular file a moment ago: a link or removal is a change.
                throw errnoOf(error) === "ELOOP"
                  ? fileChanged(error)
                  : fromFilesystem(error, file, "changed_during_read");
              });
              try {
                const before = await handle.stat().catch((error: unknown) => {
                  throw fromFilesystem(error, file, "changed_during_read");
                });
                if (
                  !before.isFile() ||
                  before.dev !== leafBefore.dev ||
                  before.ino !== leafBefore.ino
                )
                  throw fileChanged(
                    new Error("it was replaced between its check and its read"),
                  );
                if (before.size > MIGRATION_INSIGHTS_LIMITS.maximumFileBytes)
                  throw refuse("file_size_limit", file);
                if (
                  totalBytes + before.size >
                  MIGRATION_INSIGHTS_LIMITS.maximumTotalBytes
                )
                  throw refuse("total_size_limit", file);
                const buffer = Buffer.alloc(before.size + 1);
                let offset = 0;
                try {
                  while (offset < buffer.length) {
                    const { bytesRead } = await handle.read(
                      buffer,
                      offset,
                      buffer.length - offset,
                      offset,
                    );
                    if (!bytesRead) break;
                    offset += bytesRead;
                  }
                } catch (error) {
                  throw fromFilesystem(error, file, "changed_during_read");
                }
                const after = await handle.stat().catch((error: unknown) => {
                  throw fileChanged(error);
                });
                const leafAfter = await lstat(path).catch((error: unknown) => {
                  throw fileChanged(error);
                });
                const parentAfter = await lstat(canonicalDirectory).catch(
                  (error: unknown) => {
                    throw fileChanged(error);
                  },
                );
                if (
                  offset !== before.size ||
                  before.dev !== after.dev ||
                  before.ino !== after.ino ||
                  before.size !== after.size ||
                  before.mtimeMs !== after.mtimeMs ||
                  before.ctimeMs !== after.ctimeMs ||
                  !leafAfter.isFile() ||
                  leafAfter.isSymbolicLink() ||
                  before.dev !== leafAfter.dev ||
                  before.ino !== leafAfter.ino ||
                  before.ctimeMs !== leafAfter.ctimeMs ||
                  parentAfter.isSymbolicLink() ||
                  parentBefore.dev !== parentAfter.dev ||
                  parentBefore.ino !== parentAfter.ino ||
                  (await realpath(dirname(path)).catch(() => null)) !==
                    canonicalDirectory
                )
                  throw fileChanged(
                    new Error(
                      "its size, identity, timestamps or folder changed while it was read",
                    ),
                  );
                await held.assertUnchanged().catch((error: unknown) => {
                  throw fileChanged(error);
                });
                const bytes = buffer.subarray(0, offset);
                accept(path, bytes, file);
                return bytes;
              } finally {
                await handle.close();
              }
            },
          },
        );
        await held.assertUnchanged().catch((error: unknown) => {
          throw changed(error);
        });
        if (canonicalDirectory !== configured)
          aliases.set(configured, canonicalDirectory);
        return inventory;
      } catch (error) {
        const classified = classify(error, configured);
        throw classified instanceof InputRefusal
          ? publicError(classified, target)
          : classified;
      } finally {
        try {
          await ancestry?.close();
        } catch (error) {
          // A failed release must not pass for a clean read.
          throw publicError(
            refuse("changed_during_read", configured, { cause: error }),
            target,
          );
        }
      }
    };
    const readNative = async <T,>(
      reader: (
        directory: URL,
        options: { onBytes: (filename: string, bytes: Buffer) => void },
      ) => Promise<T>,
      directory: URL,
      ignored: string,
    ): Promise<T> => {
      const configured = resolve(fileURLToPath(directory));
      try {
        const canonicalDirectory = await resolveFolder(configured);
        const result = await reader(
          pathToFileURL(`${canonicalDirectory}${sep}`),
          {
            onBytes: (filename, bytes) => {
              if (filename === ignored) return;
              const file = join(configured, filename);
              if (++totalFiles > MIGRATION_INSIGHTS_LIMITS.maximumFiles)
                throw refuse("file_limit", file);
              if (bytes.length > MIGRATION_INSIGHTS_LIMITS.maximumFileBytes)
                throw refuse("file_size_limit", file);
              if (
                totalBytes + bytes.length >
                MIGRATION_INSIGHTS_LIMITS.maximumTotalBytes
              )
                throw refuse("total_size_limit", file);
              accept(join(canonicalDirectory, filename), bytes, file);
            },
          },
        );
        if (canonicalDirectory !== configured)
          aliases.set(configured, canonicalDirectory);
        return result;
      } catch (error) {
        // The native readers keep their own messages for their own refusals.
        throw error instanceof InputRefusal
          ? publicError(error, target)
          : error;
      }
    };
    return Object.assign(readInventory, {
      readPrisma: (directory: URL) =>
        readNative(
          readPrismaMigrationInventory,
          directory,
          "migration_lock.toml",
        ),
      readDrizzle: (directory: URL) =>
        readNative(
          readDrizzleMigrationInventory,
          directory,
          "meta/_journal.json",
        ),
    });
  };

  return {
    /** The reader for one target; its refusals name that target. */
    readerFor,
    readInventory: readerFor(),
    sourceFor: (path: string, sha256: string): string | undefined => {
      let key = resolve(path);
      for (const [configured, canonical] of aliases)
        if (key.startsWith(`${configured}${sep}`)) {
          key = `${canonical}${key.slice(configured.length)}`;
          break;
        }
      const retained = contents.get(key);
      return retained?.sha256 === sha256 ? retained.text : undefined;
    },
  };
};
