import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  TRY_SAMPLE_DATABASE,
  TRY_SAMPLE_FILES,
  TRY_SAMPLE_LEDGER,
  TRY_SAMPLE_SOURCE,
  materializeTrySample,
  removeTrySample,
} from "../../../../dist/src/cli/try/try_sample.mjs";

const parents = [];
afterEach(async () => {
  for (const parent of parents.splice(0))
    await rm(parent, { recursive: true, force: true });
});
const temporaryParent = async () => {
  const parent = await realpath(await mkdtemp(join(tmpdir(), "try-sample-")));
  parents.push(parent);
  return parent;
};
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const privateMode = async (path) => (await stat(path)).mode & 0o077;

describe("rehearsal try sample", () => {
  it("copies the bundled text files into one new private folder and builds its synthetic database", async () => {
    const parent = await temporaryParent();
    const workingDirectory = await readdir(process.cwd());
    const sample = await materializeTrySample({ temporaryDirectory: parent });

    expect(await readdir(parent)).toEqual([basename(sample.root)]);
    expect(basename(sample.root)).toMatch(/^rehearsal-try-/u);
    expect((await stat(sample.root)).mode & 0o777).toBe(0o700);
    expect(sample.projectRoot).toBe(join(sample.root, "library"));
    expect(sample.configPath).toBe(
      join(sample.projectRoot, "rehearsal.config.mjs"),
    );
    expect(await readdir(sample.stateDirectory)).toEqual([]);
    expect(await privateMode(sample.stateDirectory)).toBe(0);

    for (const file of TRY_SAMPLE_FILES) {
      expect(await readFile(join(sample.projectRoot, file))).toEqual(
        await readFile(join(TRY_SAMPLE_SOURCE, file)),
      );
      expect(await privateMode(join(sample.projectRoot, file))).toBe(0);
    }
    const represented = await readFile(
      join(TRY_SAMPLE_SOURCE, "migrations/20260101000000_create_library.sql"),
    );
    expect(
      JSON.parse(
        await readFile(join(sample.projectRoot, TRY_SAMPLE_LEDGER), "utf8"),
      ),
    ).toEqual([
      {
        filename: "20260101000000_create_library.sql",
        sha256: sha256(represented),
      },
    ]);
    const pending = "20260102000000_add_loan_due_dates.sql";
    expect([...sample.pendingMigrations]).toEqual([
      [
        pending,
        sha256(await readFile(join(TRY_SAMPLE_SOURCE, "migrations", pending))),
      ],
    ]);

    const path = join(sample.projectRoot, TRY_SAMPLE_DATABASE);
    expect(await privateMode(path)).toBe(0);
    const database = new DatabaseSync(path, { readOnly: true });
    try {
      const count = (table) =>
        database.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
      expect([count("members"), count("books"), count("loans")]).toEqual([
        3, 4, 5,
      ]);
      // The pending migration has not been applied to the sample source.
      expect(
        database
          .prepare("SELECT name FROM pragma_table_info('loans')")
          .all()
          .map(({ name }) => name),
      ).not.toContain("due_on");
      expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      database.close();
    }
    expect(await readdir(join(sample.projectRoot, "data"))).toEqual([
      "library.sqlite",
    ]);
    expect(await readdir(process.cwd())).toEqual(workingDirectory);

    await removeTrySample(sample);
    expect(await readdir(parent)).toEqual([]);
  });

  it("removes its partial folder when the sample cannot be built", async () => {
    const parent = await temporaryParent();
    await expect(
      materializeTrySample({
        temporaryDirectory: parent,
        createDatabase: async () => {
          throw new Error("SAMPLE_DATABASE_FAILED");
        },
      }),
    ).rejects.toThrow("SAMPLE_DATABASE_FAILED");
    expect(await readdir(parent)).toEqual([]);
  });

  it("removes only folders that try created", async () => {
    const parent = await temporaryParent();
    await expect(removeTrySample({ root: parent })).rejects.toThrow(
      "not a try sample",
    );
    await expect(
      removeTrySample({ root: "rehearsal-try-relative" }),
    ).rejects.toThrow("not a try sample");
    expect((await stat(parent)).isDirectory()).toBe(true);
  });
});
