/** Synthetic Knex and TypeORM installs only: no package code is executed. */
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
const outcome = (configured = tool) =>
  checkMigrationToolchain({ projectRoot: root, tool: configured }).then(
    (detail) => ({ detail }),
    (error) => ({ detail: error.message, remediation: error.remediation }),
  );
/** Knex as a MySQL or MariaDB project pins it, and npm's layout for mysql2@3.25.0. */
const mysqlTool = {
  ...tool,
  driver: "mysql2",
  driverVersion: "3.25.0",
  driverPackageDirectory: "node_modules/mysql2",
};
const installMysql2 = async () => {
  await install({ peerDependencies: { mysql2: "^3" } });
  await write(
    join(root, "node_modules/mysql2/package.json"),
    JSON.stringify({ name: "mysql2", version: "3.25.0", main: "index.js" }),
  );
  await write(
    join(root, "node_modules/mysql2/index.js"),
    "throw Error('MUST_NOT_EXECUTE_MYSQL2')",
  );
};
/** TypeORM as a project pins it for either driver, and npm's layout for both packages. */
const typeormTool = (driver, version = "1.1.4") => ({
  kind: "typeorm",
  version,
  driver,
  driverVersion: { pg: "8.23.1", mysql2: "3.25.0" }[driver],
  packageDirectory: "node_modules/typeorm",
  driverPackageDirectory: `node_modules/${driver}`,
});
const installTypeorm = async (driver, version = "1.1.4") => {
  await write(
    join(root, "node_modules/typeorm/package.json"),
    JSON.stringify({ name: "typeorm", version, main: "index.js" }),
  );
  await write(
    join(root, "node_modules/typeorm/index.js"),
    "throw Error('MUST_NOT_EXECUTE_SDK')",
  );
  await write(
    join(root, `node_modules/${driver}/package.json`),
    JSON.stringify({
      name: driver,
      version: { pg: "8.23.1", mysql2: "3.25.0" }[driver],
      main: "index.js",
    }),
  );
  await write(
    join(root, `node_modules/${driver}/index.js`),
    "throw Error('MUST_NOT_EXECUTE_DRIVER')",
  );
};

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

  it("names the driver a MySQL or MariaDB project pins, installed or not", async () => {
    expect(await outcome(mysqlTool)).toEqual({
      detail:
        "Isolated Knex requires exact regular project-local Knex 3.3.0 and its resolved mysql2 3.25.0 dependency closure; no code, install or fallback was attempted.",
      remediation: MIGRATION_TOOLCHAIN_REMEDIATION,
    });
    await installMysql2();
    expect(await outcome(mysqlTool)).toEqual({
      detail:
        "Knex 3.3.0 and mysql2 3.25.0 are installed in the project and verified; no tool code was loaded",
    });
  });

  it.each([
    ["pg", "8.23.1", "1.1.4"],
    ["pg", "8.23.1", "0.3.31"],
    ["mysql2", "3.25.0", "1.1.4"],
    ["mysql2", "3.25.0", "0.3.31"],
  ])(
    "names TypeORM's %s %s driver for release %s, installed or not",
    async (driver, driverVersion, version) => {
      const configured = typeormTool(driver, version);
      expect(await outcome(configured)).toEqual({
        detail: `Isolated TypeORM requires exact regular project-local TypeORM ${version} and its resolved ${driver} ${driverVersion} dependency closure; no code, install or fallback was attempted.`,
        remediation: MIGRATION_TOOLCHAIN_REMEDIATION,
      });
      await installTypeorm(driver, version);
      expect(await outcome(configured)).toEqual({
        detail: `TypeORM ${version} and ${driver} ${driverVersion} are installed in the project and verified; no tool code was loaded`,
      });
    },
  );

  it("does not take one TypeORM driver's install for the other's", async () => {
    await installTypeorm("pg");
    expect(await outcome(typeormTool("mysql2"))).toEqual({
      detail:
        "Isolated TypeORM requires exact regular project-local TypeORM 1.1.4 and its resolved mysql2 3.25.0 dependency closure; no code, install or fallback was attempted.",
      remediation: MIGRATION_TOOLCHAIN_REMEDIATION,
    });
    // A mysql2 folder that holds pg is not mysql2.
    expect(
      await outcome({
        ...typeormTool("mysql2"),
        driverPackageDirectory: "node_modules/pg",
      }),
    ).toEqual({
      detail:
        "Isolated TypeORM requires exact regular project-local TypeORM 1.1.4 and its resolved mysql2 3.25.0 dependency closure; no code, install or fallback was attempted.",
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

  it.each(["mysql", "mariadb"])(
    "checks the pinned Knex install and its worker for a %s project too",
    async (target) => {
      const loaded = await configure(null)();
      const { postgresql: _postgresql, ...config } = loaded.config;
      boundary.load.mockResolvedValue({
        ...loaded,
        config: {
          ...config,
          runtime: { ...config.runtime, target },
          postgresql: null,
          mysql: {
            engine: target,
            migrationDirectory: "migrations",
            runtimeWorkdir: ".rehearsal/runtime",
            database: "app",
            user: "rehearsal",
            sqlMode: "",
            collation: "utf8mb4_general_ci",
            bufferPoolMiB: 128,
            migrationTool: mysqlTool,
          },
        },
      });
      const failing = await runRehearsalDoctor({ projectRoot: root });
      const find = (report, id) =>
        report.checks.find((entry) => entry.id === id);
      expect(find(failing, "migration-toolchain")).toMatchObject({
        label: "Migration tool install",
        status: "fail",
        remediation: MIGRATION_TOOLCHAIN_REMEDIATION,
      });
      expect(find(failing, "knex-worker-isolation")).toBeDefined();
      await installMysql2();
      const passing = await runRehearsalDoctor({ projectRoot: root });
      expect(find(passing, "migration-toolchain")).toMatchObject({
        status: "pass",
        detail:
          "Knex 3.3.0 and mysql2 3.25.0 are installed in the project and verified; no tool code was loaded",
      });
    },
  );

  it.each([
    ["mysql", "1.1.4"],
    ["mysql", "0.3.31"],
    ["mariadb", "1.1.4"],
    ["mariadb", "0.3.31"],
  ])(
    "checks the pinned TypeORM install and its worker for a %s project on release %s",
    async (target, version) => {
      const loaded = await configure(null)();
      const { postgresql: _postgresql, ...config } = loaded.config;
      boundary.load.mockResolvedValue({
        ...loaded,
        config: {
          ...config,
          runtime: { ...config.runtime, target },
          postgresql: null,
          mysql: {
            engine: target,
            migrationDirectory: "migrations",
            runtimeWorkdir: ".rehearsal/runtime",
            database: "app",
            user: "rehearsal",
            sqlMode: "",
            collation: "utf8mb4_general_ci",
            bufferPoolMiB: 128,
            migrationTool: typeormTool("mysql2", version),
          },
        },
      });
      const failing = await runRehearsalDoctor({ projectRoot: root });
      const find = (report, id) =>
        report.checks.find((entry) => entry.id === id);
      expect(find(failing, "migration-toolchain")).toMatchObject({
        label: "Migration tool install",
        status: "fail",
        detail: `Isolated TypeORM requires exact regular project-local TypeORM ${version} and its resolved mysql2 3.25.0 dependency closure; no code, install or fallback was attempted.`,
        remediation: MIGRATION_TOOLCHAIN_REMEDIATION,
      });
      // TypeORM's own worker check, never Knex's.
      expect(find(failing, "typeorm-worker-isolation")).toMatchObject({
        label: "Isolated TypeORM worker image and local engine",
      });
      expect(find(failing, "knex-worker-isolation")).toBeUndefined();
      await installTypeorm("mysql2", version);
      const passing = await runRehearsalDoctor({ projectRoot: root });
      expect(find(passing, "migration-toolchain")).toMatchObject({
        status: "pass",
        detail: `TypeORM ${version} and mysql2 3.25.0 are installed in the project and verified; no tool code was loaded`,
      });
    },
  );

  it("gives a PostgreSQL TypeORM project the same two checks", async () => {
    configure(typeormTool("pg"));
    await installTypeorm("pg");
    const report = await runRehearsalDoctor({ projectRoot: root });
    const find = (id) => report.checks.find((entry) => entry.id === id);
    expect(find("migration-toolchain")).toMatchObject({
      status: "pass",
      detail:
        "TypeORM 1.1.4 and pg 8.23.1 are installed in the project and verified; no tool code was loaded",
    });
    expect(find("typeorm-worker-isolation")).toBeDefined();
    expect(find("knex-worker-isolation")).toBeUndefined();
  });
});
