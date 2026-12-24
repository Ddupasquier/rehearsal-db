import {
  chmod,
  lstat,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createAndActivateBaseline,
  createBaselineGenerationId,
  inspectBaselineGenerations,
  listIncompleteBaselineBuilds,
  planBaselineReplacementPrune,
  pruneBaselineGenerations,
  removeBaselineArtifactRoot,
  verifyActiveBaseline,
} from "../../../dist/src/baseline/artifact.mjs";

const roots = [];
const makeTreeWritable = async (path) => {
  await chmod(path, 0o700).catch(() => undefined);
  for (const entry of await readdir(path, { withFileTypes: true }).catch(
    () => [],
  )) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) await makeTreeWritable(child);
    else if (!entry.isSymbolicLink()) await chmod(child, 0o600);
  }
};
const createArtifactRoot = async () => {
  const parent = await mkdtemp(join(tmpdir(), "rehearsal-baseline-test-"));
  roots.push(parent);
  return join(parent, ".rehearsal");
};
const metadata = {
  migrationCutoff: "20260911223000",
  migrationHistorySha256: "a".repeat(64),
  sanitizationPolicySha256: "b".repeat(64),
};

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map(async (root) => {
      await makeTreeWritable(root);
      await rm(root, { recursive: true, force: true });
    }),
  );
});

describe("Rehearsal baseline artifacts", () => {
  it("names a missing baseline plainly while keeping the ENOENT contract", async () => {
    const artifactRoot = await createArtifactRoot();
    const failure = await verifyActiveBaseline({ artifactRoot }).catch(
      (error) => error,
    );
    expect(failure).toBeInstanceOf(Error);
    expect(failure.message).toBe(
      "No Rehearsal baseline has been created yet. Create one with rehearsal baseline create --records=<records> --ledger=<ledger>, then run rehearsal doctor.",
    );
    expect(failure).toMatchObject({
      code: "ENOENT",
      syscall: "readlink",
      path: join(artifactRoot, "current"),
    });
    // Kept off Node's printed error so the plain message stands alone.
    expect(Object.keys(failure)).toEqual([]);
  });

  it("creates a path-safe generation identifier for arbitrary milliseconds", () => {
    expect(
      createBaselineGenerationId({ now: new Date("2026-09-12T12:00:00.321Z") }),
    ).toMatch(/^20260912T120000Z-[a-f0-9]{12}$/u);
  });

  it("atomically activates and verifies an immutable sanitized generation", async () => {
    const artifactRoot = await createArtifactRoot();
    const generationId = "20260912T120000Z-aaaaaaaaaaaa";
    const result = await createAndActivateBaseline({
      artifactRoot,
      generationId,
      metadata,
      expectedTables: ["profiles", "saved_drinks"],
      records: [
        { table: "profiles", row: { user_id: "synthetic-user" } },
        { table: "profiles", row: { user_id: "synthetic-user-2" } },
      ],
      migrationFiles: [
        {
          filename: "20260911223000_baseline.sql",
          content: "create table public.example(id bigint);\n",
        },
      ],
      schemaSql:
        'CREATE SCHEMA IF NOT EXISTS "public";\nCREATE TABLE public.example(id bigint);\n',
    });

    expect(result.rowCount).toBe(2);
    expect(result.tableCounts).toEqual({ profiles: 2, saved_drinks: 0 });
    expect(await readlink(join(artifactRoot, "current"))).toBe(
      `generations/${generationId}`,
    );
    expect(await verifyActiveBaseline({ artifactRoot })).toEqual(result);
    expect(Object.keys(result.migrations)).toEqual([
      "20260911223000_baseline.sql",
    ]);
    expect(result.files["production-schema.sql"]).toMatchObject({
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
      bytes: expect.any(Number),
    });
    expect(await listIncompleteBaselineBuilds({ artifactRoot })).toEqual([]);
  });

  it("keeps generation files read-only while ordinary tools can delete a generation", async () => {
    const artifactRoot = await createArtifactRoot();
    const generationId = "20260912T120000Z-aaaaaaaaaaaa";
    await createAndActivateBaseline({
      artifactRoot,
      generationId,
      metadata,
      expectedTables: ["profiles"],
      records: [{ table: "profiles", row: { id: "synthetic" } }],
      migrationFiles: [
        {
          filename: "20260911223000_baseline.sql",
          content: "create table public.example(id bigint);\n",
        },
      ],
    });
    const generation = join(artifactRoot, "generations", generationId);
    const mode = async (...parts) => (await lstat(join(...parts))).mode;
    expect((await mode(generation, "baseline-manifest.json")) & 0o222).toBe(0);
    expect(
      (await mode(generation, "migrations", "20260911223000_baseline.sql")) &
        0o222,
    ).toBe(0);
    expect((await mode(generation)) & 0o200).toBe(0o200);
    expect((await mode(generation, "migrations")) & 0o200).toBe(0o200);
    // A plain recursive delete works without changing permissions first.
    await rm(generation, { recursive: true });
    await expect(lstat(generation)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("lists privacy-safe retained generation summaries newest first", async () => {
    const artifactRoot = await createArtifactRoot();
    for (const generationId of [
      "20260912T120000Z-aaaaaaaaaaaa",
      "20260912T120100Z-bbbbbbbbbbbb",
    ]) {
      await createAndActivateBaseline({
        artifactRoot,
        generationId,
        metadata,
        expectedTables: ["profiles"],
        records: [{ table: "profiles", row: { id: "synthetic" } }],
      });
    }

    expect(await inspectBaselineGenerations({ artifactRoot })).toEqual([
      {
        generationId: "20260912T120100Z-bbbbbbbbbbbb",
        createdAt: "2026-09-12T12:01:00Z",
        active: true,
        formatVersion: 1,
        rowCount: 1,
        tableCount: 1,
        migrationCount: 0,
        migrationCutoff: metadata.migrationCutoff,
        storageAssetCount: 0,
      },
      {
        generationId: "20260912T120000Z-aaaaaaaaaaaa",
        createdAt: "2026-09-12T12:00:00Z",
        active: false,
        formatVersion: 1,
        rowCount: 1,
        tableCount: 1,
        migrationCount: 0,
        migrationCutoff: metadata.migrationCutoff,
        storageAssetCount: 0,
      },
    ]);
  });

  it("keeps the previous active generation when a later build fails", async () => {
    const artifactRoot = await createArtifactRoot();
    await createAndActivateBaseline({
      artifactRoot,
      generationId: "20260912T120000Z-bbbbbbbbbbbb",
      metadata,
      records: [{ table: "profiles", row: { user_id: "safe" } }],
    });
    async function* failingRecords() {
      yield { table: "profiles", row: { user_id: "also-safe" } };
      throw new Error("synthetic source failed");
    }

    await expect(
      createAndActivateBaseline({
        artifactRoot,
        generationId: "20260912T120100Z-cccccccccccc",
        metadata,
        records: failingRecords(),
      }),
    ).rejects.toThrow("synthetic source failed");
    expect(await readlink(join(artifactRoot, "current"))).toBe(
      "generations/20260912T120000Z-bbbbbbbbbbbb",
    );
    expect(await listIncompleteBaselineBuilds({ artifactRoot })).toEqual([]);
  });

  it("preserves the asset error and removes read-only staging after transfer failure", async () => {
    const artifactRoot = await createArtifactRoot();
    await createAndActivateBaseline({
      artifactRoot,
      generationId: "20260912T120000Z-131313131313",
      metadata,
      records: [],
    });
    const before = await readlink(join(artifactRoot, "current"));
    async function* failingAssets() {
      yield {
        bucket: "avatars",
        objectPath: "safe/first.webp",
        content: Buffer.from("safe fixture"),
      };
      throw new Error("Synthetic Storage response was HTTP 503.");
    }

    await expect(
      createAndActivateBaseline({
        artifactRoot,
        generationId: "20260912T120100Z-141414141414",
        metadata,
        records: [],
        migrationFiles: [
          {
            filename: "20260911223000_baseline.sql",
            content: "create table public.example(id bigint);\n",
          },
        ],
        assets: failingAssets(),
      }),
    ).rejects.toThrow("Storage response was HTTP 503");
    expect(await readlink(join(artifactRoot, "current"))).toBe(before);
    expect(await listIncompleteBaselineBuilds({ artifactRoot })).toEqual([]);
  });

  it("prunes only obsolete immutable generations and retains the active fallback", async () => {
    const artifactRoot = await createArtifactRoot();
    for (const generationId of [
      "20260912T120000Z-aaaaaaaaaaaa",
      "20260912T120100Z-bbbbbbbbbbbb",
      "20260912T120200Z-cccccccccccc",
    ]) {
      await createAndActivateBaseline({
        artifactRoot,
        generationId,
        metadata,
        records: [],
      });
    }

    const result = await pruneBaselineGenerations({ artifactRoot, retain: 2 });
    expect(result.retained).toEqual([
      "20260912T120200Z-cccccccccccc",
      "20260912T120100Z-bbbbbbbbbbbb",
    ]);
    expect(result.removed).toEqual(["20260912T120000Z-aaaaaaaaaaaa"]);
    expect((await readdir(join(artifactRoot, "generations"))).sort()).toEqual(
      [...result.retained].sort(),
    );
    expect(await verifyActiveBaseline({ artifactRoot })).toMatchObject({
      generationId: "20260912T120200Z-cccccccccccc",
    });
  });

  it("keeps its self-ignoring .gitignore through verification and pruning, then removes it with the root", async () => {
    const artifactRoot = await createArtifactRoot();
    for (const generationId of [
      "20260912T120000Z-aaaaaaaaaaaa",
      "20260912T120100Z-bbbbbbbbbbbb",
    ]) {
      await createAndActivateBaseline({
        artifactRoot,
        generationId,
        metadata,
        records: [],
      });
    }
    const ignorePath = join(artifactRoot, ".gitignore");
    const ignore = await readFile(ignorePath, "utf8");
    expect(ignore.split("\n")).toContain("*");
    expect(await listIncompleteBaselineBuilds({ artifactRoot })).toEqual([]);
    expect(await verifyActiveBaseline({ artifactRoot })).toMatchObject({
      generationId: "20260912T120100Z-bbbbbbbbbbbb",
    });
    expect(
      await pruneBaselineGenerations({ artifactRoot, retain: 1 }),
    ).toMatchObject({ removed: ["20260912T120000Z-aaaaaaaaaaaa"] });
    expect(await readFile(ignorePath, "utf8")).toBe(ignore);
    await removeBaselineArtifactRoot({ artifactRoot });
    await expect(lstat(artifactRoot)).rejects.toMatchObject({
      code: "ENOENT",
    });
  });

  it("previews exact old generations removed after a verified replacement", async () => {
    const artifactRoot = await createArtifactRoot();
    for (const generationId of [
      "20260912T120000Z-aaaaaaaaaaaa",
      "20260912T120100Z-bbbbbbbbbbbb",
      "20260912T120200Z-cccccccccccc",
    ]) {
      await createAndActivateBaseline({
        artifactRoot,
        generationId,
        metadata,
        records: [],
      });
    }
    expect(
      await planBaselineReplacementPrune({ artifactRoot, retain: 2 }),
    ).toEqual({
      retainedAfterReplacement: ["20260912T120200Z-cccccccccccc"],
      removedAfterReplacement: [
        "20260912T120000Z-aaaaaaaaaaaa",
        "20260912T120100Z-bbbbbbbbbbbb",
      ],
    });
    expect(
      await planBaselineReplacementPrune({ artifactRoot, retain: 1 }),
    ).toEqual({
      retainedAfterReplacement: [],
      removedAfterReplacement: [
        "20260912T120000Z-aaaaaaaaaaaa",
        "20260912T120100Z-bbbbbbbbbbbb",
        "20260912T120200Z-cccccccccccc",
      ],
    });
  });

  it("checksums real Storage bytes and rejects asset tampering or path escape", async () => {
    const artifactRoot = await createArtifactRoot();
    const generationId = "20260912T120000Z-121212121212";
    const image = Buffer.from("real-image-fixture");
    const result = await createAndActivateBaseline({
      artifactRoot,
      generationId,
      metadata,
      records: [],
      assets: [
        {
          bucket: "profile-avatars",
          objectPath: "persona/avatar.webp",
          contentType: "image/webp",
          content: image,
        },
      ],
    });
    const [relativePath, receipt] = Object.entries(result.storageAssets)[0];
    expect(receipt).toMatchObject({
      bucket: "profile-avatars",
      objectPath: "persona/avatar.webp",
      contentType: "image/webp",
      bytes: image.length,
    });
    expect(await verifyActiveBaseline({ artifactRoot })).toEqual(result);

    const assetPath = join(
      artifactRoot,
      "generations",
      generationId,
      relativePath,
    );
    await chmod(assetPath, 0o600);
    await writeFile(assetPath, "tampered");
    await expect(verifyActiveBaseline({ artifactRoot })).rejects.toThrow(
      "Storage checksum is invalid",
    );

    await expect(
      createAndActivateBaseline({
        artifactRoot: await createArtifactRoot(),
        metadata,
        records: [],
        assets: [
          {
            bucket: "profile-avatars",
            objectPath: "../escape.webp",
            content: image,
          },
        ],
      }),
    ).rejects.toThrow("Invalid Rehearsal Storage object path");
  });

  it("detects baseline tampering and refuses broad artifact roots", async () => {
    const artifactRoot = await createArtifactRoot();
    const generationId = "20260912T120000Z-dddddddddddd";
    await createAndActivateBaseline({
      artifactRoot,
      generationId,
      metadata,
      records: [{ table: "profiles", row: { user_id: "safe" } }],
    });
    const dataPath = join(
      artifactRoot,
      "generations",
      generationId,
      "sanitized-data.ndjson",
    );
    await chmod(dataPath, 0o600);
    await writeFile(dataPath, `${await readFile(dataPath, "utf8")}tampered\n`);

    await expect(verifyActiveBaseline({ artifactRoot })).rejects.toThrow(
      "checksum is invalid",
    );
    await expect(
      createAndActivateBaseline({
        artifactRoot: dirnameForTest(artifactRoot),
        metadata,
        records: [],
      }),
    ).rejects.toThrow("unsafe Rehearsal artifact root");
  });

  it("detects migration-bundle tampering and rejects unsafe filenames", async () => {
    const artifactRoot = await createArtifactRoot();
    const generationId = "20260912T120000Z-ffffffffffff";
    await createAndActivateBaseline({
      artifactRoot,
      generationId,
      metadata,
      records: [],
      migrationFiles: [
        {
          filename: "20260911223000_baseline.sql",
          content: "select 1;\n",
        },
      ],
    });
    const migrationPath = join(
      artifactRoot,
      "generations",
      generationId,
      "migrations",
      "20260911223000_baseline.sql",
    );
    await chmod(migrationPath, 0o600);
    await writeFile(migrationPath, "select 2;\n");
    await expect(verifyActiveBaseline({ artifactRoot })).rejects.toThrow(
      "migration checksum is invalid",
    );

    await expect(
      createAndActivateBaseline({
        artifactRoot: await createArtifactRoot(),
        metadata,
        records: [],
        migrationFiles: [{ filename: "../escape.sql", content: "select 1;" }],
      }),
    ).rejects.toThrow('cannot include the migration "../escape.sql"');
  });

  it("keeps hyphenated, capitalized and legacy SQL migration names in a baseline", async () => {
    const artifactRoot = await createArtifactRoot();
    const filenames = [
      "20260911220000__legacy_underscore.sql",
      "20260911221000_create-profiles.sql",
      "20260911223000_Add_Saved-Drinks.sql",
    ];
    const result = await createAndActivateBaseline({
      artifactRoot,
      generationId: "20260912T120000Z-abababababab",
      metadata,
      records: [],
      migrationFiles: filenames.map((filename) => ({
        filename,
        content: "select 1;\n",
      })),
    });
    expect(Object.keys(result.migrations)).toEqual(filenames);
    expect(await verifyActiveBaseline({ artifactRoot })).toEqual(result);
  });

  it("names an unsupported SQL migration name and keeps the active baseline", async () => {
    const artifactRoot = await createArtifactRoot();
    const active = await createAndActivateBaseline({
      artifactRoot,
      generationId: "20260912T120000Z-cdcdcdcdcdcd",
      metadata,
      records: [],
      migrationFiles: [
        { filename: "20260911223000_baseline.sql", content: "select 1;\n" },
      ],
    });
    for (const filename of [
      "20260911223000_add.users.sql",
      "20260911223000_add users.sql",
      "20260911223000_añadir.sql",
      "20260911223000_nested/escape.sql",
      "0001_widgets.sql",
    ]) {
      const failure = await createAndActivateBaseline({
        artifactRoot,
        generationId: "20260912T120100Z-efefefefefef",
        metadata,
        records: [],
        migrationFiles: [{ filename, content: "select 1;\n" }],
      }).catch((error) => error);
      expect(failure).toMatchObject({
        name: "RehearsalError",
        category: "migration_verification_failure",
        code: "MIGRATION_NAME_UNSUPPORTED",
        expected: "YYYYMMDDHHMMSS_name.sql",
        actual: filename,
        refused:
          "No baseline was created and the active baseline is unchanged.",
      });
      expect(failure.message).toContain(JSON.stringify(filename));
      expect(failure.suggestions).toHaveLength(1);
    }
    expect(await verifyActiveBaseline({ artifactRoot })).toEqual(active);
    expect(await listIncompleteBaselineBuilds({ artifactRoot })).toEqual([]);
  });

  it("keeps golang-migrate up file names only in a golang-migrate baseline", async () => {
    const artifactRoot = await createArtifactRoot();
    const migrationFiles = [
      {
        filename: "20260911223000_create_widgets.up.sql",
        content: "select 1;\n",
      },
    ];
    const golang = await createAndActivateBaseline({
      artifactRoot,
      generationId: "20260912T120000Z-a1a1a1a1a1a1",
      metadata: { ...metadata, migrationFormat: { kind: "golang-migrate" } },
      records: [],
      migrationFiles,
    });
    expect(Object.keys(golang.migrations)).toEqual([
      "20260911223000_create_widgets.up.sql",
    ]);
    expect(golang.migrationFormat).toEqual({ kind: "golang-migrate" });
    expect(await verifyActiveBaseline({ artifactRoot })).toEqual(golang);

    for (const [filename, format] of [
      ["20260911223000_create_widgets.up.sql", undefined],
      ["20260911223000_create_widgets.up.sql", { kind: "dbmate" }],
      ["20260911223000_create_widgets.sql", { kind: "golang-migrate" }],
      ["20260911223000_create.widgets.up.sql", { kind: "golang-migrate" }],
    ]) {
      const failure = await createAndActivateBaseline({
        artifactRoot,
        generationId: "20260912T120100Z-b2b2b2b2b2b2",
        metadata: {
          ...metadata,
          ...(format ? { migrationFormat: format } : {}),
        },
        records: [],
        migrationFiles: [{ filename, content: "select 1;\n" }],
      }).catch((error) => error);
      expect(failure).toMatchObject({
        code: "MIGRATION_NAME_UNSUPPORTED",
        expected:
          format?.kind === "golang-migrate"
            ? "YYYYMMDDHHMMSS_name.up.sql"
            : "YYYYMMDDHHMMSS_name.sql",
        actual: filename,
      });
    }
    expect(await verifyActiveBaseline({ artifactRoot })).toEqual(golang);
  });

  it("keeps Flyway versioned file names only in a Flyway baseline", async () => {
    const artifactRoot = await createArtifactRoot();
    const flyway = await createAndActivateBaseline({
      artifactRoot,
      generationId: "20260912T120000Z-a1a1a1a1a1a1",
      metadata: { ...metadata, migrationFormat: { kind: "flyway" } },
      records: [],
      migrationFiles: [
        {
          filename: "V20260911223000__create_widgets.sql",
          content: "select 1;\n",
        },
      ],
    });
    expect(Object.keys(flyway.migrations)).toEqual([
      "V20260911223000__create_widgets.sql",
    ]);
    expect(flyway.migrationFormat).toEqual({ kind: "flyway" });
    expect(await verifyActiveBaseline({ artifactRoot })).toEqual(flyway);

    for (const [filename, format] of [
      ["V20260911223000__create_widgets.sql", undefined],
      ["20260911223000_create_widgets.sql", { kind: "flyway" }],
      ["V20260911223000__create.widgets.sql", { kind: "flyway" }],
    ]) {
      const failure = await createAndActivateBaseline({
        artifactRoot,
        generationId: "20260912T120100Z-b2b2b2b2b2b2",
        metadata: {
          ...metadata,
          ...(format ? { migrationFormat: format } : {}),
        },
        records: [],
        migrationFiles: [{ filename, content: "select 1;\n" }],
      }).catch((error) => error);
      expect(failure).toMatchObject({
        code: "MIGRATION_NAME_UNSUPPORTED",
        expected: format
          ? "VYYYYMMDDHHMMSS__description.sql"
          : "YYYYMMDDHHMMSS_name.sql",
        actual: filename,
      });
    }
    expect(await verifyActiveBaseline({ artifactRoot })).toEqual(flyway);
  });

  it("removes only an explicitly named Rehearsal artifact root", async () => {
    const artifactRoot = await createArtifactRoot();
    await createAndActivateBaseline({
      artifactRoot,
      generationId: "20260912T120000Z-eeeeeeeeeeee",
      metadata,
      records: [],
    });
    await removeBaselineArtifactRoot({ artifactRoot });
    await expect(readFile(join(artifactRoot, "current"))).rejects.toMatchObject(
      {
        code: "ENOENT",
      },
    );
    await expect(
      removeBaselineArtifactRoot({
        artifactRoot: dirnameForTest(artifactRoot),
      }),
    ).rejects.toThrow("unsafe Rehearsal artifact root");
  });
});

const dirnameForTest = (artifactRoot) =>
  artifactRoot.slice(0, -"/.rehearsal".length);
