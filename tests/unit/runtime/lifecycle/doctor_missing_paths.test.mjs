import { mkdir, mkdtemp, rm } from "node:fs/promises";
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
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "doctor-missing-paths-"));
  await mkdir(join(root, "migrations"));
  boundary.load.mockResolvedValue({
    projectRoot: root,
    paths: {
      artifactDirectory: join(root, ".rehearsal"),
      migrationDirectory: join(root, "migrations"),
      sanitizationPolicy: join(
        root,
        "infrastructure",
        "rehearsal",
        "sanitization-policy.json",
      ),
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
  vi.clearAllMocks();
  await rm(root, { recursive: true, force: true });
});
const check = async (id) =>
  (await runRehearsalDoctor({ projectRoot: root })).checks.find(
    (entry) => entry.id === id,
  );

it("names a missing project file relative to the project instead of a raw ENOENT", async () => {
  const paths = await check("paths");
  expect(paths).toMatchObject({ status: "fail" });
  expect(paths.detail).toBe(
    `${join("infrastructure", "rehearsal", "sanitization-policy.json")} does not exist.`,
  );
  expect(paths.detail).not.toContain(root);
  expect(paths.detail).not.toContain("ENOENT");
});

it("says no baseline exists yet when the active pointer is missing", async () => {
  const baseline = await check("baseline");
  expect(baseline).toMatchObject({
    status: "fail",
    detail: `No baseline has been created yet (${join(".rehearsal", "current")} does not exist).`,
  });
  expect(baseline.remediation).toContain("baseline");
});

it("keeps failures other than a missing path unchanged", async () => {
  const policy = join(
    root,
    "infrastructure",
    "rehearsal",
    "sanitization-policy.json",
  );
  await mkdir(policy, { recursive: true });
  expect(await check("paths")).toMatchObject({
    status: "fail",
    detail: `Expected a file at ${policy}.`,
  });
});
