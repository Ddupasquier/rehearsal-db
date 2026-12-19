/** Synthetic Knex installs only: no package code is executed. */
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
import {
  checkMigrationToolchain,
  MIGRATION_TOOLCHAIN_REMEDIATION,
} from "../../../../dist/src/runtime/lifecycle/doctor_migration_toolchain.mjs";

const tool = {
  kind: "knex",
  version: "3.3.0",
  driver: "pg",
  driverVersion: "8.23.1",
  packageDirectory: "node_modules/knex",
  driverPackageDirectory: "node_modules/pg",
};
let root;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "doctor-toolchain-")));
});
afterEach(async () => {
  vi.clearAllMocks();
  await rm(root, { recursive: true, force: true });
});
const write = async (path, contents) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
};
/** npm's layout for knex@3.3.0 and pg@8.23.1, with Knex's manifest overridable. */
const install = async (knex = {}) => {
  await write(
    join(root, "node_modules/knex/package.json"),
    JSON.stringify({
      name: "knex",
      version: "3.3.0",
      main: "knex.js",
      peerDependencies: { pg: "^8" },
      ...knex,
    }),
  );
  await write(
    join(root, "node_modules/knex/knex.js"),
    "throw Error('MUST_NOT_EXECUTE_SDK')",
  );
  await write(
    join(root, "node_modules/pg/package.json"),
    JSON.stringify({ name: "pg", version: "8.23.1", main: "index.js" }),
  );
  await write(
    join(root, "node_modules/pg/index.js"),
    "throw Error('MUST_NOT_EXECUTE_PG')",
  );
};
const outcome = () =>
  checkMigrationToolchain({ projectRoot: root, tool }).then(
    (detail) => ({ detail }),
    (error) => ({ detail: error.message, remediation: error.remediation }),
  );

describe("the migration tool install check", () => {
  it("passes an install a run accepts, without loading tool code", async () => {
    await install();
    expect(await outcome()).toEqual({
      detail:
        "Knex 3.3.0 and pg 8.23.1 are installed in the project and verified; no tool code was loaded",
    });
  });

  it("names packages Yarn left out and the yarn add command", async () => {
    await install({ peerDependencies: { pg: "^8", tarn: "^3.0.2" } });
    await write(join(root, "yarn.lock"), "");
    expect(await outcome()).toEqual({
      detail:
        "Rehearsal can't verify node_modules/knex and node_modules/pg, because tarn isn't installed. These packages, or packages they use, require it.",
      remediation:
        "Yarn doesn't install peer dependencies. Run yarn add tarn, then try again.",
    });
  });

  it("names Yarn Plug'n'Play and the setting to change", async () => {
    await write(join(root, ".pnp.cjs"), "");
    await write(join(root, "yarn.lock"), "");
    const { detail, remediation } = await outcome();
    expect(detail).toMatch(/^This project uses Yarn Plug'n'Play/u);
    expect(remediation).toContain("nodeLinker: node-modules");
  });

  it("refuses an unsupported version with the general fix", async () => {
    await install({ version: "3.2.0" });
    const { detail, remediation } = await outcome();
    expect(detail).toContain("Knex 3.3.0");
    expect(remediation).toBe(MIGRATION_TOOLCHAIN_REMEDIATION);
  });

  it("refuses a tool that isn't installed", async () => {
    expect(await outcome()).toEqual({
      detail:
        "Isolated Knex requires exact regular project-local Knex 3.3.0 and its resolved pg 8.23.1 dependency closure; no code, install or fallback was attempted.",
      remediation: MIGRATION_TOOLCHAIN_REMEDIATION,
    });
  });
});

describe("doctor", () => {
  const configure = (migrationTool) =>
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
        postgresql: {
          image: "postgres:17-alpine",
          ...(migrationTool ? { migrationTool } : {}),
        },
        application: { startCommand: "npm run dev", proofCommand: "npm test" },
        safety: {
          blockedEnvironmentVariables: [],
          hostedAccess: "disabled",
          outboundNetwork: "deny",
          authenticationProviders: [],
        },
      },
    });
  const toolchainCheck = async () =>
    (await runRehearsalDoctor({ projectRoot: root })).checks.find(
      (entry) => entry.id === "migration-toolchain",
    );
  beforeEach(() =>
    write(
      join(root, "package.json"),
      JSON.stringify({ name: "synthetic", scripts: { test: "node test.mjs" } }),
    ),
  );

  it("isn't ready when a run would refuse the configured tool's install", async () => {
    configure(tool);
    await install({ peerDependencies: { pg: "^8", tarn: "^3.0.2" } });
    await write(join(root, "yarn.lock"), "");
    const report = await runRehearsalDoctor({ projectRoot: root });
    expect(report.state).toBe("NOT READY");
    expect(
      report.checks.find((entry) => entry.id === "migration-toolchain"),
    ).toMatchObject({
      label: "Migration tool install",
      status: "fail",
      remediation:
        "Yarn doesn't install peer dependencies. Run yarn add tarn, then try again.",
    });
  });

  it("passes the check for an install a run accepts", async () => {
    configure(tool);
    await install();
    expect(await toolchainCheck()).toMatchObject({ status: "pass" });
  });

  it("has no such check for SQL migrations", async () => {
    configure(null);
    expect(await toolchainCheck()).toBeUndefined();
  });
});
