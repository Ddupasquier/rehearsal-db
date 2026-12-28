import { writeFile, mkdir, symlink, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  knexFixture,
  removeKnexFixture,
} from "../../../../../helpers/knex_fixture.mjs";
import { inspectKnexToolchain } from "../../../../../../dist/src/runtime/migrations/native/knex/knex_toolchain.mjs";
const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await removeKnexFixture(root);
});
const fixture = async (options) => {
  const f = await knexFixture(options);
  roots.push(f.root);
  return f;
};
it("binds native Knex's actually resolved pg and copied complete bytes without executing either", async () => {
  const f = await fixture(),
    copied = new Map();
  const a = await inspectKnexToolchain({
    projectRoot: f.root,
    tool: f.tool,
    onBytes: (path, bytes) => {
      copied.set(path, Buffer.from(bytes));
    },
  });
  expect(a.sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(copied.has(join(f.pg, "index.js"))).toBe(true);
  expect(
    await inspectKnexToolchain({ projectRoot: f.root, tool: f.tool }),
  ).toEqual(a);
  await writeFile(join(f.pg, "index.js"), "changed");
  expect(
    (await inspectKnexToolchain({ projectRoot: f.root, tool: f.tool })).sha256,
  ).not.toBe(a.sha256);
});
it("refuses dynamically selected alternate pg, even if explicitly configured driver is exact", async () => {
  const f = await fixture(),
    nested = join(f.knex, "node_modules/pg");
  await mkdir(nested, { recursive: true });
  await writeFile(
    join(nested, "package.json"),
    JSON.stringify({ name: "pg", version: "8.23.1", main: "index.js" }),
  );
  await writeFile(join(nested, "index.js"), "alternate");
  await expect(
    inspectKnexToolchain({ projectRoot: f.root, tool: f.tool }),
  ).rejects.toThrow(/no code/);
});
it("refuses unsafe versions, symlinked roots and malformed manifests without disclosing contents", async () => {
  const f = await fixture();
  await writeFile(join(f.pg, "package.json"), '{"PRIVATE_CANARY');
  let e;
  try {
    await inspectKnexToolchain({ projectRoot: f.root, tool: f.tool });
  } catch (error) {
    e = error;
  }
  expect(String(e)).not.toContain("PRIVATE_CANARY");
  await rm(f.pg, { recursive: true });
  await symlink(f.knex, f.pg);
  await expect(
    inspectKnexToolchain({ projectRoot: f.root, tool: f.tool }),
  ).rejects.toThrow();
});
it("binds mysql2 the same way when the tool names it, at its own exact version", async () => {
  const f = await fixture({ driver: "mysql2" }),
    copied = new Map();
  const a = await inspectKnexToolchain({
    projectRoot: f.root,
    tool: f.tool,
    onBytes: (path, bytes) => {
      copied.set(path, Buffer.from(bytes));
    },
  });
  expect(a.sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(copied.has(join(f.pg, "index.js"))).toBe(true);
  await writeFile(join(f.pg, "index.js"), "changed");
  expect(
    (await inspectKnexToolchain({ projectRoot: f.root, tool: f.tool })).sha256,
  ).not.toBe(a.sha256);
  await writeFile(
    join(f.pg, "package.json"),
    JSON.stringify({ name: "mysql2", version: "3.25.1", main: "index.js" }),
  );
  await expect(
    inspectKnexToolchain({ projectRoot: f.root, tool: f.tool }),
  ).rejects.toThrow(
    "Isolated Knex requires exact regular project-local Knex 3.3.0 and its resolved mysql2 3.25.0 dependency closure; no code, install or fallback was attempted.",
  );
});
it("never takes one driver for the other, or a driver it does not know", async () => {
  const pg = await fixture();
  await expect(
    inspectKnexToolchain({
      projectRoot: pg.root,
      tool: { ...pg.tool, driver: "mysql2" },
    }),
  ).rejects.toThrow(/its resolved mysql2 3\.25\.0 dependency closure/u);
  const mysql2 = await fixture({ driver: "mysql2" });
  await expect(
    inspectKnexToolchain({
      projectRoot: mysql2.root,
      tool: { ...mysql2.tool, driver: "pg" },
    }),
  ).rejects.toThrow(/its resolved pg 8\.23\.1 dependency closure/u);
  // No driver named is pg, as before the tool could name one.
  const { driver: _driver, ...unnamed } = mysql2.tool;
  await expect(
    inspectKnexToolchain({ projectRoot: mysql2.root, tool: unnamed }),
  ).rejects.toThrow(/its resolved pg 8\.23\.1 dependency closure/u);
  await expect(
    inspectKnexToolchain({
      projectRoot: pg.root,
      tool: { ...pg.tool, driver: "sqlite3" },
    }),
  ).rejects.toThrow(/its resolved pg 8\.23\.1 dependency closure/u);
  await expect(
    inspectKnexToolchain({
      projectRoot: pg.root,
      tool: { ...pg.tool, driver: "constructor" },
    }),
  ).rejects.toThrow(/no code, install or fallback was attempted/u);
});
