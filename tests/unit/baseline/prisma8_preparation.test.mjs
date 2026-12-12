import { mkdtemp, writeFile, rm, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
const source = vi.hoisted(() => ({ value: null, calls: 0 }));
vi.mock(
  "../../../dist/src/runtime/migrations/native/prisma8_source.mjs",
  () => ({
    readConfiguredPrisma8Source: async (loaded) => {
      expect(loaded.config.postgresql.migrationTool.kind).toBe("prisma8");
      source.calls++;
      return source.value;
    },
  }),
);
import {
  inspectBaselineInputFiles,
  planBaselinePreparation,
} from "../../../dist/src/baseline/preparation.mjs";
const h = (c) => c.repeat(64);
const entries = ["a", "b"].map((c, index) => ({
  nativeIdentity: { kind: "prisma8", migrationHash: h(c), to: h(c) },
  name: `change_${c}`,
  filename: `app/change_${c}`,
  fileSha256: h(c),
  manifestSha256: h("1"),
  operationsSha256: h("2"),
  snapshotSha256: h("3"),
  fromSnapshotSha256: index ? h("4") : null,
  review: { from: index ? h("a") : null },
}));
const ledger = () => ({
  marker: {
    space: "app",
    core_hash: h("b"),
    profile_hash: h("c"),
    invariants: [],
    meta: null,
  },
  ledger: entries.map((e) => ({
    space: "app",
    migration_name: e.name,
    migration_hash: e.nativeIdentity.migrationHash,
    origin_core_hash: e.review.from ?? "empty",
    destination_core_hash: e.nativeIdentity.to,
  })),
});
const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
  source.calls = 0;
  source.value = null;
});
async function fixture(value = ledger()) {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-prisma8-prepare-"));
  roots.push(root);
  source.value = { entries, binding: { profileHash: h("c") } };
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ name: "prisma8-local-prepare" }),
  );
  await writeFile(
    join(root, "rehearsal.config.mjs"),
    "export default " +
      JSON.stringify({
        schemaVersion: 1,
        project: { name: "prisma8-local-prepare" },
        postgresql: {
          migrationDirectory: "migrations",
          migrationTool: {
            kind: "prisma8",
            ormVersion: "8.0.0-rc.25",
            packageDirectory: "node_modules/@prisma/orm-toolchain",
            postgresPackageDirectory: "node_modules/@prisma/orm-postgres",
            contractFile: "src/prisma/contract.json",
          },
        },
        baseline: {
          artifactDirectory: ".rehearsal",
          sanitizationPolicy: "policy.json",
        },
        application: { startCommand: "npm run dev", proofCommand: "npm test" },
        runtime: {
          target: "postgresql",
          applicationUrl: "http://localhost:5175",
          projectId: "prisma8-local-prepare",
          databasePort: 58322,
        },
      }) +
      ";\n",
  );
  await writeFile(
    join(root, "records.ndjson"),
    JSON.stringify({
      table: "widgets",
      row: { id: 1, name: "synthetic-only" },
    }) + "\n",
  );
  await writeFile(join(root, "ledger.json"), JSON.stringify(value));
  return {
    root,
    options: {
      projectRoot: root,
      recordsPath: "records.ndjson",
      ledgerPath: "ledger.json",
    },
  };
}
it("drafts a local policy with exact compiled graph cutoff and preserves both reviewed inputs", async () => {
  const { root, options } = await fixture(),
    before = await readFile(join(root, "ledger.json"), "utf8");
  const inspected = await inspectBaselineInputFiles(options);
  expect(inspected).toMatchObject({
    migrationCount: 2,
    migrationCutoff: entries[1].nativeIdentity,
    rowCount: 1,
    assetCount: 0,
  });
  expect(inspected.migrationHistory).toEqual(entries);
  expect(inspected.migrationHistory[0]).not.toHaveProperty("version");
  const plan = await planBaselinePreparation(options);
  expect(plan.migrationCutoff).toEqual(entries[1].nativeIdentity);
  expect(plan.content).not.toContain("synthetic-only");
  expect(JSON.parse(plan.content).migrationCutoff).toEqual(
    entries[1].nativeIdentity,
  );
  expect(await readFile(join(root, "ledger.json"), "utf8")).toBe(before);
  await expect(stat(join(root, "policy.json"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(source.calls).toBe(2);
});
it.each([
  "partial",
  "wrong-profile",
  "rewritten-edge",
  "old-prisma-ledger",
  "policy-metadata",
])(
  "refuses unsupported or divergent local Prisma 8 ledger: %s",
  async (change) => {
    let value = ledger();
    if (change === "partial") {
      value.ledger.pop();
      value.marker.core_hash = h("a");
    }
    if (change === "wrong-profile") value.marker.profile_hash = h("f");
    if (change === "rewritten-edge") value.ledger[1].migration_hash = h("f");
    if (change === "old-prisma-ledger")
      value = [
        {
          migration_name: "20260101000000_init",
          checksum: h("a"),
          finished_at: "2026-01-01T00:00:00Z",
          rolled_back_at: null,
        },
      ];
    if (change === "policy-metadata")
      value.marker.meta = { dataProtection: "none" };
    const { options } = await fixture(value);
    await expect(inspectBaselineInputFiles(options)).rejects.toThrow(
      change === "old-prisma-ledger" || change === "policy-metadata"
        ? "Prisma 8 reviewed ledger must be bounded, unchanged JSON inside its project; provider output is withheld."
        : change === "partial"
          ? "Prisma 8 baseline requires every migration in the graph applied, and the ledger leaves 1 migration pending. The compiled head contract and refs name the newest migration"
          : "Prisma 8 marker or migration ledger",
    );
    if (change === "old-prisma-ledger" || change === "policy-metadata")
      expect(source.calls).toBe(0);
  },
);
it("refuses Storage input before inspecting or executing the new migration source", async () => {
  const { options } = await fixture();
  await expect(
    inspectBaselineInputFiles({
      ...options,
      assetsPath: "missing-assets.json",
    }),
  ).rejects.toThrow("without hosted preparation or Storage assets");
  expect(source.calls).toBe(0);
});
