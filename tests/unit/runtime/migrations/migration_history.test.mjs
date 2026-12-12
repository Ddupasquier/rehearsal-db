import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertNoCrossDatabaseMigrationVersions,
  buildMigrationLedgerInventory,
  compareSourceToReplay,
  createMigrationReplayReceipt,
  readMigrationSourceBundle,
  readMigrationFileInventory,
} from "../../../../dist/src/runtime/migrations/migration_history.mjs";

const files = [
  {
    version: "20260912000000",
    name: "baseline",
    filename: "20260912000000_baseline.sql",
    fileSha256: "a".repeat(64),
  },
  {
    version: "20260912000100",
    name: "candidate",
    filename: "20260912000100_candidate.sql",
    fileSha256: "b".repeat(64),
  },
];
const rows = [
  {
    version: "20260912000000",
    name: "baseline",
    statements: ["create table example(id bigint);"],
  },
  {
    version: "20260912000100",
    name: "candidate",
    statements: ["alter table example add column label text;"],
  },
];

describe("Rehearsal migration history", () => {
  it("bounds optional directory iteration before reading SQL while preserving default inventory", async () => {
    const root = await mkdtemp(join(tmpdir(), "rehearsal-inventory-bound-"));
    try {
      await writeFile(join(root, "20260101000000_first.sql"), "SELECT 1;");
      await writeFile(join(root, "20260101000001_second.sql"), "SELECT 2;");
      await writeFile(join(root, "README.txt"), "synthetic metadata");
      const directory = pathToFileURL(`${root}/`);
      let reads = 0;
      await expect(
        readMigrationFileInventory(directory, {
          maximumDirectoryEntries: 2,
          readBytes: async () => {
            reads++;
            return Buffer.from("unused");
          },
        }),
      ).rejects.toThrow("bounded directory inventory");
      expect(reads).toBe(0);
      const original = await readMigrationFileInventory(directory);
      expect(
        await readMigrationFileInventory(directory, {
          maximumDirectoryEntries: 3,
          maximumFiles: 2,
        }),
      ).toEqual(original);
      expect(original.map((entry) => entry.version)).toEqual([
        "20260101000000",
        "20260101000001",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("names an unreadable migration file and its folder as a readable path", async () => {
    const parent = await mkdtemp(join(tmpdir(), "rehearsal-inventory-name-"));
    const root = join(parent, "space dir", "Café ünï");
    try {
      await mkdir(root, { recursive: true });
      await writeFile(join(root, "20260101000000_first.sql"), "SELECT 1;");
      await writeFile(join(root, "0002_second.sql"), "SELECT 2;");
      const failure = await readMigrationFileInventory(
        pathToFileURL(`${root}/`),
      ).catch((error) => error);
      expect(failure).toMatchObject({
        name: "RehearsalError",
        category: "migration_verification_failure",
        code: "MIGRATION_NAME_UNSUPPORTED",
        expected: "YYYYMMDDHHMMSS_name.sql",
        actual: "0002_second.sql",
        message: `The migration folder ${root}/ contains "0002_second.sql", which is not named YYYYMMDDHHMMSS_name.sql.`,
      });
      expect(failure.message).not.toContain("%20");
      expect(failure.suggestions).toEqual([
        "Name each SQL migration with its 14-digit version and a name, for example 20260101000000_create_widgets.sql.",
        "Move SQL files that are not migrations out of the migration folder.",
      ]);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });
  it("names the ledger row, the field and the expected format, never statement text", () => {
    const valid = {
      version: "20260101000000",
      name: "create_widgets",
      statements: ["create table secret_widgets(id bigint)"],
    };
    const format =
      'Each row is {"version": "YYYYMMDDHHMMSS", "name": "<migration name>", "statements": ["<applied SQL>", …]}.';
    const cases = [
      [
        [],
        `Ledger is empty or unavailable; it must be a non-empty JSON array in migration order. ${format}`,
      ],
      [[valid, "x"], `Ledger row 2 is not a JSON object. ${format}`],
      [
        [
          {
            filename: "20260101000000_create_widgets.sql",
            sha256: "a".repeat(64),
          },
        ],
        `Ledger row 1 has "filename" and "sha256" like a SQLite ledger, but this ledger lists the applied SQL. ${format}`,
      ],
      [
        [valid, { ...valid, version: "2026" }],
        `Ledger row 2 needs "version" as 14 digits (YYYYMMDDHHMMSS). ${format}`,
      ],
      [
        [{ ...valid, name: 7 }],
        `Ledger row 1 (migration 20260101000000) needs "name" as text. ${format}`,
      ],
      [
        [{ ...valid, statements: [] }],
        'Ledger row 1 (migration 20260101000000) has no applied statements; "statements" must list the SQL that was applied, in order.',
      ],
      [
        [{ ...valid, statements: [valid.statements[0], 5] }],
        "Ledger row 1 (migration 20260101000000) statement 2 is not text.",
      ],
    ];
    for (const [rows, message] of cases) {
      let error;
      try {
        buildMigrationLedgerInventory(rows, "Ledger");
      } catch (caught) {
        error = caught;
      }
      expect(error?.message).toBe(message);
      expect(error.message).not.toContain("secret_widgets");
    }
    expect(
      buildMigrationLedgerInventory([{ ...valid, version: 20260101000000 }]),
    ).toMatchObject([{ version: "20260101000000", statementCount: 1 }]);
  });

  it("accepts an exact source prefix and identifies the candidate suffix", () => {
    const ledger = buildMigrationLedgerInventory(rows);
    const receipt = createMigrationReplayReceipt({ files, ledger });
    const receiptWithLoadedContents = createMigrationReplayReceipt({
      files: files.map((file) => ({
        ...file,
        content: "not receipt metadata",
      })),
      ledger,
    });
    const result = compareSourceToReplay({
      sourceLedger: ledger.slice(0, 1),
      replayReceipt: receipt,
    });

    expect(result.cutoff).toBe("20260912000000");
    expect(result.candidates.map((entry) => entry.version)).toEqual([
      "20260912000100",
    ]);
    expect(result.candidateSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(receiptWithLoadedContents).toEqual(receipt);
  });

  it("rejects edited applied statements under an unchanged version", () => {
    const ledger = buildMigrationLedgerInventory(rows);
    const receipt = createMigrationReplayReceipt({ files, ledger });
    const edited = buildMigrationLedgerInventory([
      { ...rows[0], statements: ["create table example(id text);"] },
    ]);

    expect(() =>
      compareSourceToReplay({ sourceLedger: edited, replayReceipt: receipt }),
    ).toThrow("Applied statement content differs");
  });

  it("accepts historical ledger receipt drift only behind an exact schema snapshot", () => {
    const ledger = buildMigrationLedgerInventory(rows);
    const receipt = createMigrationReplayReceipt({ files, ledger });
    const edited = buildMigrationLedgerInventory([
      { ...rows[0], statements: ["create table example(id text);"] },
    ]);
    const result = compareSourceToReplay({
      sourceLedger: edited,
      replayReceipt: receipt,
      snapshotSchemaSha256: "c".repeat(64),
    });

    expect(result.historicalStatementDifferences).toBe(1);
    expect(result.snapshotSchemaSha256).toBe("c".repeat(64));
    expect(() =>
      compareSourceToReplay({
        sourceLedger: edited,
        replayReceipt: receipt,
        snapshotSchemaSha256: "unsafe",
      }),
    ).toThrow("schema snapshot receipt is invalid");
  });

  it("rejects missing, duplicate, reordered, and cross-database history", () => {
    const ledger = buildMigrationLedgerInventory(rows);
    expect(() =>
      createMigrationReplayReceipt({ files: files.slice(0, 1), ledger }),
    ).toThrow("length mismatch");
    expect(() => buildMigrationLedgerInventory([rows[0], rows[0]])).toThrow(
      "duplicate migration",
    );
    expect(() => buildMigrationLedgerInventory([...rows].reverse())).toThrow(
      "strictly increasing",
    );
    expect(() =>
      assertNoCrossDatabaseMigrationVersions({
        applicationFiles: files,
        apiFiles: [{ ...files[0], name: "api" }],
      }),
    ).toThrow("versions collide");
  });

  it("rejects a source-only migration and a replay filename mismatch", () => {
    const ledger = buildMigrationLedgerInventory(rows);
    const receipt = createMigrationReplayReceipt({ files, ledger });
    expect(() =>
      compareSourceToReplay({
        sourceLedger: [
          ...ledger,
          {
            ...ledger[1],
            version: "20260912000200",
            name: "source_only",
          },
        ],
        replayReceipt: receipt,
      }),
    ).toThrow("absent from the reviewed replay");
    expect(() =>
      createMigrationReplayReceipt({
        files,
        ledger: [ledger[0], { ...ledger[1], name: "renamed" }],
      }),
    ).toThrow("Migration replay mismatch");
  });

  it("collects only the exact source prefix into an immutable baseline bundle", async () => {
    const directory = await mkdtemp(join(tmpdir(), "rehearsal-migrations-"));
    try {
      await writeFile(join(directory, files[0].filename), "select 1;\n");
      await writeFile(join(directory, files[1].filename), "select 2;\n");
      const bundle = await readMigrationSourceBundle({
        directory: new URL(`file://${directory}/`),
        sourceLedger: buildMigrationLedgerInventory(rows).slice(0, 1),
      });
      expect(bundle).toHaveLength(1);
      expect(bundle[0]).toMatchObject({
        filename: files[0].filename,
        content: "select 1;\n",
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
