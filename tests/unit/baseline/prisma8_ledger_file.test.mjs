import {
  mkdir,
  mkdtemp,
  rm,
  writeFile,
  symlink,
  truncate,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
const mutation = vi.hoisted(() => ({ afterRead: null, reads: 0 }));
vi.mock("node:fs/promises", async (original) => {
  const actual = await original();
  return {
    ...actual,
    open: async (...args) => {
      const handle = await actual.open(...args);
      if (String(args[0]).endsWith("/ledger.json")) {
        const read = handle.read.bind(handle);
        handle.read = async (...values) => {
          mutation.reads++;
          const result = await read(...values);
          await mutation.afterRead?.(String(args[0]), actual);
          return result;
        };
      }
      return handle;
    },
  };
});
import { readPrisma8LedgerFile } from "../../../dist/src/baseline/producers/prisma8_ledger.mjs";
const h = (c) => c.repeat(64);
const ledger = () => ({
  marker: {
    space: "app",
    core_hash: h("a"),
    profile_hash: h("b"),
    invariants: [],
    meta: null,
  },
  ledger: [
    {
      space: "app",
      migration_name: "initial",
      migration_hash: h("c"),
      origin_core_hash: "empty",
      destination_core_hash: h("a"),
    },
  ],
});
const roots = [];
afterEach(async () => {
  mutation.afterRead = null;
  mutation.reads = 0;
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const parent = await mkdtemp(join(tmpdir(), "rehearsal-prisma8-ledger-"));
  roots.push(parent);
  const root = join(parent, "project");
  await mkdir(root);
  const path = join(root, "ledger.json");
  await writeFile(path, JSON.stringify(ledger()));
  return { parent, root, path };
}
it("reads bounded normalized local ledger metadata without rewriting the empty origin", async () => {
  const f = await fixture(),
    value = await readPrisma8LedgerFile(f.path, f.root);
  expect(value.ledger[0].origin_core_hash).toBeNull();
  expect(value.marker.profile_hash).toBe(h("b"));
  expect(Object.isFrozen(value)).toBe(true);
});
it("refuses oversized input before allocating or parsing the full ledger", async () => {
  const f = await fixture();
  await truncate(f.path, 8 * 1024 * 1024 + 1);
  await expect(readPrisma8LedgerFile(f.path, f.root)).rejects.toThrow(
    "Prisma 8 reviewed ledger must be bounded",
  );
  expect(mutation.reads).toBe(0);
});
it("refuses leaf symlinks, ancestor symlinks and inputs outside the project", async () => {
  const f = await fixture();
  await writeFile(join(f.parent, "outside.json"), JSON.stringify(ledger()));
  await symlink(f.path, join(f.root, "redirect.json"));
  await symlink(f.parent, join(f.root, "alias"));
  for (const path of [
    join(f.root, "redirect.json"),
    join(f.root, "alias", "outside.json"),
    join(f.parent, "outside.json"),
  ])
    await expect(readPrisma8LedgerFile(path, f.root)).rejects.toThrow(
      "Prisma 8 reviewed ledger",
    );
});
it("refuses a same-size mutation after the held file was read", async () => {
  const f = await fixture();
  mutation.afterRead = async (path, actual) => {
    mutation.afterRead = null;
    const before = await actual.readFile(path);
    await actual.writeFile(path, " ".repeat(before.length));
  };
  await expect(readPrisma8LedgerFile(f.path, f.root)).rejects.toThrow(
    "Prisma 8 reviewed ledger",
  );
});
it.each([
  Buffer.from([0xff]),
  Buffer.from("\ufeff" + JSON.stringify(ledger())),
  Buffer.from("[".repeat(66) + "0" + "]".repeat(66)),
  Buffer.from(
    JSON.stringify({ ...ledger(), private_canary: "do-not-echo-this" }),
  ),
])(
  "refuses malformed, oversized-depth or unsupported JSON without disclosing bytes",
  async (bytes) => {
    const f = await fixture();
    await writeFile(f.path, bytes);
    const error = await readPrisma8LedgerFile(f.path, f.root).catch((e) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe(
      "Prisma 8 reviewed ledger must be bounded, unchanged JSON inside its project; provider output is withheld.",
    );
    expect(error.message).not.toContain("do-not-echo-this");
  },
);
