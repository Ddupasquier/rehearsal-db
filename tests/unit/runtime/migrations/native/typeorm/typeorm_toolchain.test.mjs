import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  typeormFixture,
  removeTypeormFixture,
} from "../../../../../helpers/typeorm_fixture.mjs";
import { inspectTypeormToolchain } from "../../../../../../dist/src/runtime/migrations/native/typeorm/typeorm_toolchain.mjs";

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await removeTypeormFixture(root);
});
const fixture = async (options) => {
  const f = await typeormFixture(options);
  roots.push(f.root);
  return f;
};

it("binds each pinned TypeORM release and the pg it resolves without executing either", async () => {
  for (const version of ["1.1.4", "0.3.31"]) {
    const f = await fixture({ version }),
      copied = new Map();
    const a = await inspectTypeormToolchain({
      projectRoot: f.root,
      tool: f.tool,
      onBytes: (path, bytes) => {
        copied.set(path, Buffer.from(bytes));
      },
    });
    expect(a.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(a.typeormDirectory).toBe(f.typeorm);
    expect(a.driverDirectory).toBe(f.pg);
    expect(copied.has(join(f.pg, "index.js"))).toBe(true);
    expect(copied.has(join(f.typeorm, "index.js"))).toBe(true);
    await writeFile(join(f.pg, "index.js"), "changed");
    expect(
      (await inspectTypeormToolchain({ projectRoot: f.root, tool: f.tool }))
        .sha256,
    ).not.toBe(a.sha256);
  }
});

it("copies a dependency that shares a Node built-in's name, as TypeORM 0.3 declares buffer", async () => {
  const f = await fixture({ version: "0.3.31", builtinNamedDependency: true }),
    copied = new Set();
  await inspectTypeormToolchain({
    projectRoot: f.root,
    tool: f.tool,
    onBytes: (path) => {
      copied.add(path);
    },
  });
  expect(copied.has(join(f.root, "node_modules/buffer/index.js"))).toBe(true);
});

it("refuses another TypeORM version and a pg TypeORM would not load", async () => {
  const f = await fixture();
  await expect(
    inspectTypeormToolchain({
      projectRoot: f.root,
      tool: { ...f.tool, version: "0.3.31" },
    }),
  ).rejects.toThrow(
    "Isolated TypeORM requires exact regular project-local TypeORM 0.3.31 and its resolved pg 8.23.1 dependency closure; no code, install or fallback was attempted.",
  );
  const nested = join(f.typeorm, "node_modules/pg");
  await mkdir(nested, { recursive: true });
  await writeFile(
    join(nested, "package.json"),
    JSON.stringify({ name: "pg", version: "8.23.1", main: "index.js" }),
  );
  await writeFile(join(nested, "index.js"), "alternate");
  await expect(
    inspectTypeormToolchain({ projectRoot: f.root, tool: f.tool }),
  ).rejects.toThrow(/no code, install or fallback/);
});

it.each(["1.1.4", "0.3.31"])(
  "binds mysql2 the same way for TypeORM %s when the tool names it, at its own exact version",
  async (version) => {
    const f = await fixture({ version, driver: "mysql2" }),
      copied = new Map();
    const a = await inspectTypeormToolchain({
      projectRoot: f.root,
      tool: f.tool,
      onBytes: (path, bytes) => {
        copied.set(path, Buffer.from(bytes));
      },
    });
    expect(a.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(a.typeormDirectory).toBe(f.typeorm);
    expect(a.driverDirectory).toBe(f.pg);
    expect(f.pg.endsWith("node_modules/mysql2")).toBe(true);
    expect(copied.has(join(f.pg, "index.js"))).toBe(true);
    expect(copied.has(join(f.typeorm, "index.js"))).toBe(true);
    await writeFile(join(f.pg, "index.js"), "changed");
    expect(
      (await inspectTypeormToolchain({ projectRoot: f.root, tool: f.tool }))
        .sha256,
    ).not.toBe(a.sha256);
    await writeFile(
      join(f.pg, "package.json"),
      JSON.stringify({ name: "mysql2", version: "3.25.1", main: "index.js" }),
    );
    await expect(
      inspectTypeormToolchain({ projectRoot: f.root, tool: f.tool }),
    ).rejects.toThrow(
      `Isolated TypeORM requires exact regular project-local TypeORM ${version} and its resolved mysql2 3.25.0 dependency closure; no code, install or fallback was attempted.`,
    );
  },
);

it("refuses a mysql2 TypeORM would not load", async () => {
  const f = await fixture({ driver: "mysql2" });
  const nested = join(f.typeorm, "node_modules/mysql2");
  await mkdir(nested, { recursive: true });
  await writeFile(
    join(nested, "package.json"),
    JSON.stringify({ name: "mysql2", version: "3.25.0", main: "index.js" }),
  );
  await writeFile(join(nested, "index.js"), "alternate");
  await expect(
    inspectTypeormToolchain({ projectRoot: f.root, tool: f.tool }),
  ).rejects.toThrow(/its resolved mysql2 3\.25\.0 dependency closure/u);
});

it("never takes one driver for the other, or a driver it does not know", async () => {
  const pg = await fixture();
  await expect(
    inspectTypeormToolchain({
      projectRoot: pg.root,
      tool: { ...pg.tool, driver: "mysql2" },
    }),
  ).rejects.toThrow(/its resolved mysql2 3\.25\.0 dependency closure/u);
  const mysql2 = await fixture({ driver: "mysql2" });
  await expect(
    inspectTypeormToolchain({
      projectRoot: mysql2.root,
      tool: { ...mysql2.tool, driver: "pg" },
    }),
  ).rejects.toThrow(/its resolved pg 8\.23\.1 dependency closure/u);
  // No driver named is pg, as before the tool could name one.
  const { driver: _driver, ...unnamed } = mysql2.tool;
  await expect(
    inspectTypeormToolchain({ projectRoot: mysql2.root, tool: unnamed }),
  ).rejects.toThrow(/its resolved pg 8\.23\.1 dependency closure/u);
  for (const driver of ["mysql", "sqlite3", "constructor"])
    await expect(
      inspectTypeormToolchain({
        projectRoot: pg.root,
        tool: { ...pg.tool, driver },
      }),
    ).rejects.toThrow(
      "Isolated TypeORM requires exact regular project-local TypeORM 1.1.4 and its resolved pg 8.23.1 dependency closure; no code, install or fallback was attempted.",
    );
});
