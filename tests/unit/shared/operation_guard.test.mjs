import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  acquireProjectOperation,
  assertInstalledPackageFingerprint,
  createInstalledPackageFingerprint,
  describeProjectOperationLocks,
  inspectProjectOperationLocks,
  inspectProjectOperationState,
  projectOperationKind,
} from "../../../dist/src/shared/operation_guard.mjs";

const lockRoot = join(tmpdir(), "rehearsal-db-operation-locks");

const roots = [];

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("project operation guard", () => {
  it("exposes a confirmed stale-stop as an owned operation and refuses concurrent mutations", async () => {
    const root = await mkdtemp(join(tmpdir(), "rehearsal-stale-stop-lock-"));
    roots.push(root);
    const operation = await acquireProjectOperation({
      projectRoot: root,
      command: "stop-stale",
    });
    try {
      await expect(
        inspectProjectOperationState({ projectRoot: root }),
      ).resolves.toMatchObject({
        schemaVersion: 1,
        state: "busy",
        operation: { kind: "stop-stale" },
      });
      await expect(
        acquireProjectOperation({ projectRoot: root, command: "reset" }),
      ).rejects.toThrow("already running");
    } finally {
      await operation.release();
    }
    await expect(
      inspectProjectOperationState({ projectRoot: root }),
    ).resolves.toEqual({
      schemaVersion: 1,
      state: "idle",
      operation: null,
      recent: [],
      recentFailures: [],
    });
  });

  it("records guided steps under their own command, or the guide when unlisted", () => {
    expect(projectOperationKind("run")).toBe("run");
    expect(projectOperationKind("baseline prepare")).toBe("baseline prepare");
    expect(projectOperationKind("cleanup containers")).toBe("guide");
  });

  it("names a guided session holding the lock", async () => {
    const root = await mkdtemp(join(tmpdir(), "rehearsal-guide-lock-"));
    roots.push(root);
    const guide = await acquireProjectOperation({
      projectRoot: root,
      command: "guide",
    });
    try {
      await expect(
        acquireProjectOperation({ projectRoot: root, command: "run" }),
      ).rejects.toThrow(
        `already running for this project: a guided session (PID ${process.pid})`,
      );
    } finally {
      await guide.release();
    }
  });

  it("tells the user to close a running open session before retrying", async () => {
    const root = await mkdtemp(join(tmpdir(), "rehearsal-open-lock-"));
    roots.push(root);
    const session = await acquireProjectOperation({
      projectRoot: root,
      command: "open",
    });
    try {
      const refusal = await acquireProjectOperation({
        projectRoot: root,
        command: "stop",
      }).catch((error) => error);
      expect(refusal.message).toContain("rehearsal open (PID");
      expect(refusal.suggestions).toEqual([
        "Close that rehearsal open session with Ctrl+C in its terminal, then retry.",
      ]);
    } finally {
      await session.release();
    }
  });

  it("allows one project mutation at a time and releases it exactly", async () => {
    const root = await mkdtemp(join(tmpdir(), "rehearsal-operation-test-"));
    roots.push(root);
    const first = await acquireProjectOperation({
      projectRoot: root,
      command: "run",
    });
    const refusal = await acquireProjectOperation({
      projectRoot: root,
      command: "discard",
    }).catch((error) => error);
    expect(refusal).toMatchObject({
      category: "operation_in_progress",
      code: "PROJECT_OPERATION_IN_PROGRESS",
      exitCode: 11,
      context: {
        operation: "run",
        pid: process.pid,
        startedAt: first.startedAt,
      },
    });
    expect(refusal.message).toBe(
      `Another Rehearsal operation is already running for this project: rehearsal run (PID ${process.pid}), started ${first.startedAt}.`,
    );
    first.releaseSync();
    const second = await acquireProjectOperation({
      projectRoot: root,
      command: "discard",
    });
    await second.release();
  });

  it("reports independent idle and busy project state without private owner data", async () => {
    const firstRoot = await mkdtemp(
      join(tmpdir(), "rehearsal-operation-first-"),
    );
    const secondRoot = await mkdtemp(
      join(tmpdir(), "rehearsal-operation-second-"),
    );
    roots.push(firstRoot, secondRoot);
    const operation = await acquireProjectOperation({
      projectRoot: firstRoot,
      command: "open",
    });
    try {
      const busy = await inspectProjectOperationState({
        projectRoot: firstRoot,
      });
      expect(busy).toMatchObject({
        schemaVersion: 1,
        state: "busy",
        operation: { kind: "open" },
      });
      expect(busy.operation).not.toHaveProperty("pid");
      expect(busy.operation).not.toHaveProperty("token");
      await expect(
        inspectProjectOperationState({ projectRoot: secondRoot }),
      ).resolves.toEqual({
        schemaVersion: 1,
        state: "idle",
        operation: null,
        recent: [],
        recentFailures: [],
      });
    } finally {
      await operation.release();
    }
  });

  it("describes each held lock's command and start time, and whether its process still runs", async () => {
    const root = await mkdtemp(join(tmpdir(), "rehearsal-operation-describe-"));
    roots.push(root);
    const before = new Set(await inspectProjectOperationLocks());
    const operation = await acquireProjectOperation({
      projectRoot: root,
      command: "run",
    });
    const lockName = (await inspectProjectOperationLocks()).find(
      (name) => !before.has(name),
    );
    const ownerPath = join(lockRoot, lockName, "owner.json");
    try {
      expect(await describeProjectOperationLocks()).toContainEqual({
        command: "run",
        pid: process.pid,
        startedAt: operation.startedAt,
        alive: true,
      });
      const owner = JSON.parse(await readFile(ownerPath, "utf8"));
      await writeFile(
        ownerPath,
        `${JSON.stringify({ ...owner, pid: Number.MAX_SAFE_INTEGER })}\n`,
      );
      expect(await describeProjectOperationLocks()).toContainEqual({
        command: "run",
        pid: Number.MAX_SAFE_INTEGER,
        startedAt: operation.startedAt,
        alive: false,
      });
    } finally {
      await rm(join(lockRoot, lockName), { recursive: true, force: true });
    }
  });

  it.each([
    ["stale", async (owner) => ({ ...owner, pid: Number.MAX_SAFE_INTEGER })],
    ["invalid", async () => ({ nope: true })],
  ])("reports %s internal state without changing it", async (state, edit) => {
    const root = await mkdtemp(join(tmpdir(), `rehearsal-operation-${state}-`));
    roots.push(root);
    const before = new Set(await inspectProjectOperationLocks());
    await acquireProjectOperation({ projectRoot: root, command: "reset" });
    const lockName = (await inspectProjectOperationLocks()).find(
      (name) => !before.has(name),
    );
    expect(lockName).toBeTruthy();
    const lockDirectory = join(lockRoot, lockName);
    const ownerPath = join(lockDirectory, "owner.json");
    const owner = JSON.parse(await readFile(ownerPath, "utf8"));
    await writeFile(ownerPath, `${JSON.stringify(await edit(owner))}\n`);
    try {
      await expect(
        inspectProjectOperationState({ projectRoot: root }),
      ).resolves.toMatchObject({
        schemaVersion: 1,
        state,
      });
    } finally {
      await rm(lockDirectory, { recursive: true, force: true });
    }
  });

  const packageRoot = async (files) => {
    const root = await mkdtemp(join(tmpdir(), "rehearsal-package-test-"));
    roots.push(root);
    for (const [name, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, name)), { recursive: true });
      await writeFile(join(root, name), text);
    }
    await mkdir(join(root, "dist/scripts/runtime"), { recursive: true });
    return root;
  };

  it("detects an installed package replacement during an operation", async () => {
    const root = await packageRoot({
      "package.json": '{"version":"1.0.0"}\n',
      "dist/src/runtime/runtime.mjs": "export const version = 1;\n",
    });
    const expected = await createInstalledPackageFingerprint({
      packageRoot: root,
    });
    await expect(
      assertInstalledPackageFingerprint({ packageRoot: root, expected }),
    ).resolves.toEqual(expected);
    await writeFile(
      join(root, "dist/src/runtime/runtime.mjs"),
      "export const version = 2;\n",
    );
    await expect(
      assertInstalledPackageFingerprint({ packageRoot: root, expected }),
    ).rejects.toThrow("changed during this operation");
  });

  it("hashes every packaged file's path and bytes in sorted order, reading many at once", async () => {
    const files = {
      "package.json": '{"version":"1.0.0"}\n',
      "dist/scripts/runtime/manage.mjs": "export const manage = true;\n",
      "README.md": "not part of the fingerprint\n",
    };
    for (let index = 0; index < 40; index++)
      files[`dist/src/area-${index % 3}/module-${index}.mjs`] =
        `export const value = ${index};\n`;
    const root = await packageRoot(files);
    const fingerprinted = Object.keys(files)
      .filter((name) => name !== "README.md")
      .sort();
    const reference = createHash("sha256");
    for (const name of fingerprinted)
      reference.update(`${name}\0${files[name]}\0`);
    await expect(
      createInstalledPackageFingerprint({ packageRoot: root }),
    ).resolves.toEqual({
      files: fingerprinted.length,
      sha256: reference.digest("hex"),
    });
  });

  it("catches a same-size rewrite that keeps the file's modification time, and a removed file", async () => {
    const root = await packageRoot({
      "package.json": '{"version":"1.0.0"}\n',
      "dist/src/a.mjs": "export const a = 1;\n",
      "dist/src/b.mjs": "export const b = 1;\n",
    });
    const expected = await createInstalledPackageFingerprint({
      packageRoot: root,
    });
    const file = join(root, "dist/src/a.mjs");
    const { atime, mtime } = await stat(file);
    await writeFile(file, "export const a = 2;\n");
    await utimes(file, atime, mtime);
    await expect(
      assertInstalledPackageFingerprint({ packageRoot: root, expected }),
    ).rejects.toThrow("changed during this operation");
    await writeFile(file, "export const a = 1;\n");
    await expect(
      assertInstalledPackageFingerprint({ packageRoot: root, expected }),
    ).resolves.toEqual(expected);
    await rm(join(root, "dist/src/b.mjs"));
    await expect(
      assertInstalledPackageFingerprint({ packageRoot: root, expected }),
    ).rejects.toThrow("changed during this operation");
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "refuses when a packaged file cannot be read",
    async () => {
      const root = await packageRoot({
        "package.json": '{"version":"1.0.0"}\n',
        "dist/src/a.mjs": "export const a = 1;\n",
      });
      await chmod(join(root, "dist/src/a.mjs"), 0o000);
      await expect(
        createInstalledPackageFingerprint({ packageRoot: root }),
      ).rejects.toMatchObject({ code: "EACCES" });
      await chmod(join(root, "dist/src/a.mjs"), 0o600);
    },
  );
});
