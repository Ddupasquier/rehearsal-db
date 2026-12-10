import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("node:child_process", async (original) => ({
  ...(await original()),
  spawnSync: () => ({ status: 1, stdout: "", stderr: "", error: undefined }),
}));
vi.mock("../../../../dist/src/shared/host_platform.mjs", () => ({
  inspectHostPlatform: async () => ({ supported: true, detail: "synthetic" }),
}));
vi.mock("../../../../dist/src/runtime/engines/engine_discovery.mjs", () => ({
  inspectContainerEngineOptions: async () => ({ options: [] }),
}));
vi.mock("../../../../dist/src/project/configuration.mjs", async (original) => ({
  ...(await original()),
  loadRehearsalConfig: boundary.load,
}));
import { runRehearsalDoctor } from "../../../../dist/src/runtime/lifecycle/plan.mjs";

let root;
let bin;
const originalPath = process.env.PATH;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "doctor-package-manager-"));
  bin = join(root, "bin");
  await mkdir(bin);
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ name: "synthetic", scripts: { test: "node test.mjs" } }),
  );
  // Only the fake tools below are on PATH, whatever this machine has installed.
  process.env.PATH = bin;
  boundary.load.mockResolvedValue({
    projectRoot: root,
    paths: {
      artifactDirectory: join(root, ".rehearsal"),
      migrationDirectory: join(root, "migrations"),
      sanitizationPolicy: join(root, "policy.json"),
      runtimeWorkdir: root,
      serviceEnvironment: join(root, "service"),
    },
    config: {
      runtime: {
        target: "postgresql",
        projectId: "synthetic",
        ports: { database: 58322 },
      },
      postgresql: { image: "postgres:17-alpine" },
      application: { startCommand: "npm run dev", proofCommand: "npm test" },
      safety: {
        blockedEnvironmentVariables: [],
        hostedAccess: "disabled",
        outboundNetwork: "deny",
        authenticationProviders: [],
      },
    },
  });
});
afterEach(async () => {
  process.env.PATH = originalPath;
  vi.clearAllMocks();
  await rm(root, { recursive: true, force: true });
});
const packageManager = async () =>
  (await runRehearsalDoctor({ projectRoot: root })).checks.find(
    (entry) => entry.id === "package-manager",
  );
const installTool = (name) =>
  writeFile(join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });

it("passes an npm project", async () => {
  expect(await packageManager()).toMatchObject({
    status: "pass",
    detail: "npm",
  });
});

it.skipIf(process.platform === "win32")(
  "passes a pnpm project when pnpm is installed",
  async () => {
    await writeFile(join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    await installTool("pnpm");
    expect(await packageManager()).toMatchObject({
      status: "pass",
      detail: "pnpm",
    });
  },
);

it.skipIf(process.platform === "win32")(
  "passes a Yarn project when yarn is installed",
  async () => {
    await writeFile(join(root, "yarn.lock"), "# yarn lockfile v1\n");
    await installTool("yarn");
    expect(await packageManager()).toMatchObject({
      status: "pass",
      detail: "yarn",
    });
  },
);

it("names the lockfile and the missing command when the tool is not installed", async () => {
  await writeFile(join(root, "yarn.lock"), "# yarn lockfile v1\n");
  const check = await packageManager();
  expect(check).toMatchObject({ status: "fail" });
  expect(check.detail).toBe(
    "yarn is detected (yarn.lock), but the yarn command was not found on PATH.",
  );
  expect(check.remediation).toContain("corepack enable");
});
