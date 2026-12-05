import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectPrisma8MigrationMetadata } from "../../../../dist/src/project/discovery/project_discovery_migration_tool.mjs";
import { discoverProjectProfile } from "../../../../dist/src/project/project_discovery.mjs";

const roots = [];
const root = async () => {
  const path = await mkdtemp(join(tmpdir(), "rehearsal-prisma8-discovery-"));
  roots.push(path);
  return path;
};
const file = async (directory, name, contents = "not parsed") => {
  await mkdir(dirname(join(directory, name)), { recursive: true });
  await writeFile(join(directory, name), contents);
};
const profile = (projectRoot) =>
  discoverProjectProfile({
    projectRoot,
    containerEngineProbe: async () => "unavailable",
  });
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("Prisma 8 metadata discovery", () => {
  it.each(["8.0.0-rc.36", "^8.0.0", "~8.1.0", ">=8.0.0 <9"])(
    "recognizes declared %s without requiring installation",
    async (version) => {
      const evidence = await detectPrisma8MigrationMetadata(await root(), {
        prisma: version,
      });
      expect(evidence).toEqual([
        expect.objectContaining({
          kind: "manifest",
          source: "package.json#prisma",
        }),
      ]);
      expect(JSON.stringify(evidence)).not.toContain(version);
    },
  );
  it.each([
    "7.10.1",
    "latest",
    "npm:foreign@8.0.0",
    "file:8.0.0",
    "workspace:^8",
    "PRIVATE_CANARY",
    "8.PRIVATE_CANARY",
    "8.00.0",
    ">=8.0.0",
    "8".repeat(129),
  ])("does not guess the major from %s", async (version) => {
    expect(
      await detectPrisma8MigrationMetadata(await root(), { prisma: version }),
    ).toEqual([]);
  });
  it.each([
    "src/prisma/contract.json",
    "src/prisma/contract.prisma",
    "prisma/contract.json",
    "prisma/contract.prisma",
    "contract.prisma",
  ])(
    "recognizes %s as metadata without parsing or executing it",
    async (name) => {
      const path = await root();
      await file(
        path,
        name,
        "PRIVATE_CONTRACT_CANARY not valid JSON or TypeScript",
      );
      const evidence = await detectPrisma8MigrationMetadata(path, {});
      expect(evidence).toEqual([expect.objectContaining({ source: name })]);
      expect(JSON.stringify(evidence)).not.toContain("PRIVATE_CONTRACT_CANARY");
    },
  );
  it("requires both conventional graph directories and ignores unrelated JSON", async () => {
    const path = await root();
    await file(path, "contract.json");
    await file(path, "snapshot.json");
    await mkdir(join(path, "migrations/app"), { recursive: true });
    expect(await detectPrisma8MigrationMetadata(path, {})).toEqual([]);
    await mkdir(join(path, "migrations/snapshots"));
    expect(await detectPrisma8MigrationMetadata(path, {})).toEqual([
      expect.objectContaining({ source: "migrations/app" }),
    ]);
  });
  it("ignores symlinked contract leaves and conventional parents", async () => {
    const path = await root(),
      outside = await root();
    await file(outside, "prisma/contract.json");
    await symlink(join(outside, "prisma"), join(path, "prisma"));
    await symlink(
      join(outside, "prisma/contract.json"),
      join(path, "contract.prisma"),
    );
    await mkdir(join(path, "migrations"));
    await symlink(join(outside, "prisma"), join(path, "migrations/app"));
    await mkdir(join(path, "migrations/snapshots"));
    expect(await detectPrisma8MigrationMetadata(path, {})).toEqual([]);
  });
  it("keeps Prisma 8 and coexisting legacy history out of flat-SQL and Prisma 7 suggestions", async () => {
    const path = await root();
    await file(
      path,
      "package.json",
      JSON.stringify({ devDependencies: { prisma: "8.0.0-rc.36" } }),
    );
    await mkdir(join(path, "migrations"));
    await mkdir(join(path, "prisma/migrations"), { recursive: true });
    await file(
      path,
      "prisma.config.ts",
      'throw new Error("PRIVATE_CONFIG_CANARY")',
    );
    const result = await profile(path);
    expect(result.detected).toContainEqual(
      expect.objectContaining({ id: "database.prisma8" }),
    );
    expect(result.decisions).toContainEqual(
      expect.objectContaining({
        id: "database.prisma8.migrationTool",
        value: "Prisma 8 requires its pinned compiled PostgreSQL profile",
      }),
    );
    expect(result.configuration.fields).toContainEqual(
      expect.objectContaining({
        path: "postgresql.migrationTool",
        status: "decision_required",
        sourceItemIds: ["database.prisma8.migrationTool"],
      }),
    );
    expect(
      result.suggested.some(({ id }) => id === "database.migrationDirectory"),
    ).toBe(false);
    expect(
      result.decisions.some(({ question }) =>
        question.includes("Review the pinned Prisma Migrate 7.10.1"),
      ),
    ).toBe(false);
    expect(JSON.stringify(result)).not.toContain("PRIVATE_CONFIG_CANARY");
    expect(Object.values(result.safety)).toEqual([false, false, false, false]);
  });
  it("does not auto-suggest the lone root migrations directory for an unconfigured Prisma 8 project", async () => {
    const path = await root();
    await file(path, "src/prisma/contract.json");
    await mkdir(join(path, "migrations"));
    const result = await profile(path);
    expect(
      result.suggested.some(({ id }) => id === "database.migrationDirectory"),
    ).toBe(false);
    expect(result.decisions).toContainEqual(
      expect.objectContaining({
        id: "database.migrationDirectory",
        value: ["migrations"],
      }),
    );
  });
  it("keeps Prisma 8's limitation distinct when a Drizzle journal also exists", async () => {
    const path = await root();
    await file(
      path,
      "package.json",
      JSON.stringify({ devDependencies: { prisma: "8.0.0-rc.36" } }),
    );
    await file(path, "drizzle/meta/_journal.json");
    const result = await profile(path);
    expect(result.decisions).toContainEqual(
      expect.objectContaining({
        id: "database.prisma8.migrationTool",
        value: "Prisma 8 requires its pinned compiled PostgreSQL profile",
      }),
    );
    expect(result.decisions).toContainEqual(
      expect.objectContaining({
        id: "database.migrationTool",
        value: "Drizzle requires explicit selection",
      }),
    );
    expect(new Set(result.decisions.map(({ id }) => id)).size).toBe(
      result.decisions.length,
    );
  });
  it("preserves Prisma 7 native guidance and ordinary SQL directory suggestions", async () => {
    const legacy = await root(),
      sql = await root();
    await mkdir(join(legacy, "prisma/migrations"), { recursive: true });
    await file(
      legacy,
      "package.json",
      JSON.stringify({ devDependencies: { prisma: "7.10.1" } }),
    );
    const old = await profile(legacy);
    expect(old.detected).toContainEqual(
      expect.objectContaining({ id: "database.prisma" }),
    );
    expect(old.detected.some(({ id }) => id === "database.prisma8")).toBe(
      false,
    );
    expect(old.decisions).toContainEqual(
      expect.objectContaining({ value: "Prisma requires explicit selection" }),
    );
    await mkdir(join(sql, "migrations"));
    expect((await profile(sql)).suggested).toContainEqual(
      expect.objectContaining({
        id: "database.migrationDirectory",
        value: "migrations",
      }),
    );
  });
});
