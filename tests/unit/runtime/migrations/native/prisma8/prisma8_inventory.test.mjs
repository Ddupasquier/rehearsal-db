import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, it, expect } from "vitest";
import {
  parsePrisma8CompiledBundle,
  readPrisma8CompiledFiles,
  readPrisma8MigrationInventory,
} from "../../../../../../dist/src/runtime/migrations/native/prisma8/prisma8_inventory.mjs";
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
const bytes = (x) => Buffer.from(JSON.stringify(x));
const a = "a".repeat(64),
  b = "b".repeat(64),
  profile = "c".repeat(64);
function fixture({
  from = null,
  to = a,
  invariants = [],
  ops = [
    {
      id: "synthetic",
      label: "private canary",
      operationClass: "additive",
      execute: [],
    },
  ],
} = {}) {
  const metadata = {
    from,
    to,
    providedInvariants: invariants,
    createdAt: "2026-05-09T04:27:33.360Z",
  };
  const manifest = {
    ...metadata,
    migrationHash: digest([digest(metadata), digest(ops)]),
  };
  const contract = {
    schemaVersion: "1",
    target: "postgres",
    targetFamily: "sql",
    profileHash: profile,
    extensions: {},
    storage: { storageHash: to },
  };
  return new Map([
    ["contract.json", bytes(contract)],
    ["app/first/migration.json", bytes(manifest)],
    ["app/first/ops.json", bytes(ops)],
    [`snapshots/${to}/contract.json`, bytes(contract)],
  ]);
}
async function materialize(files, root) {
  for (const [name, value] of files) {
    const path = join(root, name);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, value);
  }
}
describe("Prisma 8 compiled bundle", () => {
  it("keeps one semantic receipt and separate exact raw snapshot witnesses", () => {
    const f = fixture(),
      r = parsePrisma8CompiledBundle(f);
    expect(r.entries).toHaveLength(1);
    expect(r.entries[0].filename).toBe("app/first");
    expect(r.entries[0].fileSha256).toBe(
      r.entries[0].nativeIdentity.migrationHash,
    );
    expect(r.entries[0].snapshotSha256).toBe(
      sha(f.get(`snapshots/${a}/contract.json`)),
    );
    expect(r.entries[0].fromSnapshotSha256).toBeNull();
    expect(JSON.stringify(r.entries)).not.toContain("private canary");
  });
  it("is independent of map insertion order", () => {
    const f = fixture();
    expect(
      parsePrisma8CompiledBundle(new Map([...f].reverse())).binding,
    ).toEqual(parsePrisma8CompiledBundle(f).binding);
  });
  for (const [name, mutate] of [
    ["missing operation pair", (f) => f.delete("app/first/ops.json")],
    [
      "hash corruption",
      (f) =>
        f.set(
          "app/first/ops.json",
          bytes([
            { id: "changed", label: "private canary", operationClass: "data" },
          ]),
        ),
    ],
    ["missing snapshot", (f) => f.delete(`snapshots/${a}/contract.json`)],
    ["unsafe path", (f) => f.set("../canary", Buffer.from("secret"))],
    [
      "policies",
      (f) =>
        f.set(
          "app/refs/db.json",
          bytes({ hash: a, invariants: [], policies: {} }),
        ),
    ],
    [
      "unknown ref head",
      (f) => f.set("app/refs/head.json", bytes({ hash: b, invariants: [] })),
    ],
  ])
    it(`refuses ${name} without leaking input`, () => {
      const f = fixture();
      mutate(f);
      expect(() => parsePrisma8CompiledBundle(f)).toThrow(
        "Prisma 8 compiled migration history",
      );
      try {
        parsePrisma8CompiledBundle(f);
      } catch (e) {
        expect(String(e)).not.toContain("canary");
        expect(e.cause).toBeUndefined();
      }
    });
  it("refuses zero-op edges and native invariants", () => {
    expect(() => parsePrisma8CompiledBundle(fixture({ ops: [] }))).toThrow();
    expect(() =>
      parsePrisma8CompiledBundle(
        fixture({
          invariants: ["guard"],
          ops: [
            {
              id: "a",
              label: "b",
              operationClass: "additive",
              invariantId: "guard",
            },
          ],
        }),
      ),
    ).toThrow();
  });
  it("refuses disconnected graphs", () => {
    expect(() => parsePrisma8CompiledBundle(fixture({ from: b }))).toThrow();
  });
  it("reads compiled JSON while never copying author TypeScript", async () => {
    const root = await mkdtemp(join(tmpdir(), "rehearsal-prisma8-"));
    try {
      await materialize(fixture(), root);
      await writeFile(
        join(root, "app/first/migration.ts"),
        'throw new Error("author code must not execute")',
      );
      const files = await readPrisma8CompiledFiles(pathToFileURL(`${root}/`));
      expect([...files.keys()]).not.toContain("app/first/migration.ts");
      const result = await readPrisma8MigrationInventory(
        pathToFileURL(`${root}/`),
        {
          contractFile: pathToFileURL(join(root, "contract.json")),
          inspectContract: () => ({ storageHash: a, profileHash: profile }),
        },
      );
      expect(result.entries).toHaveLength(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("refuses symlink artifacts", async () => {
    const root = await mkdtemp(join(tmpdir(), "rehearsal-prisma8-"));
    try {
      await materialize(fixture(), root);
      await rm(join(root, "app/first/ops.json"));
      await symlink(
        join(root, "contract.json"),
        join(root, "app/first/ops.json"),
      );
      await expect(
        readPrisma8CompiledFiles(pathToFileURL(`${root}/`)),
      ).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("detects a source change during SDK inspection", async () => {
    const root = await mkdtemp(join(tmpdir(), "rehearsal-prisma8-"));
    try {
      await materialize(fixture(), root);
      await expect(
        readPrisma8MigrationInventory(pathToFileURL(`${root}/`), {
          contractFile: pathToFileURL(join(root, "contract.json")),
          inspectContract: async () => {
            await writeFile(join(root, "app/first/ops.json"), "[]");
            return { storageHash: a, profileHash: profile };
          },
        }),
      ).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
