import { createHash } from "node:crypto";
import {
  chmod,
  mkdtemp,
  readdir,
  rm,
  readFile,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { parsePrisma8CompiledBundle } from "../../../../dist/src/runtime/migrations/native/prisma8/prisma8_inventory.mjs";
import {
  prisma8FileReceipts,
  verifyPrisma8BaselineHistory,
} from "../../../../dist/src/baseline/producers/prisma8_baseline_contract.mjs";
import {
  createAndActivateBaseline,
  verifyActiveBaseline,
  inspectBaselineGenerations,
  resolveActiveBaselinePaths,
} from "../../../../dist/src/baseline/artifact.mjs";
const sha = (x) => createHash("sha256").update(x).digest("hex");
const canonical = (x) =>
  Array.isArray(x)
    ? x.map(canonical)
    : x && typeof x === "object"
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, canonical(x[k])]),
        )
      : x;
const digest = (x) => sha(JSON.stringify(canonical(x)));
// Deliberately structural contracts: this unit exercises portable receipts, not SDK snapshot validity.
const fixture = () => {
  const to = "a".repeat(64),
    profile = "b".repeat(64),
    contract = {
      schemaVersion: "1",
      target: "postgres",
      targetFamily: "sql",
      storage: { storageHash: to },
      profileHash: profile,
      extensions: {},
    };
  const ops = [
    {
      id: "create",
      label: "Create synthetic relation",
      operationClass: "additive",
      execute: [],
    },
  ];
  const manifest = {
    from: null,
    to,
    providedInvariants: [],
    createdAt: "2026-11-28T00:00:00.000Z",
  };
  manifest.migrationHash = digest([digest(manifest), digest(ops)]);
  const files = new Map(
    [
      ["contract.json", contract],
      ["app/initial/migration.json", manifest],
      ["app/initial/ops.json", ops],
      [`snapshots/${to}/contract.json`, contract],
    ].map(([k, v]) => [k, Buffer.from(JSON.stringify(v))]),
  );
  const inventory = parsePrisma8CompiledBundle(files),
    binding = { ...inventory.binding, toolchainSha256: "c".repeat(64) },
    sourceLedger = {
      marker: {
        space: "app",
        core_hash: to,
        profile_hash: profile,
        invariants: [],
        meta: {},
      },
      ledger: [
        {
          space: "app",
          migration_name: "initial",
          migration_hash: manifest.migrationHash,
          origin_core_hash: null,
          destination_core_hash: to,
        },
      ],
    };
  const history = {
      schemaVersion: 1,
      entries: inventory.entries,
      sourceLedger,
      files: prisma8FileReceipts(files),
    },
    cutoff = inventory.entries[0].nativeIdentity,
    migrations = { "app/initial": { sha256: manifest.migrationHash } },
    historySha256 = sha(JSON.stringify({ binding, history: sourceLedger }));
  return { files, binding, history, cutoff, migrations, historySha256 };
};
it("binds one semantic edge independently of compiled file count", () => {
  const x = fixture();
  expect(verifyPrisma8BaselineHistory(x).entries).toHaveLength(1);
  expect(x.files.size).toBe(4);
});
it.each([
  "raw-file",
  "ledger",
  "cutoff",
  "raw-receipt",
  "edge",
  "migration-count",
  "history-hash",
])("refuses altered %s before baseline creation", (kind) => {
  const x = fixture();
  if (kind === "raw-file")
    x.files.set("app/initial/ops.json", Buffer.from("[]"));
  if (kind === "ledger")
    x.history.sourceLedger.marker.core_hash = "d".repeat(64);
  if (kind === "cutoff") x.cutoff = { ...x.cutoff, to: "d".repeat(64) };
  if (kind === "raw-receipt") x.history.files["contract.json"].bytes++;
  if (kind === "edge")
    x.history.entries = [
      { ...x.history.entries[0], manifestSha256: "d".repeat(64) },
    ];
  if (kind === "migration-count")
    x.migrations.extra = { sha256: "d".repeat(64) };
  if (kind === "history-hash") x.historySha256 = "d".repeat(64);
  expect(() => verifyPrisma8BaselineHistory(x)).toThrow();
});
const roots = [];
const writable = async (p) => {
  await chmod(p, 0o700).catch(() => {});
  for (const e of await readdir(p, { withFileTypes: true }).catch(() => [])) {
    const path = join(p, e.name);
    if (e.isDirectory()) await writable(path);
    else if (!e.isSymbolicLink()) await chmod(path, 0o600);
  }
};
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await writable(root);
    await rm(root, { recursive: true, force: true });
  }
});
it("activates and re-verifies a distinct immutable format7 with a semantic migration count", async () => {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-prisma8-baseline-"));
  roots.push(root);
  const artifactRoot = join(root, ".rehearsal"),
    x = fixture();
  const metadata = {
    migrationCutoff: x.cutoff,
    migrationHistorySha256: x.historySha256,
    sanitizationPolicySha256: "e".repeat(64),
    nativeMigrations: x.binding,
    prisma8History: x.history,
  };
  const baseline = await createAndActivateBaseline({
    artifactRoot,
    records: [{ table: "widgets", row: { id: 1 } }],
    expectedTables: ["widgets"],
    metadata,
    prisma8Files: x.files,
  });
  expect(baseline.formatVersion).toBe(7);
  expect(Object.keys(baseline.migrations)).toEqual(["app/initial"]);
  expect(await verifyActiveBaseline({ artifactRoot })).toEqual(baseline);
  expect(
    (await inspectBaselineGenerations({ artifactRoot }))[0].migrationCount,
  ).toBe(1);
  const paths = await resolveActiveBaselinePaths({ artifactRoot }),
    path = join(paths.migrationsDirectory, "app/initial/ops.json");
  await chmod(path, 0o600);
  await writeFile(path, "[]");
  await expect(verifyActiveBaseline({ artifactRoot })).rejects.toThrow();
  expect(
    await readFile(join(paths.migrationsDirectory, "contract.json"), "utf8"),
  ).toContain("storageHash");
});
it("freezes validated compiled bytes and metadata before consuming caller records", async () => {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-prisma8-frozen-"));
  roots.push(root);
  const artifactRoot = join(root, ".rehearsal"),
    x = fixture();
  const metadata = {
    migrationCutoff: x.cutoff,
    migrationHistorySha256: x.historySha256,
    sanitizationPolicySha256: "e".repeat(64),
    nativeMigrations: x.binding,
    prisma8History: x.history,
  };
  async function* records() {
    x.files.clear();
    metadata.prisma8History.entries[0] = {
      ...metadata.prisma8History.entries[0],
      name: "changed",
    };
    yield { table: "widgets", row: { id: 1 } };
  }
  const baseline = await createAndActivateBaseline({
    artifactRoot,
    records: records(),
    expectedTables: ["widgets"],
    metadata,
    prisma8Files: x.files,
  });
  expect(baseline.prisma8History.entries[0].name).toBe("initial");
  expect((await verifyActiveBaseline({ artifactRoot })).formatVersion).toBe(7);
});
it("refuses mixing compiled history with a legacy SQL bundle", async () => {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-prisma8-mixed-"));
  roots.push(root);
  const x = fixture();
  await expect(
    createAndActivateBaseline({
      artifactRoot: join(root, ".rehearsal"),
      records: [],
      metadata: {
        migrationCutoff: x.cutoff,
        migrationHistorySha256: x.historySha256,
        sanitizationPolicySha256: "e".repeat(64),
        nativeMigrations: x.binding,
        prisma8History: x.history,
      },
      prisma8Files: x.files,
      migrationFiles: [
        { filename: "20261128000000_wrong.sql", content: "select 1;" },
      ],
    }),
  ).rejects.toThrow("compiled files only");
});
