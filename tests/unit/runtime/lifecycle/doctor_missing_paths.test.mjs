import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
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
import { createAndActivateBaseline } from "../../../../dist/src/baseline/artifact.mjs";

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

const BASELINE_CHECKS = [
  "baseline",
  "baseline-permissions",
  "migration-history",
];
const baselineChecks = async () =>
  (await runRehearsalDoctor({ projectRoot: root })).checks.filter((entry) =>
    BASELINE_CHECKS.includes(entry.id),
  );
it("reports a missing baseline once, with the command that drafts one", async () => {
  await writeFile(
    join(root, "migrations", "20260101000000_create_widgets.sql"),
    "create table widgets(id integer);\n",
  );
  await writeFile(
    join(root, "migrations", "20260102000000_add_label.sql"),
    "alter table widgets add column label text;\n",
  );
  const checks = await baselineChecks();
  expect(checks.map((entry) => entry.id)).toEqual(["baseline"]);
  expect(checks[0]).toMatchObject({
    status: "fail",
    detail: `No baseline has been created yet (${join(".rehearsal", "current")} does not exist).`,
    remediation:
      "Run rehearsal baseline draft --through=20260102000000_add_label.sql to preview a ledger, synthetic records and a privacy policy, then add --write and run the baseline create command it prints.",
  });
  expect(JSON.stringify(checks)).not.toContain(root);
  expect(JSON.stringify(checks)).not.toContain("ENOENT");
});

it("reports a missing Supabase baseline once too", async () => {
  const loaded = await boundary.load();
  boundary.load.mockResolvedValue({
    ...loaded,
    paths: { ...loaded.paths, rehearsalConfig: join(root, "config.toml") },
    config: {
      ...loaded.config,
      runtime: {
        ...loaded.config.runtime,
        target: "supabase",
        ports: { api: 58321 },
      },
      postgresql: undefined,
      supabase: { serviceEnvironmentVariables: [] },
    },
  });
  const checks = await baselineChecks();
  expect(checks.map((entry) => entry.id)).toEqual(["baseline"]);
  expect(checks[0].detail).toBe(
    `No baseline has been created yet (${join(".rehearsal", "current")} does not exist).`,
  );
  expect(checks[0].remediation).toContain(
    "rehearsal baseline draft --through=<migration>",
  );
});

it("names baseline create for a project baseline draft cannot draft", async () => {
  // A Supabase project with no Supabase config file is one the draft cannot build.
  const loaded = await boundary.load();
  boundary.load.mockResolvedValue({
    ...loaded,
    config: {
      ...loaded.config,
      runtime: {
        ...loaded.config.runtime,
        target: "supabase",
        ports: { api: 58321 },
      },
      postgresql: undefined,
      supabase: { serviceEnvironmentVariables: [] },
    },
  });
  const [baseline, ...rest] = await baselineChecks();
  expect(rest).toEqual([]);
  expect(baseline.remediation).toBe(
    "Prepare the baseline records and ledger as described in https://ddupasquier.github.io/rehearsal-db/baselines/, then run rehearsal baseline create --records=<records> --ledger=<ledger>.",
  );
});

it("names the draft command for Knex and Prisma 8 projects too", async () => {
  const loaded = await boundary.load();
  for (const kind of ["knex", "prisma8"]) {
    boundary.load.mockResolvedValue({
      ...loaded,
      config: {
        ...loaded.config,
        postgresql: { ...loaded.config.postgresql, migrationTool: { kind } },
      },
    });
    const [baseline, ...rest] = await baselineChecks();
    expect(rest).toEqual([]);
    expect(baseline.remediation).toContain(
      "rehearsal baseline draft --through=<migration>",
    );
  }
});

it("still runs the checks that read a baseline when its link exists", async () => {
  // A link to a generation that is gone is a broken baseline, not a missing one.
  await mkdir(join(root, ".rehearsal"), { mode: 0o700 });
  await symlink(
    join("generations", "20260101T000000Z-aaaaaaaaaaaa"),
    join(root, ".rehearsal", "current"),
  );
  expect((await baselineChecks()).map((entry) => entry.id)).toEqual(
    BASELINE_CHECKS,
  );
  await rm(join(root, ".rehearsal"), { recursive: true, force: true });
  await createAndActivateBaseline({
    artifactRoot: join(root, ".rehearsal"),
    generationId: "20260101T000000Z-bbbbbbbbbbbb",
    records: [{ table: "widgets", row: { id: 1 } }],
    metadata: {
      migrationCutoff: "20260101000000",
      migrationHistorySha256: "a".repeat(64),
      sanitizationPolicySha256: "b".repeat(64),
    },
    expectedTables: ["widgets"],
    migrationFiles: [],
  });
  const checks = await baselineChecks();
  expect(checks.map((entry) => entry.id)).toEqual(BASELINE_CHECKS);
  expect(checks[0]).toMatchObject({ status: "pass" });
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
