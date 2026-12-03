import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  rm,
  rename,
  symlink,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, it, expect, vi } from "vitest";
import { inspectNativeToolchain } from "../../../../../dist/src/runtime/migrations/native/native_toolchain.mjs";
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "native-witness-"));
  const directory = join(root, "node_modules/tool");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({ name: "tool", version: "1.0.0" }),
  );
  await writeFile(join(directory, "runtime.mjs"), "export const value=1;");
  return {
    root,
    directory,
    input: {
      projectRoot: root,
      profiles: [
        {
          label: "tool",
          directory: "node_modules/tool",
          name: "tool",
          version: "1.0.0",
        },
      ],
    },
  };
}
describe("native exact content evidence witnesses", () => {
  it("reuses the original digest only while the complete evidence remains unchanged", async () => {
    const f = await fixture();
    try {
      const r = await inspectNativeToolchain(f.input);
      await expect(r.assertUnchanged()).resolves.toBeUndefined();
      await expect(r.assertUnchanged()).resolves.toBeUndefined();
      expect(r.sha256).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  });
  it("refuses pre-aborted inspection before reading the project", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      inspectNativeToolchain({
        projectRoot: "/unavailable-private-canary",
        profiles: [],
        signal: controller.signal,
      }),
    ).rejects.toThrow();
  });
  it("closes an interrupted initial scan and permits a separate fresh inspection", async () => {
    const f = await fixture();
    try {
      const controller = new AbortController();
      let observations = 0;
      const original = controller.signal.throwIfAborted.bind(controller.signal);
      const spy = vi
        .spyOn(controller.signal, "throwIfAborted")
        .mockImplementation(() => {
          if (++observations === 8) controller.abort();
          original();
        });
      await expect(
        inspectNativeToolchain({ ...f.input, signal: controller.signal }),
      ).rejects.toThrow();
      spy.mockRestore();
      await expect(inspectNativeToolchain(f.input)).resolves.toHaveProperty(
        "sha256",
      );
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  });
  it("uses the current witness call signal rather than the original inspection signal", async () => {
    const f = await fixture();
    try {
      const initial = new AbortController();
      const evidence = await inspectNativeToolchain({
        ...f.input,
        signal: initial.signal,
      });
      initial.abort();
      await expect(evidence.assertUnchanged()).resolves.toBeUndefined();
      const current = new AbortController();
      let observations = 0;
      const original = current.signal.throwIfAborted.bind(current.signal);
      const spy = vi
        .spyOn(current.signal, "throwIfAborted")
        .mockImplementation(() => {
          if (++observations === 4) current.abort();
          original();
        });
      await expect(evidence.assertUnchanged(current.signal)).rejects.toThrow();
      spy.mockRestore();
      await expect(evidence.assertUnchanged()).resolves.toBeUndefined();
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  });
  for (const kind of [
    "content",
    "replacement",
    "addition",
    "deletion",
    "symlink",
    "dependency",
  ])
    it(`refuses ${kind} without refreshing original evidence`, async () => {
      const f = await fixture();
      try {
        const r = await inspectNativeToolchain(f.input);
        const p = join(f.directory, "runtime.mjs");
        if (kind === "content") await writeFile(p, "export const value=2;");
        if (kind === "replacement") {
          const data = await readFile(p);
          await rename(p, `${p}.old`);
          await writeFile(p, data);
        }
        if (kind === "addition")
          await writeFile(join(f.directory, "added.mjs"), "export{}");
        if (kind === "deletion") await rm(p);
        if (kind === "symlink") {
          await rm(p);
          await symlink(join(f.directory, "package.json"), p);
        }
        if (kind === "dependency") {
          const dep = join(f.root, "node_modules/dep");
          await mkdir(dep);
          await writeFile(
            join(dep, "package.json"),
            JSON.stringify({ name: "dep", version: "1.0.0" }),
          );
          await writeFile(
            join(f.directory, "package.json"),
            JSON.stringify({
              name: "tool",
              version: "1.0.0",
              dependencies: { dep: "1.0.0" },
            }),
          );
        }
        await expect(r.assertUnchanged()).rejects.toThrow();
        await expect(r.assertUnchanged()).rejects.toThrow();
      } finally {
        await rm(f.root, { recursive: true, force: true });
      }
    });
});
