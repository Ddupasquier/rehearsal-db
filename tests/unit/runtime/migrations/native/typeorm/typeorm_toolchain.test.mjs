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
