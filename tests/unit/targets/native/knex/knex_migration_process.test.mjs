import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  engineChecks: [],
  accounts: [],
  roles: [],
  workers: [],
  workerFailure: null,
  sessions: [],
  sessionGone: true,
  ended: [],
  baselineChecks: 0,
}));
const CREDENTIALS = vi.hoisted(() => ({
  user: "rehearsal_knex_" + "a".repeat(16),
  password: "b".repeat(64),
  database: "library",
}));
/** Run the work as the real account and role do: inside one bound phase. */
const inPhase = vi.hoisted(() => async (options) => {
  const { runKnexPhaseScope } =
    await import("../../../../../dist/src/targets/native/knex/knex_phase_scope.mjs");
  return runKnexPhaseScope(
    {
      phase: "worker",
      projectId: options.projectId,
      database: options.database,
      runtimeWorkdir: options.runtimeWorkdir,
      identity: await options.assertOwnedTarget(),
      credentials: CREDENTIALS,
      signal: new AbortController().signal,
      deadlineSignal: new AbortController().signal,
      deadline: performance.now() + 60_000,
      checkpoint: "execution",
    },
    () => options.work(CREDENTIALS),
  );
});

vi.mock(
  "../../../../../dist/src/targets/native/knex/knex_worker_engine.mjs",
  () => ({
    inspectKnexWorkerEngine: (options) => {
      state.engineChecks.push(options);
    },
  }),
);
vi.mock(
  "../../../../../dist/src/targets/native/knex/knex_worker_process.mjs",
  async (original) => ({
    ...(await original()),
    runKnexWorker: async (options) => {
      state.workers.push(options);
      if (state.workerFailure) throw state.workerFailure;
      for (const id of state.sessions) await options.assertBackendGone(id);
      return { migrationsRun: 2 };
    },
  }),
);
vi.mock(
  "../../../../../dist/src/targets/native/knex/knex_mysql_account.mjs",
  async (original) => ({
    ...(await original()),
    withKnexMysqlRestrictedAccount: async (options) => {
      state.accounts.push(options);
      return inPhase(options);
    },
    endKnexMysqlAccountSession: async (options) => {
      state.ended.push(options);
      return state.sessionGone;
    },
  }),
);
vi.mock(
  "../../../../../dist/src/targets/native/knex/knex_restricted_role.mjs",
  async (original) => ({
    ...(await original()),
    withKnexRestrictedRole: async (options) => {
      state.roles.push(options);
      return inPhase(options);
    },
  }),
);

import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  knexFixture,
  removeKnexFixture,
} from "../../../../helpers/knex_fixture.mjs";
import { typeormFixture } from "../../../../helpers/typeorm_fixture.mjs";
import { isolatedToolProfile } from "../../../../../dist/src/runtime/migrations/native/isolated_migration_tools.mjs";
import { withIsolatedToolLabel } from "../../../../../dist/src/runtime/migrations/native/isolated_worker_label.mjs";
import { readKnexFailure } from "../../../../../dist/src/runtime/migrations/native/knex/knex_failure_diagnostic.mjs";
import {
  deployIsolatedMigrations,
  deployIsolatedMysqlMigrations,
} from "../../../../../dist/src/targets/native/knex/knex_migration_process.mjs";
import {
  KNEX_MYSQL_WORKER_PROGRAMS,
  KNEX_WORKER_PROGRAMS,
} from "../../../../../dist/src/targets/native/knex/knex_worker_programs.mjs";
import {
  TYPEORM_MARIADB_WORKER_PROGRAMS,
  TYPEORM_MYSQL_WORKER_PROGRAMS,
  TYPEORM_WORKER_PROGRAMS,
} from "../../../../../dist/src/targets/native/typeorm/typeorm_worker_programs.mjs";

const REFUSED =
  "Reviewed Knex source, toolchain, baseline, target or isolation binding changed; native code was refused or success could not be established.";
const CONTAINER = "c".repeat(64);
const DATABASE_URL = "postgresql://postgres:secret@127.0.0.1:59422/postgres";

const roots = [];
/**
 * A project with a pinned install and two reviewed migrations, bound for one
 * database: Knex's unless TypeORM is named, in the release asked for.
 */
const project = async (provider, kind = "knex", version = "1.1.4") => {
  const driver = provider === "postgresql" ? {} : { driver: "mysql2" };
  const f =
    kind === "typeorm"
      ? await typeormFixture({ ...driver, version })
      : await knexFixture(driver);
  roots.push(f.root);
  const runtimeWorkdir = join(f.root, ".rehearsal/runtime");
  await mkdir(runtimeWorkdir, { recursive: true });
  const profile = isolatedToolProfile(kind, provider);
  const inventory = await profile.readInventory(
    pathToFileURL(`${f.directory}/`),
  );
  const toolchain = await profile.inspectToolchain({
    projectRoot: f.root,
    tool: f.tool,
  });
  const binding = profile.binding({
    tool: f.tool,
    codeFiles: inventory.files,
    toolchainSha256: toolchain.sha256,
  });
  const assertOwnedTarget = () => CONTAINER;
  return {
    ...f,
    runtimeWorkdir,
    binding,
    options: {
      projectRoot: f.root,
      tool: f.tool,
      directory: f.directory,
      runtimeWorkdir,
      projectId: "owned-project",
      entries: inventory.entries,
      binding,
      assertOwnedTarget,
      assertExpectedBaseline: async () => {
        state.baselineChecks += 1;
      },
    },
  };
};
const runAdministratorSql = async () => "";
const deployMysql = (p, overrides = {}) =>
  deployIsolatedMysqlMigrations({
    ...p.options,
    engine: "mysql",
    database: "library",
    port: 55521,
    runAdministratorSql,
    ...overrides,
  });
const refusedBeforeAnyWork = async (run, p, message = REFUSED) => {
  const error = await run.catch((failure) => failure);
  expect(error).toBeInstanceOf(Error);
  expect(error.message).toBe(message);
  expect(readKnexFailure(error)).toMatchObject({
    primary: {
      phase: "preparation",
      stage: "input-binding",
      reason: "guard-refused",
    },
  });
  expect(state.engineChecks).toEqual([]);
  expect(state.accounts).toEqual([]);
  expect(state.roles).toEqual([]);
  expect(state.workers).toEqual([]);
  expect(await readdir(p.runtimeWorkdir)).toEqual([]);
};

afterEach(async () => {
  vi.restoreAllMocks();
  Object.assign(state, {
    engineChecks: [],
    accounts: [],
    roles: [],
    workers: [],
    workerFailure: null,
    sessions: [],
    sessionGone: true,
    ended: [],
    baselineChecks: 0,
  });
  await Promise.all(roots.splice(0).map((root) => removeKnexFixture(root)));
});

describe("running reviewed Knex migrations on MySQL or MariaDB", () => {
  it.each(["mysql", "mariadb"])(
    "runs them in the worker as the project's restricted account (%s)",
    async (engine) => {
      const printed = vi.spyOn(console, "log").mockImplementation(() => {});
      const p = await project(engine);
      await deployMysql(p, { engine });
      expect(state.accounts).toHaveLength(1);
      expect(state.accounts[0]).toMatchObject({
        engine,
        projectId: "owned-project",
        phase: "worker",
        database: "library",
        runtimeWorkdir: p.runtimeWorkdir,
        runSql: runAdministratorSql,
        assertOwnedTarget: p.options.assertOwnedTarget,
      });
      expect(state.roles).toEqual([]);
      expect(state.workers).toHaveLength(1);
      expect(state.workers[0]).toMatchObject({
        projectRoot: p.root,
        projectId: "owned-project",
        wire: engine,
        port: 55521,
        credentials: CREDENTIALS,
        programs: KNEX_MYSQL_WORKER_PROGRAMS,
        directories: { knexDirectory: "/sdk/node_modules/knex" },
        applicationName: "rehearsal-knex-worker",
        assertOwnedTarget: p.options.assertOwnedTarget,
      });
      expect(
        state.workers[0].workspace.startsWith(
          join(p.runtimeWorkdir, ".knex-worker-"),
        ),
      ).toBe(true);
      // The engine is inspected before the copy and again before the account opens.
      expect(state.engineChecks).toEqual([
        {
          cwd: p.root,
          projectId: "owned-project",
          runtimeWorkdir: p.runtimeWorkdir,
        },
        {
          cwd: p.root,
          projectId: "owned-project",
          runtimeWorkdir: p.runtimeWorkdir,
        },
      ]);
      // The baseline is checked before the worker runs and again after it.
      expect(state.baselineChecks).toBe(2);
      const lines = printed.mock.calls.map(([line]) => String(line));
      expect(lines).toHaveLength(1);
      const prefix = "Knex isolated worker completion: ";
      expect(lines[0].startsWith(prefix)).toBe(true);
      expect(JSON.parse(lines[0].slice(prefix.length))).toEqual({
        migrationsRun: 2,
        inputBundleSha256: p.binding.bundleSha256,
        toolchainSha256: p.binding.toolchainSha256,
        isolationPolicySha256: p.binding.isolationPolicySha256,
        backendSessionCleanup: "confirmed",
      });
      // Its private copy of the inputs and the install is gone afterwards.
      expect(await readdir(p.runtimeWorkdir)).toEqual([]);
    },
  );

  it("ends a session the worker left open, as the administrator", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const p = await project("mariadb");
    state.sessions = [7, 4294967295];
    await deployMysql(p, { engine: "mariadb" });
    expect(state.ended).toEqual([
      {
        projectId: "owned-project",
        sessionId: 7,
        runSql: runAdministratorSql,
      },
      {
        projectId: "owned-project",
        sessionId: 4294967295,
        runSql: runAdministratorSql,
      },
    ]);
  });

  it("refuses the run when a session it opened is still there", async () => {
    const printed = vi.spyOn(console, "log").mockImplementation(() => {});
    const p = await project("mysql");
    state.sessions = [7];
    state.sessionGone = false;
    const error = await deployMysql(p).catch((failure) => failure);
    expect(error.message).toBe(REFUSED);
    expect(readKnexFailure(error)).toMatchObject({
      primary: { stage: "execution", reason: "guard-refused" },
    });
    expect(printed).not.toHaveBeenCalled();
    expect(await readdir(p.runtimeWorkdir)).toEqual([]);
  });

  it.each([[0], [-7], [1.5], [Number.NaN]])(
    "refuses a session id of %s without asking the server about it",
    async (id) => {
      vi.spyOn(console, "log").mockImplementation(() => {});
      const p = await project("mysql");
      state.sessions = [id];
      await expect(deployMysql(p)).rejects.toThrow(REFUSED);
      expect(state.ended).toEqual([]);
    },
  );

  it("keeps the worker's workspace when its cleanup could not be confirmed", async () => {
    const p = await project("mysql");
    state.workerFailure = new AggregateError(
      [Error("worker container removal is unconfirmed")],
      "Isolated Knex worker execution or cleanup could not be verified; private output is withheld and the data volume is retained.",
    );
    await expect(deployMysql(p)).rejects.toBe(state.workerFailure);
    const kept = await readdir(p.runtimeWorkdir);
    expect(kept).toHaveLength(1);
    expect(kept[0].startsWith(".knex-worker-")).toBe(true);
  });

  it("opens no account when the reviewed files changed after they were bound", async () => {
    const p = await project("mysql");
    await writeFile(
      join(p.directory, "003_unreviewed.cjs"),
      "exports.up=async()=>{};exports.down=async()=>{};\n",
    );
    const error = await deployMysql(p).catch((failure) => failure);
    expect(error.message).toBe(REFUSED);
    expect(readKnexFailure(error)).toMatchObject({
      primary: { stage: "input-copy", reason: "guard-refused" },
    });
    expect(state.accounts).toEqual([]);
    expect(state.workers).toEqual([]);
    expect(await readdir(p.runtimeWorkdir)).toEqual([]);
  });

  it("opens no account when the install is not the one that was bound", async () => {
    const p = await project("mariadb");
    const error = await deployMysql(p, {
      engine: "mariadb",
      binding: { ...p.binding, toolchainSha256: "0".repeat(64) },
    }).catch((failure) => failure);
    expect(error.message).toBe(REFUSED);
    expect(readKnexFailure(error)).toMatchObject({
      primary: { stage: "toolchain", reason: "guard-refused" },
    });
    expect(state.accounts).toEqual([]);
    expect(state.workers).toEqual([]);
    expect(await readdir(p.runtimeWorkdir)).toEqual([]);
  });

  it.each([
    ["an empty name", ""],
    ["a name with a hyphen", "my-library"],
    ["a name starting with a digit", "1library"],
    ["a name with a space", "my library"],
    ["a name with a statement end", "library;"],
    ["a name with a backtick", "lib`rary"],
    ["a name longer than 32 characters", "a".repeat(33)],
    ["a name that is not text", 7],
  ])("refuses a database with %s before any work", async (_, database) => {
    const p = await project("mysql");
    await refusedBeforeAnyWork(deployMysql(p, { database }), p);
  });

  it.each([
    [0],
    [80],
    [1023],
    [65536],
    [-55521],
    [3306.5],
    [Number.NaN],
    [Number.POSITIVE_INFINITY],
    ["55521"],
    [undefined],
  ])("refuses port %s before any work", async (port) => {
    const p = await project("mariadb");
    await refusedBeforeAnyWork(deployMysql(p, { engine: "mariadb", port }), p);
  });

  it("refuses a binding made for the other engine before any work", async () => {
    const p = await project("mysql");
    await refusedBeforeAnyWork(deployMysql(p, { engine: "mariadb" }), p);
  });

  it("refuses a binding made under another isolation policy before any work", async () => {
    const p = await project("mysql");
    await refusedBeforeAnyWork(
      deployMysql(p, {
        binding: { ...p.binding, isolationPolicySha256: "0".repeat(64) },
      }),
      p,
    );
  });

  it("refuses PostgreSQL's binding, tool or engine name before any work", async () => {
    const postgresql = await project("postgresql");
    const p = await project("mysql");
    // A PostgreSQL binding for a MySQL sandbox.
    await refusedBeforeAnyWork(
      deployMysql(p, { binding: postgresql.binding }),
      p,
    );
    // The pg tool's worker programs speak another protocol.
    await refusedBeforeAnyWork(deployMysql(p, { tool: postgresql.tool }), p);
    // An engine this function does not run, even with a binding made for it.
    await refusedBeforeAnyWork(
      deployMysql(p, { engine: "postgresql", binding: postgresql.binding }),
      p,
    );
  });

  it("refuses an engine nothing is qualified for", async () => {
    const p = await project("mysql");
    await expect(deployMysql(p, { engine: "tidb" })).rejects.toThrow(
      "This isolated migration tool is not qualified for the selected database.",
    );
    expect(state.engineChecks).toEqual([]);
    expect(state.accounts).toEqual([]);
  });
});

describe("running reviewed Knex migrations on PostgreSQL", () => {
  const deployPostgresql = (p, overrides = {}) =>
    deployIsolatedMigrations({
      ...p.options,
      databaseUrl: DATABASE_URL,
      runSql: () => "0\n",
      ...overrides,
    });

  it("still runs them in the worker as the project's restricted role", async () => {
    const printed = vi.spyOn(console, "log").mockImplementation(() => {});
    const p = await project("postgresql");
    const sql = [];
    const runSql = (text) => {
      sql.push(text);
      return "0\n";
    };
    state.sessions = [4242];
    await deployPostgresql(p, { runSql });
    expect(state.roles).toHaveLength(1);
    expect(state.roles[0]).toMatchObject({
      projectId: "owned-project",
      runtimeWorkdir: p.runtimeWorkdir,
      database: "postgres",
      runSql,
      assertOwnedTarget: p.options.assertOwnedTarget,
    });
    expect(state.accounts).toEqual([]);
    expect(state.ended).toEqual([]);
    expect(state.workers[0]).toMatchObject({
      wire: "postgresql",
      port: 59422,
      credentials: CREDENTIALS,
      programs: KNEX_WORKER_PROGRAMS,
      directories: { knexDirectory: "/sdk/node_modules/knex" },
      applicationName: "rehearsal-knex-worker",
    });
    // The worker's backend is looked up by its process id and its own role only.
    expect(sql).toEqual([
      `select pg_catalog.count(*)::text from pg_catalog.pg_stat_activity where pid=4242 and usename='${CREDENTIALS.user}';`,
    ]);
    expect(printed).toHaveBeenCalledTimes(1);
    expect(await readdir(p.runtimeWorkdir)).toEqual([]);
  });

  it("refuses the run when the worker's backend is still there, or its id is no process id", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const p = await project("postgresql");
    state.sessions = [4242];
    await expect(deployPostgresql(p, { runSql: () => "1\n" })).rejects.toThrow(
      REFUSED,
    );
    const runSql = vi.fn(() => "0\n");
    state.sessions = [2147483648];
    await expect(deployPostgresql(p, { runSql })).rejects.toThrow(REFUSED);
    expect(runSql).not.toHaveBeenCalled();
  });

  it.each([
    ["text that is no URL", "not a url"],
    ["another protocol", "mysql://root:secret@127.0.0.1:59422/postgres"],
    ["another host", "postgresql://postgres:secret@localhost:59422/postgres"],
    ["no password", "postgresql://postgres@127.0.0.1:59422/postgres"],
    ["no database", "postgresql://postgres:secret@127.0.0.1:59422/"],
    [
      "an unsafe database name",
      "postgresql://postgres:secret@127.0.0.1:59422/my-db",
    ],
    ["a short port", "postgresql://postgres:secret@127.0.0.1:80/postgres"],
    ["no port", "postgresql://postgres:secret@127.0.0.1/postgres"],
  ])("refuses a database URL with %s before any work", async (_, url) => {
    const p = await project("postgresql");
    await refusedBeforeAnyWork(deployPostgresql(p, { databaseUrl: url }), p);
  });

  it("refuses MySQL's binding or tool before any work", async () => {
    const mysql = await project("mysql");
    const p = await project("postgresql");
    await refusedBeforeAnyWork(
      deployPostgresql(p, { binding: mysql.binding }),
      p,
    );
    // The mysql2 tool's worker programs speak another protocol.
    await refusedBeforeAnyWork(deployPostgresql(p, { tool: mysql.tool }), p);
  });

  it("still gives TypeORM its PostgreSQL programs, and refuses its MySQL binding or tool", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const mysql = await project("mysql", "typeorm");
    const p = await project("postgresql", "typeorm");
    state.sessions = [4242];
    await deployPostgresql(p);
    expect(state.workers).toHaveLength(1);
    expect(state.workers[0].programs).toBe(TYPEORM_WORKER_PROGRAMS);
    expect(state.workers[0]).toMatchObject({
      wire: "postgresql",
      directories: {
        typeormDirectory: "/sdk/node_modules/typeorm",
        driverDirectory: "/sdk/node_modules/pg",
      },
      applicationName: "rehearsal-typeorm-worker",
    });
    expect(state.accounts).toEqual([]);
    Object.assign(state, { roles: [], workers: [], engineChecks: [] });
    await refusedBeforeAnyWork(
      deployPostgresql(p, { binding: mysql.binding }),
      p,
    );
    // TypeORM with mysql2 has no worker for PostgreSQL.
    await refusedBeforeAnyWork(deployPostgresql(p, { tool: mysql.tool }), p);
  });
});

describe("running reviewed TypeORM migrations on MySQL or MariaDB", () => {
  const TYPEORM_REFUSED =
    "Reviewed TypeORM source, toolchain, baseline, target or isolation binding changed; native code was refused or success could not be established.";
  /** As the target runs it: inside the configured tool's label. */
  const deployTypeorm = (p, overrides = {}) =>
    withIsolatedToolLabel(p.tool, () => deployMysql(p, overrides));

  it.each([
    ["mysql", "1.1.4", TYPEORM_MYSQL_WORKER_PROGRAMS],
    ["mysql", "0.3.31", TYPEORM_MYSQL_WORKER_PROGRAMS],
    ["mariadb", "1.1.4", TYPEORM_MARIADB_WORKER_PROGRAMS],
    ["mariadb", "0.3.31", TYPEORM_MARIADB_WORKER_PROGRAMS],
  ])(
    "runs them in the worker with the programs for %s, on TypeORM %s",
    async (engine, version, programs) => {
      const printed = vi.spyOn(console, "log").mockImplementation(() => {});
      const p = await project(engine, "typeorm", version);
      expect(p.binding).toMatchObject({
        kind: "typeorm",
        version,
        driver: "mysql2",
        provider: engine,
      });
      await deployTypeorm(p, { engine });
      expect(state.accounts).toHaveLength(1);
      expect(state.accounts[0]).toMatchObject({
        engine,
        projectId: "owned-project",
        phase: "worker",
        database: "library",
        runtimeWorkdir: p.runtimeWorkdir,
        runSql: runAdministratorSql,
        assertOwnedTarget: p.options.assertOwnedTarget,
      });
      expect(state.roles).toEqual([]);
      expect(state.workers).toHaveLength(1);
      expect(state.workers[0].programs).toBe(programs);
      expect(state.workers[0]).toMatchObject({
        projectRoot: p.root,
        projectId: "owned-project",
        wire: engine,
        port: 55521,
        credentials: CREDENTIALS,
        // TypeORM is handed its driver, so both folders are named.
        directories: {
          typeormDirectory: "/sdk/node_modules/typeorm",
          driverDirectory: "/sdk/node_modules/mysql2",
        },
        applicationName: "rehearsal-typeorm-worker",
        assertOwnedTarget: p.options.assertOwnedTarget,
      });
      expect(
        state.workers[0].workspace.startsWith(
          join(p.runtimeWorkdir, ".typeorm-worker-"),
        ),
      ).toBe(true);
      expect(state.engineChecks).toHaveLength(2);
      expect(state.baselineChecks).toBe(2);
      const lines = printed.mock.calls.map(([line]) => String(line));
      expect(lines).toHaveLength(1);
      const prefix = "TypeORM isolated worker completion: ";
      expect(lines[0].startsWith(prefix)).toBe(true);
      expect(JSON.parse(lines[0].slice(prefix.length))).toEqual({
        migrationsRun: 2,
        inputBundleSha256: p.binding.bundleSha256,
        toolchainSha256: p.binding.toolchainSha256,
        isolationPolicySha256: p.binding.isolationPolicySha256,
        backendSessionCleanup: "confirmed",
      });
      expect(await readdir(p.runtimeWorkdir)).toEqual([]);
    },
  );

  it("ends a session the worker left open, and refuses the run when it is still there", async () => {
    const printed = vi.spyOn(console, "log").mockImplementation(() => {});
    const p = await project("mariadb", "typeorm", "0.3.31");
    state.sessions = [7];
    await deployTypeorm(p, { engine: "mariadb" });
    expect(state.ended).toEqual([
      { projectId: "owned-project", sessionId: 7, runSql: runAdministratorSql },
    ]);
    expect(printed).toHaveBeenCalledTimes(1);
    state.sessionGone = false;
    const error = await deployTypeorm(p, { engine: "mariadb" }).catch(
      (failure) => failure,
    );
    expect(error.message).toBe(TYPEORM_REFUSED);
    expect(readKnexFailure(error)).toMatchObject({
      primary: { stage: "execution", reason: "guard-refused" },
    });
    expect(printed).toHaveBeenCalledTimes(1);
    expect(await readdir(p.runtimeWorkdir)).toEqual([]);
  });

  it("refuses another tool's or another database's binding or tool before any work", async () => {
    const knex = await project("mysql");
    const postgresql = await project("postgresql", "typeorm");
    const otherRelease = await project("mysql", "typeorm", "0.3.31");
    const p = await project("mysql", "typeorm");
    const refused = (overrides) =>
      refusedBeforeAnyWork(deployTypeorm(p, overrides), p, TYPEORM_REFUSED);
    // Knex's binding with the TypeORM tool.
    await refused({ binding: knex.binding });
    // A binding made for the other engine, and one made for PostgreSQL.
    await refused({ engine: "mariadb" });
    await refused({ binding: postgresql.binding });
    // TypeORM with pg has no worker for MySQL.
    await refused({ tool: postgresql.tool });
    await refused({
      binding: { ...p.binding, isolationPolicySha256: "0".repeat(64) },
    });
    // A Knex project never runs TypeORM's binding either.
    await refusedBeforeAnyWork(deployMysql(knex, { binding: p.binding }), knex);
    // The other qualified release is not the one installed: its install check refuses.
    const error = await deployTypeorm(p, { tool: otherRelease.tool }).catch(
      (failure) => failure,
    );
    expect(error.message).toBe(
      "Isolated TypeORM requires exact regular project-local TypeORM 0.3.31 and its resolved mysql2 3.25.0 dependency closure; no code, install or fallback was attempted.",
    );
    expect(readKnexFailure(error)).toMatchObject({
      primary: { phase: "preparation", stage: "toolchain" },
    });
    expect(state.accounts).toEqual([]);
    expect(state.workers).toEqual([]);
    expect(await readdir(p.runtimeWorkdir)).toEqual([]);
  });

  it("names TypeORM when the worker reports that a migration failed", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const p = await project("mysql", "typeorm");
    state.workerFailure = Error("worker failed");
    await expect(deployTypeorm(p)).rejects.toBe(state.workerFailure);
    expect(state.accounts).toHaveLength(1);
    expect(await readdir(p.runtimeWorkdir)).toEqual([]);
  });
});
