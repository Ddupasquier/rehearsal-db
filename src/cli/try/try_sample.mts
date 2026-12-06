/**
 * Copy the bundled SQLite sample into a new private temporary folder for
 * `rehearsal try`. Every record is synthetic; nothing reads the current directory.
 */
import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The sample ships beside `dist` in the package (`samples/` in package.json files). */
export const TRY_SAMPLE_SOURCE = fileURLToPath(
  new URL("../../../../samples/sqlite-library/", import.meta.url),
);
/** Text files copied unchanged. The ledger and database are generated from them. */
export const TRY_SAMPLE_FILES = Object.freeze([
  "README.md",
  "rehearsal.config.mjs",
  "proof.mjs",
  "seed.sql",
  "rehearsal/sqlite-policy.json",
  "migrations/20260101000000_create_library.sql",
  "migrations/20260102000000_add_loan_due_dates.sql",
]);
/** The migration the sample database already has, declared in its ledger. */
export const TRY_SAMPLE_REPRESENTED_MIGRATION =
  "migrations/20260101000000_create_library.sql";
export const TRY_SAMPLE_DATABASE = "data/library.sqlite";
export const TRY_SAMPLE_LEDGER = "rehearsal/sqlite-ledger.json";
export const TRY_SAMPLE_PROJECT = "library";
const TRY_DIRECTORY_PREFIX = "rehearsal-try-";

export interface TrySample {
  /** Private folder (0700) holding the project and this try's Rehearsal state. */
  readonly root: string;
  /** The sample project; its commands run here. */
  readonly projectRoot: string;
  /** REHEARSAL_USER_STATE_DIRECTORY for this try, so locks and activity stay in root. */
  readonly stateDirectory: string;
  readonly configPath: string;
  /** SHA-256 of each pending migration as copied, by filename. */
  readonly pendingMigrations: ReadonlyMap<string, string>;
}

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const createSampleDatabase = async (
  path: string,
  scripts: readonly string[],
): Promise<void> => {
  const { DatabaseSync } = await import("node:sqlite");
  const database = new DatabaseSync(path);
  try {
    for (const script of scripts) database.exec(script);
  } finally {
    database.close();
  }
};

export const materializeTrySample = async ({
  temporaryDirectory = tmpdir(),
  source = TRY_SAMPLE_SOURCE,
  createDatabase = createSampleDatabase,
}: {
  temporaryDirectory?: string;
  source?: string;
  createDatabase?: typeof createSampleDatabase;
} = {}): Promise<TrySample> => {
  // mkdtemp creates the folder owner-only (0700) with an unpredictable name.
  // Canonical paths: macOS temporary folders sit behind the /var symlink, while
  // Rehearsal resolves its project root and lock identity through realpath.
  let root = await mkdtemp(join(temporaryDirectory, TRY_DIRECTORY_PREFIX));
  try {
    root = await realpath(root);
    await chmod(root, 0o700);
    const projectRoot = join(root, TRY_SAMPLE_PROJECT);
    const stateDirectory = join(root, "state");
    await mkdir(projectRoot, { mode: 0o700 });
    await mkdir(stateDirectory, { mode: 0o700 });
    const write = async (file: string, bytes: Uint8Array | string) => {
      const target = join(projectRoot, file);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, bytes, { mode: 0o600, flag: "wx" });
    };
    const pendingMigrations = new Map<string, string>();
    let represented: Buffer | undefined;
    let seed: Buffer | undefined;
    for (const file of TRY_SAMPLE_FILES) {
      const bytes = await readFile(join(source, file));
      await write(file, bytes);
      if (file === TRY_SAMPLE_REPRESENTED_MIGRATION) represented = bytes;
      else if (file === "seed.sql") seed = bytes;
      else if (file.startsWith("migrations/"))
        pendingMigrations.set(basename(file), sha256(bytes));
    }
    if (!represented || !seed)
      throw new Error("The bundled Rehearsal sample is incomplete.");
    await write(
      TRY_SAMPLE_LEDGER,
      `${JSON.stringify(
        [
          {
            filename: basename(TRY_SAMPLE_REPRESENTED_MIGRATION),
            sha256: sha256(represented),
          },
        ],
        null,
        2,
      )}\n`,
    );
    const database = join(projectRoot, TRY_SAMPLE_DATABASE);
    await mkdir(dirname(database), { mode: 0o700 });
    await createDatabase(database, [
      represented.toString("utf8"),
      seed.toString("utf8"),
    ]);
    await chmod(database, 0o600);
    return Object.freeze({
      root,
      projectRoot,
      stateDirectory,
      configPath: join(projectRoot, "rehearsal.config.mjs"),
      pendingMigrations,
    });
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
};

/** Remove only a folder this module created. */
export const removeTrySample = async (sample: Pick<TrySample, "root">) => {
  if (
    !isAbsolute(sample.root) ||
    !basename(sample.root).startsWith(TRY_DIRECTORY_PREFIX)
  )
    throw new Error("Refusing to remove a folder that is not a try sample.");
  await rm(sample.root, { recursive: true, force: true });
};
