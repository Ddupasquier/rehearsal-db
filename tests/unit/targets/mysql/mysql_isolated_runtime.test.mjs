import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  phase: null,
  events: [],
  accounts: [],
  reads: [],
  clients: [],
  clientResults: [],
  clientFailure: null,
  administrator: [],
  confirmed: [],
  docker: [],
  engineChecks: [],
  engineFailure: null,
  recovery: null,
  firstStart: () => "first-start",
  retain: () => "retained",
  deploys: [],
  deployed: [],
  deployFailure: null,
  ledger: "",
  ledgerAfterDeploy: null,
  ledgerFailure: null,
  sources: [],
  source: null,
  receipts: [],
  restores: [],
  restoreStream: null,
  toolchains: [],
  inventories: [],
  inventory: [],
  targetFailure: null,
  expected: [],
}));
const CREDENTIALS = vi.hoisted(() => ({
  user: "rehearsal_knex_" + "a".repeat(16),
  password: "b".repeat(64),
  database: "library",
}));

vi.mock(
  "../../../../dist/src/targets/native/knex/knex_mysql_account.mjs",
  async (original) => ({
    ...(await original()),
    // The real account proves the whole binding, then holds one phase around the work.
    withKnexMysqlRestrictedAccount: async (options) => {
      state.accounts.push(options);
      await options.verifyTarget?.();
      const before = state.phase;
      state.phase = options.phase;
      state.events.push(`open:${options.phase}`);
      try {
        return await options.work();
      } finally {
        state.events.push(`close:${options.phase}`);
        state.phase = before;
      }
    },
  }),
);
vi.mock(
  "../../../../dist/src/targets/native/knex/knex_phase_scope.mjs",
  async (original) => ({
    ...(await original()),
    currentKnexSqlCredentials: () => {
      if (!state.phase) throw Error("No restricted phase");
      return CREDENTIALS;
    },
  }),
);
vi.mock(
  "../../../../dist/src/targets/native/knex/knex_mysql_sql.mjs",
  async (original) => ({
    ...(await original()),
    runKnexMysqlAdministratorSql: async (options) => {
      state.administrator.push(options);
      return "administrator-output";
    },
    runKnexMysqlRestrictedSql: async (options) => {
      state.reads.push({
        ...options,
        phase: state.phase,
        target: options.assertOwnedTarget(),
      });
      if (state.ledgerFailure) throw state.ledgerFailure;
      return state.ledger;
    },
    runKnexMysqlRestrictedClient: async (options) => {
      state.clients.push({
        ...options,
        phase: state.phase,
        target: options.assertOwnedTarget(),
      });
      if (state.clientFailure) throw state.clientFailure;
      return (
        state.clientResults.shift() ?? { status: 0, stdout: "", stderr: "" }
      );
    },
  }),
);
vi.mock(
  "../../../../dist/src/targets/native/knex/knex_admin_sql.mjs",
  async (original) => ({
    ...(await original()),
    confirmKnexContainer: (options) => {
      state.confirmed.push(options);
    },
    runKnexDockerCommand: (options) => {
      state.docker.push(options);
      return "docker-output";
    },
  }),
);
vi.mock(
  "../../../../dist/src/targets/native/knex/knex_worker_engine.mjs",
  () => ({
    inspectKnexWorkerEngine: (options) => {
      state.events.push("worker-engine");
      state.engineChecks.push(options);
      if (state.engineFailure) throw state.engineFailure;
    },
  }),
);
vi.mock(
  "../../../../dist/src/targets/native/knex/knex_failure_recovery.mjs",
  async (original) => ({
    ...(await original()),
    createKnexFailureRecovery: (options) => {
      state.recovery = options;
      return {
        assertFirstStartAbsent: state.firstStart,
        retain: state.retain,
      };
    },
  }),
);
vi.mock(
  "../../../../dist/src/targets/native/knex/knex_migration_process.mjs",
  () => ({
    // The real deploy holds the worker phase itself and uses these three callbacks.
    deployIsolatedMysqlMigrations: async (options) => {
      state.events.push("deploy");
      state.deploys.push(options);
      state.deployed.push({
        target: options.assertOwnedTarget(),
        administrator: await options.runAdministratorSql("SELECT 1;"),
      });
      await options.assertExpectedBaseline();
      if (state.deployFailure) throw state.deployFailure;
      if (state.ledgerAfterDeploy !== null)
        state.ledger = state.ledgerAfterDeploy;
    },
  }),
);
vi.mock(
  "../../../../dist/src/runtime/migrations/native/native_migration_source.mjs",
  async (original) => ({
    ...(await original()),
    readConfiguredMigrationSource: async (loaded) => {
      state.events.push("source");
      state.sources.push(loaded);
      return state.source;
    },
  }),
);
vi.mock(
  "../../../../dist/src/runtime/recovery/restore.mjs",
  async (original) => ({
    ...(await original()),
    createCandidateMigrationReceipt: (options) => {
      state.receipts.push(options);
      return {
        candidates: options.currentFiles.slice(
          Object.keys(options.baselineManifest.migrations).length,
        ),
        candidateSha256: "e".repeat(64),
      };
    },
  }),
);
vi.mock(
  "../../../../dist/src/targets/mysql/mysql_restore.mjs",
  async (original) => ({
    ...(await original()),
    // The real restore runs many statements through `query` and one session through `stream`.
    restoreMysqlBaseline: async (options) => {
      state.events.push("restore-rows");
      state.restores.push(options);
      const lines = await options.query("SELECT 1;");
      await options.stream(state.restoreStream);
      return { tables: 3, rows: 9, lines };
    },
  }),
);
vi.mock(
  "../../../../dist/src/runtime/migrations/native/knex/knex_toolchain.mjs",
  async (original) => ({
    ...(await original()),
    inspectKnexToolchain: async (options) => {
      state.toolchains.push(options);
      return { sha256: "f".repeat(64), links: [] };
    },
  }),
);
vi.mock(
  "../../../../dist/src/runtime/migrations/native/knex/knex_history.mjs",
  async (original) => ({
    ...(await original()),
    readKnexMigrationInventory: async (directory) => {
      state.inventories.push(String(directory));
      return { entries: state.inventory };
    },
  }),
);
vi.mock(
  "../../../../dist/src/runtime/migrations/native/typeorm/typeorm_toolchain.mjs",
  async (original) => ({
    ...(await original()),
    inspectTypeormToolchain: async (options) => {
      state.toolchains.push(options);
      return { sha256: "f".repeat(64), links: [] };
    },
  }),
);
vi.mock(
  "../../../../dist/src/runtime/migrations/native/typeorm/typeorm_history.mjs",
  async (original) => ({
    ...(await original()),
    readTypeormMigrationInventory: async (directory) => {
      state.inventories.push(String(directory));
      return { entries: state.inventory };
    },
  }),
);

import { createHash } from "node:crypto";
import { withIsolatedToolLabel } from "../../../../dist/src/runtime/migrations/native/isolated_worker_label.mjs";
import {
  markKnexFailure,
  readKnexFailure,
} from "../../../../dist/src/runtime/migrations/native/knex/knex_failure_diagnostic.mjs";
import { KNEX_MYSQL_LEDGER_SQL } from "../../../../dist/src/runtime/migrations/native/knex/knex_mysql_history.mjs";
import { parseNativeMigrationBinding } from "../../../../dist/src/runtime/migrations/native/native_migration_contract.mjs";
import { TYPEORM_MYSQL_LEDGER_SQL } from "../../../../dist/src/runtime/migrations/native/typeorm/typeorm_mysql_history.mjs";
import { createMysqlIsolatedRuntime } from "../../../../dist/src/targets/mysql/mysql_isolated_runtime.mjs";
import {
  MARIADB_ENGINE,
  MYSQL_ENGINE,
} from "../../../../dist/src/targets/mysql/mysql_server.mjs";

const CONTAINER = "c".repeat(64);
const TOOL = Object.freeze({
  kind: "knex",
  version: "3.3.0",
  driver: "mysql2",
  driverVersion: "3.25.0",
  packageDirectory: "node_modules/knex",
  driverPackageDirectory: "node_modules/mysql2",
});
const entry = (name) => ({
  nativeIdentity: { kind: "knex", name },
  filename: name,
  name,
  fileSha256: "d".repeat(64),
});
const FILES = [
  entry("20260101000000_create_library.cjs"),
  entry("20260102000000_add_isbn.cjs"),
];
/** What the engine's client prints for the ledger query: one tab-separated row a line. */
const ledgerOutput = (...names) =>
  names
    .map(
      (name, index) =>
        `${index + 1}\t${Buffer.from(name).toString("hex").toUpperCase()}\t${index + 1}\t2026-01-0${index + 1} 00:00:00+00\n`,
    )
    .join("");
const binding = (overrides = {}) => {
  const codeFiles = FILES.map(({ filename, fileSha256 }) => ({
    filename,
    fileSha256,
    bytes: 1,
  }));
  return {
    schemaVersion: 1,
    kind: "knex",
    version: "3.3.0",
    driver: "mysql2",
    driverVersion: "3.25.0",
    provider: "mysql",
    bundleSha256: createHash("sha256")
      .update(JSON.stringify(codeFiles))
      .digest("hex"),
    toolchainSha256: "a".repeat(64),
    isolationPolicySha256: "b".repeat(64),
    historicalFileChecksums: "unavailable",
    codeFiles,
    ledger: { table: "knex_migrations" },
    ...overrides,
  };
};
const postgresqlBinding = () =>
  binding({
    driver: "pg",
    driverVersion: "8.23.1",
    provider: "postgresql",
    ledger: { schema: "public", table: "knex_migrations" },
  });
/** A baseline through the first migration. */
const baseline = (overrides = {}) => ({
  generationId: "20261228T100033Z-3d1428e0a6bc",
  migrations: { "20260101000000_create_library.cjs": { sha256: "1" } },
  nativeMigrations: binding(),
  ...overrides,
});
const runCommand = () => {
  throw Error("No command runs in these tests");
};
const loaded = (engine, tool = TOOL) => ({
  projectRoot: "/owned",
  config: {
    runtime: { projectId: "owned-project" },
    [engine.id]: { migrationTool: tool },
  },
  paths: {
    runtimeWorkdir: "/owned/runtime",
    migrationDirectory: "/owned/migrations",
  },
});
const runtime = (engine = MYSQL_ENGINE, tool = TOOL) =>
  createMysqlIsolatedRuntime({
    loaded: loaded(engine, tool),
    engine,
    tool,
    runCommand,
    names: { container: "owned-sandbox", volume: "owned-sandbox-data" },
    database: "library",
    port: 55521,
    assertOwnedTarget: async () => {
      state.events.push("prove-target");
      if (state.targetFailure) throw state.targetFailure;
      return CONTAINER;
    },
    assertExpectedBaseline: async (manifest) => {
      state.expected.push(manifest);
    },
    clientFailure: (step, stderr) =>
      Error(`${step} failed (${stderr.length} bytes withheld)`),
  });
const workerFailure = () =>
  markKnexFailure(
    Error(
      "Isolated Knex worker execution or cleanup could not be verified; private output is withheld and the data volume is retained.",
    ),
    {
      phase: "worker",
      stage: "worker-result-nonzero",
      reason: "execution-unconfirmed",
    },
  );

afterEach(() => {
  Object.assign(state, {
    phase: null,
    events: [],
    accounts: [],
    reads: [],
    clients: [],
    clientResults: [],
    clientFailure: null,
    administrator: [],
    confirmed: [],
    docker: [],
    engineChecks: [],
    engineFailure: null,
    recovery: null,
    deploys: [],
    deployed: [],
    deployFailure: null,
    ledger: "",
    ledgerAfterDeploy: null,
    ledgerFailure: null,
    sources: [],
    source: null,
    receipts: [],
    restores: [],
    restoreStream: null,
    toolchains: [],
    inventories: [],
    inventory: [],
    targetFailure: null,
    expected: [],
  });
});

describe("planning a Knex run on MySQL or MariaDB", () => {
  it("plans from the reviewed source and its binding, without touching the sandbox", async () => {
    state.source = { entries: FILES, binding: binding() };
    const manifest = baseline();
    const receipt = await runtime().plan(manifest);
    expect(receipt).toEqual({
      currentFiles: FILES,
      nativeMigrations: binding(),
      candidates: [FILES[1]],
      candidateSha256: "e".repeat(64),
    });
    expect(state.sources).toEqual([loaded(MYSQL_ENGINE)]);
    expect(state.receipts).toEqual([
      {
        baselineManifest: manifest,
        currentFiles: FILES,
        nativeMigrations: binding(),
      },
    ]);
    expect(state.events).toEqual(["source"]);
    expect(state.accounts).toEqual([]);
  });

  it("checks that the worker can run after the source is read and before anything is confirmed", async () => {
    state.source = { entries: FILES, binding: binding() };
    const receipt = await runtime().prepareMutation(baseline(), (planned) => {
      state.events.push(`confirm:${planned.candidates.length}`);
    });
    expect(receipt.candidates).toEqual([FILES[1]]);
    expect(state.events).toEqual(["source", "worker-engine", "confirm:1"]);
    expect(state.engineChecks).toEqual([
      {
        cwd: "/owned",
        projectId: "owned-project",
        runtimeWorkdir: "/owned/runtime",
      },
    ]);
    // A caller with nothing to confirm still gets the receipt.
    expect((await runtime().prepareMutation(baseline())).candidateSha256).toBe(
      "e".repeat(64),
    );
  });

  it("confirms nothing when the worker's engine or image is not there", async () => {
    state.source = { entries: FILES, binding: binding() };
    state.engineFailure = Error("worker image is unavailable");
    const confirm = vi.fn();
    await expect(
      runtime().prepareMutation(baseline(), confirm),
    ).rejects.toThrow("worker image is unavailable");
    expect(confirm).not.toHaveBeenCalled();
    expect(state.accounts).toEqual([]);
  });

  it.each([
    [MYSQL_ENGINE, "MySQL"],
    [MARIADB_ENGINE, "MariaDB"],
  ])(
    "hands failure recovery the sandbox's own names and engine (%#)",
    (engine, label) => {
      const knex = runtime(engine);
      expect(state.recovery).toMatchObject({
        runtimeWorkdir: "/owned/runtime",
        containerName: "owned-sandbox",
        volumeName: "owned-sandbox-data",
        projectId: "owned-project",
        database: label,
      });
      expect(state.recovery.run(["ps", "--all"])).toBe("docker-output");
      expect(state.docker).toEqual([{ cwd: "/owned", args: ["ps", "--all"] }]);
      expect(knex.assertFirstStartAbsent).toBe(state.firstStart);
      expect(knex.retain).toBe(state.retain);
    },
  );
});

describe("checking Knex's ledger on MySQL or MariaDB", () => {
  it.each([
    [MYSQL_ENGINE, "MySQL"],
    [MARIADB_ENGINE, "MariaDB"],
  ])(
    "reads it as the restricted account inside a verify phase, after the full ownership proof (%#)",
    async (engine, label) => {
      state.ledger = ledgerOutput(FILES[0].name, FILES[1].name);
      const result = await runtime(engine).verify(baseline(), FILES);
      expect(result).toEqual({ appliedCandidateCount: 1 });
      expect(state.events).toEqual([
        "prove-target",
        "open:verify",
        "close:verify",
      ]);
      expect(state.accounts).toHaveLength(1);
      expect(state.accounts[0]).toMatchObject({
        engine: engine.id,
        projectId: "owned-project",
        phase: "verify",
        database: "library",
        runtimeWorkdir: "/owned/runtime",
      });
      expect(state.reads).toHaveLength(1);
      expect(state.reads[0]).toMatchObject({
        runCommand,
        engine: engine.id,
        credentials: CREDENTIALS,
        sql: KNEX_MYSQL_LEDGER_SQL,
        purpose: "sql",
        phase: "verify",
        target: CONTAINER,
      });
      // Inside the phase, every dispatch checks that this exact container still runs.
      expect(state.confirmed).toEqual([
        { cwd: "/owned", containerId: CONTAINER, database: label },
      ]);
      // The server's administrator reads nothing a migration made.
      expect(state.administrator).toEqual([]);
    },
  );

  it("gives the account's own administrator SQL the verified container, and nothing else", async () => {
    state.ledger = ledgerOutput(FILES[0].name);
    await runtime(MARIADB_ENGINE).verify(baseline(), FILES);
    const account = state.accounts[0];
    await expect(account.assertOwnedTarget()).toBe(CONTAINER);
    await expect(account.runSql("SELECT 1;")).resolves.toBe(
      "administrator-output",
    );
    expect(state.administrator).toEqual([
      {
        runCommand,
        containerId: CONTAINER,
        engine: "mariadb",
        sql: "SELECT 1;",
      },
    ]);
  });

  it("counts no candidate applied right after the baseline's own migrations", async () => {
    state.ledger = ledgerOutput(FILES[0].name);
    expect(await runtime().verify(baseline(), FILES)).toEqual({
      appliedCandidateCount: 0,
    });
  });

  it("refuses a ledger that stops short of the baseline", async () => {
    state.ledger = "";
    await expect(runtime().verify(baseline(), FILES)).rejects.toThrow(
      "Knex runtime ledger is missing its baseline prefix.",
    );
    expect(state.events).toEqual([
      "prove-target",
      "open:verify",
      "close:verify",
    ]);
  });

  it("refuses a ledger that lists something other than the reviewed files, in order", async () => {
    state.ledger = ledgerOutput(FILES[1].name, FILES[0].name);
    await expect(runtime().verify(baseline(), FILES)).rejects.toThrow(
      "Knex native history or reviewed code is unavailable, unsafe or divergent",
    );
    state.ledger = ledgerOutput(
      FILES[0].name,
      FILES[1].name,
      "20260103000000_unreviewed.cjs",
    );
    await expect(runtime().verify(baseline(), FILES)).rejects.toThrow(
      "Knex native history or reviewed code is unavailable, unsafe or divergent",
    );
  });

  it.each([
    ["an empty file list", []],
    [
      "a plain SQL file",
      [{ filename: "001.sql", name: "001", fileSha256: "d".repeat(64) }],
    ],
    [
      "another tool's file",
      [
        {
          ...entry("1700000000000-Initial.js"),
          nativeIdentity: { kind: "typeorm", name: "Initial1700000000000" },
        },
      ],
    ],
  ])("refuses %s in place of Knex's own names", async (_, currentFiles) => {
    state.ledger = ledgerOutput(FILES[0].name);
    await expect(runtime().verify(baseline(), currentFiles)).rejects.toThrow(
      currentFiles.length
        ? "Knex native names are required."
        : "Knex native history or reviewed code is unavailable, unsafe or divergent",
    );
  });

  it("withholds what a failed ledger read printed, and keeps where it failed", async () => {
    state.ledgerFailure = markKnexFailure(
      Error(
        "ERROR 1146 (42S02): Table 'library.knex_migrations' doesn't exist",
      ),
      { phase: "verify", stage: "sql", reason: "guard-refused" },
    );
    const error = await runtime()
      .verify(baseline(), FILES)
      .catch((failure) => failure);
    expect(error.message).toBe(
      "Knex native runtime ledger is unavailable; provider output is withheld.",
    );
    expect(readKnexFailure(error)).toMatchObject({
      primary: { phase: "verify", stage: "sql", reason: "guard-refused" },
    });
  });

  it.each([
    ["text that is not rows", "Warning: something else\n"],
    ["a row cut short", "1\t61\t1\n"],
    [
      "rows without their last newline",
      "1\t612E636A73\t1\t2026-01-01 00:00:00+00",
    ],
  ])("withholds %s the same way", async (_, output) => {
    state.ledger = output;
    await expect(runtime().verify(baseline(), FILES)).rejects.toThrow(
      "Knex native runtime ledger is unavailable; provider output is withheld.",
    );
  });

  it("keeps a lost transport what it is", async () => {
    state.ledgerFailure = new AggregateError(
      [Error("docker exec ended")],
      "The MySQL command could not be confirmed.",
    );
    await expect(runtime().verify(baseline(), FILES)).rejects.toBe(
      state.ledgerFailure,
    );
  });

  it("opens no phase and dispatches nothing when the ownership proof fails", async () => {
    state.targetFailure = Error(
      "Native MySQL execution requires the exact running owned container, image, loopback port and data-volume binding; no fallback was attempted.",
    );
    await expect(runtime().verify(baseline(), FILES)).rejects.toBe(
      state.targetFailure,
    );
    expect(state.events).toEqual(["prove-target"]);
    expect(state.reads).toEqual([]);
    const account = state.accounts[0];
    expect(() => account.assertOwnedTarget()).toThrow(
      "Knex target ownership is unverified; no SQL was dispatched.",
    );
    await expect(account.runSql("SELECT 1;")).rejects.toThrow(
      "Knex target ownership is unverified; no SQL was dispatched.",
    );
    expect(state.confirmed).toEqual([]);
    expect(state.administrator).toEqual([]);
  });

  it("forgets an earlier proof as soon as a later one starts", async () => {
    state.ledger = ledgerOutput(FILES[0].name);
    const knex = runtime();
    await knex.verify(baseline(), FILES);
    expect(state.accounts[0].assertOwnedTarget()).toBe(CONTAINER);
    state.targetFailure = Error("the container was replaced");
    await expect(knex.verify(baseline(), FILES)).rejects.toThrow(
      "the container was replaced",
    );
    for (const account of state.accounts)
      expect(() => account.assertOwnedTarget()).toThrow(
        "Knex target ownership is unverified; no SQL was dispatched.",
      );
    expect(state.reads).toHaveLength(1);
  });
});

describe("replaying a baseline's own Knex migrations", () => {
  const DIRECTORY = "/owned/runtime/baseline-migrations";

  it("runs them in the worker with the baseline's binding, then checks the ledger in its own phase", async () => {
    state.inventory = [FILES[0]];
    state.ledgerAfterDeploy = ledgerOutput(FILES[0].name);
    const manifest = baseline();
    await runtime().replayBaseline(manifest, DIRECTORY);
    expect(state.toolchains).toEqual([{ projectRoot: "/owned", tool: TOOL }]);
    expect(state.inventories).toEqual([`file://${DIRECTORY}/`]);
    expect(state.deploys).toHaveLength(1);
    expect(state.deploys[0]).toMatchObject({
      projectRoot: "/owned",
      tool: TOOL,
      engine: "mysql",
      database: "library",
      port: 55521,
      directory: DIRECTORY,
      runtimeWorkdir: "/owned/runtime",
      projectId: "owned-project",
      entries: [FILES[0]],
      // The install is inspected now; everything else is what the baseline recorded.
      binding: {
        ...parseNativeMigrationBinding(binding()),
        toolchainSha256: "f".repeat(64),
      },
    });
    // The deploy proves the target first, and the ledger check proves it again.
    expect(state.events).toEqual([
      "prove-target",
      "deploy",
      "prove-target",
      "open:verify",
      "close:verify",
    ]);
    expect(state.deployed).toEqual([
      { target: CONTAINER, administrator: "administrator-output" },
    ]);
    expect(state.administrator).toEqual([
      { runCommand, containerId: CONTAINER, engine: "mysql", sql: "SELECT 1;" },
    ]);
    expect(state.expected).toEqual([manifest]);
    expect(state.reads[0]).toMatchObject({ phase: "verify" });
  });

  it.each([
    ["the other engine", () => binding({ provider: "mariadb" })],
    ["PostgreSQL", postgresqlBinding],
  ])(
    "refuses a baseline made for %s before anything is inspected or run",
    async (_, made) => {
      await expect(
        runtime().replayBaseline(
          baseline({ nativeMigrations: made() }),
          DIRECTORY,
        ),
      ).rejects.toThrow("Knex baseline binding is required.");
      expect(state.toolchains).toEqual([]);
      expect(state.inventories).toEqual([]);
      expect(state.events).toEqual([]);
    },
  );

  it("refuses a baseline with no usable binding at all", async () => {
    await expect(
      runtime().replayBaseline(baseline({ nativeMigrations: null }), DIRECTORY),
    ).rejects.toThrow();
    expect(state.events).toEqual([]);
  });

  it("names a baseline migration the worker saw fail, and checks no ledger", async () => {
    state.inventory = [FILES[0]];
    state.deployFailure = workerFailure();
    const error = await runtime()
      .replayBaseline(baseline(), DIRECTORY)
      .catch((failure) => failure);
    expect(error.message).toBe(
      "The baseline native migration failed (Knex migrate, exit 1). SQL, credentials and provider output are withheld.",
    );
    expect(readKnexFailure(error)).toMatchObject({
      primary: { stage: "worker-result-nonzero" },
      cleanup: null,
    });
    expect(state.events).toEqual(["prove-target", "deploy"]);
    expect(state.reads).toEqual([]);
  });

  it("keeps an unconfirmed account cleanup what it is, not a plain migration failure", async () => {
    state.inventory = [FILES[0]];
    state.deployFailure = markKnexFailure(
      new AggregateError(
        [workerFailure()],
        "Knex restricted-account cleanup is unconfirmed; the data volume and recovery state are retained.",
      ),
      { phase: "worker", stage: "cleanup", reason: "cleanup-unconfirmed" },
    );
    await expect(runtime().replayBaseline(baseline(), DIRECTORY)).rejects.toBe(
      state.deployFailure,
    );
    expect(state.reads).toEqual([]);
  });

  it("runs nothing when the ownership proof fails", async () => {
    state.inventory = [FILES[0]];
    state.targetFailure = Error("Native MySQL resources are unconfirmed.");
    await expect(runtime().replayBaseline(baseline(), DIRECTORY)).rejects.toBe(
      state.targetFailure,
    );
    expect(state.deploys).toEqual([]);
    expect(state.events).toEqual(["prove-target"]);
  });
});

describe("loading a baseline's rows as the restricted account", () => {
  const PLAN = { tables: [] };
  const records = (async function* () {})();

  it("runs the whole restore in one restore phase, through the phase's own client", async () => {
    state.restoreStream = (async function* () {
      yield "INSERT INTO `books` VALUES (1);\n";
    })();
    state.clientResults = [
      { status: 0, stdout: "books\t3\nauthors\t2\n", stderr: "" },
      { status: 0, stdout: "", stderr: "" },
    ];
    const result = await runtime(MARIADB_ENGINE).restoreRows({
      plan: PLAN,
      records,
    });
    expect(result).toEqual({
      tables: 3,
      rows: 9,
      lines: ["books\t3", "authors\t2"],
    });
    expect(state.events).toEqual([
      "prove-target",
      "open:restore",
      "restore-rows",
      "close:restore",
    ]);
    expect(state.accounts[0]).toMatchObject({
      engine: "mariadb",
      phase: "restore",
      database: "library",
    });
    expect(state.restores[0]).toMatchObject({
      database: "library",
      plan: PLAN,
      engine: "mariadb",
      records,
    });
    expect(state.clients).toHaveLength(2);
    expect(state.clients[0]).toMatchObject({
      runCommand,
      engine: "mariadb",
      credentials: CREDENTIALS,
      sql: "SELECT 1;",
      purpose: "sql",
      phase: "restore",
      target: CONTAINER,
    });
    expect(state.clients[1]).toMatchObject({
      credentials: CREDENTIALS,
      sql: state.restoreStream,
      purpose: "restore",
      phase: "restore",
      target: CONTAINER,
    });
    expect(state.administrator).toEqual([]);
  });

  it("keeps a statement's output as it is when it does not end with a newline", async () => {
    state.clientResults = [{ status: 0, stdout: "0", stderr: "" }];
    const result = await runtime().restoreRows({ plan: PLAN, records });
    expect(result.lines).toEqual(["0"]);
  });

  it.each([
    ["a statement", 0, "query"],
    ["the row stream", 1, "baseline restore"],
  ])(
    "reports a failed client for %s by its step, never by its text",
    async (_, failing, step) => {
      const stderr = "ERROR 1062 (23000) at line 3: Duplicate entry 'private'";
      state.clientResults = [0, 1].map((index) =>
        index === failing
          ? { status: 1, stdout: "", stderr }
          : { status: 0, stdout: "", stderr: "" },
      );
      const error = await runtime()
        .restoreRows({ plan: PLAN, records })
        .catch((failure) => failure);
      expect(error.message).toBe(
        `${step} failed (${stderr.length} bytes withheld)`,
      );
      expect(state.events.at(-1)).toBe("close:restore");
    },
  );

  it("says so when the rows take longer than one phase may last", async () => {
    state.clientFailure = markKnexFailure(
      Error("Restricted Knex phase deadline expired; dispatch is refused."),
      { phase: "restore", stage: "sql", reason: "deadline" },
    );
    const error = await runtime()
      .restoreRows({ plan: PLAN, records })
      .catch((failure) => failure);
    expect(error.message).toBe(
      "Restoring the baseline's rows as the restricted Knex account took longer than the 120 seconds one phase may last. Nothing was removed; a baseline with fewer rows restores in time.",
    );
    expect(readKnexFailure(error)).toMatchObject({
      primary: { phase: "restore", stage: "sql", reason: "deadline" },
    });
  });

  it("keeps any other failure, and an unconfirmed cleanup after a deadline, what they are", async () => {
    state.clientFailure = markKnexFailure(Error("the target changed"), {
      phase: "restore",
      stage: "sql",
      reason: "guard-refused",
    });
    await expect(runtime().restoreRows({ plan: PLAN, records })).rejects.toBe(
      state.clientFailure,
    );
    state.clientFailure = new AggregateError(
      [
        markKnexFailure(Error("deadline"), {
          phase: "restore",
          stage: "sql",
          reason: "deadline",
        }),
      ],
      "Knex restricted-account cleanup is unconfirmed; the data volume and recovery state are retained.",
    );
    await expect(runtime().restoreRows({ plan: PLAN, records })).rejects.toBe(
      state.clientFailure,
    );
  });

  it("starts no restore when the ownership proof fails", async () => {
    state.targetFailure = Error("Native MySQL resources are unconfirmed.");
    await expect(runtime().restoreRows({ plan: PLAN, records })).rejects.toBe(
      state.targetFailure,
    );
    expect(state.restores).toEqual([]);
    expect(state.clients).toEqual([]);
  });
});

describe("applying confirmed Knex candidates", () => {
  const receipt = (overrides = {}) => ({
    currentFiles: FILES,
    nativeMigrations: binding(),
    candidates: [FILES[1]],
    candidateSha256: "e".repeat(64),
    ...overrides,
  });

  it("starts no project code when the ledger already lists every candidate", async () => {
    expect(await runtime().apply(baseline(), receipt(), 1)).toBe(0);
    expect(
      await runtime().apply(baseline(), receipt({ candidates: [] }), 0),
    ).toBe(0);
    expect(state.events).toEqual([]);
    expect(state.deploys).toEqual([]);
    expect(state.accounts).toEqual([]);
  });

  it("runs the pending candidates from the project's folder, then proves the ledger lists them all", async () => {
    state.ledgerAfterDeploy = ledgerOutput(FILES[0].name, FILES[1].name);
    const manifest = baseline();
    expect(await runtime(MARIADB_ENGINE).apply(manifest, receipt(), 0)).toBe(1);
    expect(state.deploys).toHaveLength(1);
    expect(state.deploys[0]).toMatchObject({
      projectRoot: "/owned",
      tool: TOOL,
      engine: "mariadb",
      database: "library",
      port: 55521,
      directory: "/owned/migrations",
      runtimeWorkdir: "/owned/runtime",
      projectId: "owned-project",
      entries: FILES,
      binding: parseNativeMigrationBinding(binding()),
    });
    expect(state.events).toEqual([
      "prove-target",
      "deploy",
      "prove-target",
      "open:verify",
      "close:verify",
    ]);
    expect(state.expected).toEqual([manifest]);
    expect(state.toolchains).toEqual([]);
  });

  it.each([
    [MYSQL_ENGINE, "MySQL"],
    [MARIADB_ENGINE, "MariaDB"],
  ])(
    "refuses a ledger that lists fewer than were confirmed after the run (%#)",
    async (engine, label) => {
      state.ledgerAfterDeploy = ledgerOutput(FILES[0].name);
      await expect(
        runtime(engine).apply(baseline(), receipt(), 0),
      ).rejects.toThrow(
        `Applied ${label} migration history does not match the confirmed candidates.`,
      );
      expect(state.events).toContain("deploy");
    },
  );

  it.each([[-1], [2], [0.5], [Number.NaN], ["1"], [undefined]])(
    "refuses an applied count of %s before anything runs",
    async (applied) => {
      await expect(
        runtime().apply(baseline(), receipt(), applied),
      ).rejects.toThrow(
        "Applied MySQL migration history does not match the confirmed candidates.",
      );
      expect(state.events).toEqual([]);
    },
  );

  it("refuses candidates that are not Knex's own before any proof or deploy", async () => {
    await expect(
      runtime().apply(
        baseline(),
        receipt({
          currentFiles: [
            FILES[0],
            { filename: "002.sql", name: "002", fileSha256: "d".repeat(64) },
          ],
        }),
        0,
      ),
    ).rejects.toThrow("Knex native names are required.");
    expect(state.events).toEqual([]);
  });

  it("refuses a receipt whose binding is not a native one", async () => {
    await expect(
      runtime().apply(baseline(), receipt({ nativeMigrations: null }), 0),
    ).rejects.toThrow();
    expect(state.events).toEqual([]);
  });

  it("names a candidate migration the worker saw fail, and checks no ledger", async () => {
    state.deployFailure = workerFailure();
    const error = await runtime()
      .apply(baseline(), receipt(), 0)
      .catch((failure) => failure);
    expect(error.message).toBe(
      "The confirmed candidate native migration failed (Knex migrate, exit 1). SQL, credentials and provider output are withheld.",
    );
    expect(readKnexFailure(error)).toMatchObject({
      primary: { stage: "worker-result-nonzero" },
      cleanup: null,
    });
    expect(state.events).toEqual(["prove-target", "deploy"]);
  });

  it("keeps any other worker failure what it is", async () => {
    state.deployFailure = markKnexFailure(
      Error(
        "Reviewed Knex source, toolchain, baseline, target or isolation binding changed; native code was refused or success could not be established.",
      ),
      { phase: "worker", stage: "input-binding", reason: "guard-refused" },
    );
    await expect(runtime().apply(baseline(), receipt(), 0)).rejects.toBe(
      state.deployFailure,
    );
  });
});

describe("TypeORM through the same runtime on MySQL or MariaDB", () => {
  const TYPEORM = Object.freeze({
    kind: "typeorm",
    version: "1.1.4",
    driver: "mysql2",
    driverVersion: "3.25.0",
    packageDirectory: "node_modules/typeorm",
    driverPackageDirectory: "node_modules/mysql2",
  });
  const compiled = (name) => ({
    nativeIdentity: { kind: "typeorm", name },
    filename: name,
    name,
    fileSha256: "d".repeat(64),
  });
  const COMPILED = [
    compiled("1767225600000-CreateLibrary.js"),
    compiled("1767312000000-AddIsbn.js"),
  ];
  const CLASSES = ["CreateLibrary1767225600000", "AddIsbn1767312000000"];
  /** What the engine's client prints for TypeORM's ledger query. */
  const printed = (...names) =>
    names
      .map(
        (name, index) =>
          `${index + 1}\t${name.slice(-13)}\t${Buffer.from(name).toString("hex").toUpperCase()}\n`,
      )
      .join("");
  const typeormBinding = (overrides = {}) => {
    const codeFiles = COMPILED.map(({ filename, fileSha256 }) => ({
      filename,
      fileSha256,
      bytes: 1,
    }));
    return {
      schemaVersion: 1,
      kind: "typeorm",
      version: "1.1.4",
      driver: "mysql2",
      driverVersion: "3.25.0",
      provider: "mysql",
      bundleSha256: createHash("sha256")
        .update(JSON.stringify(codeFiles))
        .digest("hex"),
      toolchainSha256: "a".repeat(64),
      isolationPolicySha256: "b".repeat(64),
      historicalFileChecksums: "unavailable",
      codeFiles,
      ledger: { table: "migrations" },
      ...overrides,
    };
  };
  /** A baseline through the first compiled migration. */
  const made = (overrides = {}) => ({
    generationId: "20261228T112200Z-5987c1b69e6e",
    migrations: { "1767225600000-CreateLibrary.js": { sha256: "1" } },
    nativeMigrations: typeormBinding(),
    ...overrides,
  });
  const typeorm = (engine = MYSQL_ENGINE) => runtime(engine, TYPEORM);
  const DIRECTORY = "/owned/runtime/baseline-migrations";

  it("names each tool and the tables it keeps for itself", () => {
    for (const engine of [MYSQL_ENGINE, MARIADB_ENGINE]) {
      expect(typeorm(engine)).toMatchObject({
        label: "TypeORM",
        ledgerTables: ["migrations"],
      });
      expect(runtime(engine)).toMatchObject({
        label: "Knex",
        ledgerTables: ["knex_migrations", "knex_migrations_lock"],
      });
    }
  });

  it.each([
    [MYSQL_ENGINE, "MySQL"],
    [MARIADB_ENGINE, "MariaDB"],
  ])(
    "reads TypeORM's ledger with its own query, as the restricted account (%#)",
    async (engine, label) => {
      state.ledger = printed(...CLASSES);
      expect(await typeorm(engine).verify(made(), COMPILED)).toEqual({
        appliedCandidateCount: 1,
      });
      expect(state.events).toEqual([
        "prove-target",
        "open:verify",
        "close:verify",
      ]);
      expect(state.reads).toHaveLength(1);
      expect(state.reads[0]).toMatchObject({
        runCommand,
        engine: engine.id,
        credentials: CREDENTIALS,
        sql: TYPEORM_MYSQL_LEDGER_SQL,
        purpose: "sql",
        phase: "verify",
        target: CONTAINER,
      });
      expect(state.confirmed).toEqual([
        { cwd: "/owned", containerId: CONTAINER, database: label },
      ]);
      // The server's administrator reads nothing a migration made.
      expect(state.administrator).toEqual([]);
      state.ledger = printed(CLASSES[0]);
      expect(await typeorm(engine).verify(made(), COMPILED)).toEqual({
        appliedCandidateCount: 0,
      });
    },
  );

  it("refuses a ledger that is short, out of order or not TypeORM's rows", async () => {
    state.ledger = "";
    await expect(typeorm().verify(made(), COMPILED)).rejects.toThrow(
      "TypeORM runtime ledger is missing its baseline prefix.",
    );
    for (const ledger of [
      printed(CLASSES[1], CLASSES[0]),
      printed(...CLASSES, "Unreviewed1767398400000"),
      // A recorded name whose timestamp is another file's.
      printed("CreateLibrary1767312000000"),
    ]) {
      state.ledger = ledger;
      await expect(typeorm().verify(made(), COMPILED)).rejects.toThrow(
        "TypeORM native history or compiled migration files are unavailable, unsafe or divergent",
      );
    }
    for (const ledger of [
      // Knex's four columns, PostgreSQL's JSON and a row without its newline.
      ledgerOutput(FILES[0].name),
      JSON.stringify([{ id: 1, timestamp: "1767225600000", name: CLASSES[0] }]),
      printed(CLASSES[0]).slice(0, -1),
      "Warning: something else\n",
    ]) {
      state.ledger = ledger;
      await expect(typeorm().verify(made(), COMPILED)).rejects.toThrow(
        "TypeORM native runtime ledger is unavailable; provider output is withheld.",
      );
    }
  });

  it("refuses another tool's files in place of TypeORM's own names, and the reverse", async () => {
    state.ledger = printed(CLASSES[0]);
    await expect(typeorm().verify(made(), FILES)).rejects.toThrow(
      "TypeORM native names are required.",
    );
    await expect(
      typeorm().verify(made(), [
        { filename: "001.sql", name: "001", fileSha256: "d".repeat(64) },
      ]),
    ).rejects.toThrow("TypeORM native names are required.");
    state.ledger = ledgerOutput(FILES[0].name);
    await expect(runtime().verify(baseline(), COMPILED)).rejects.toThrow(
      "Knex native names are required.",
    );
  });

  it("withholds a failed ledger read, and names TypeORM when ownership is unproven", async () => {
    state.ledgerFailure = markKnexFailure(
      Error("ERROR 1146 (42S02): Table 'library.migrations' doesn't exist"),
      { phase: "verify", stage: "sql", reason: "guard-refused" },
    );
    const error = await typeorm()
      .verify(made(), COMPILED)
      .catch((failure) => failure);
    expect(error.message).toBe(
      "TypeORM native runtime ledger is unavailable; provider output is withheld.",
    );
    expect(readKnexFailure(error)).toMatchObject({
      primary: { phase: "verify", stage: "sql", reason: "guard-refused" },
    });
    state.ledgerFailure = null;
    state.targetFailure = Error("Native MySQL resources are unconfirmed.");
    await expect(typeorm().verify(made(), COMPILED)).rejects.toBe(
      state.targetFailure,
    );
    expect(() => state.accounts.at(-1).assertOwnedTarget()).toThrow(
      "TypeORM target ownership is unverified; no SQL was dispatched.",
    );
  });

  it.each([
    [MYSQL_ENGINE, "mysql"],
    [MARIADB_ENGINE, "mariadb"],
  ])(
    "replays a baseline's compiled migrations in the worker with TypeORM's own install (%#)",
    async (engine, provider) => {
      state.inventory = [COMPILED[0]];
      state.ledgerAfterDeploy = printed(CLASSES[0]);
      const manifest = made({
        nativeMigrations: typeormBinding({ provider }),
      });
      await typeorm(engine).replayBaseline(manifest, DIRECTORY);
      // TypeORM's install is inspected, never Knex's.
      expect(state.toolchains).toEqual([
        { projectRoot: "/owned", tool: TYPEORM },
      ]);
      expect(state.inventories).toEqual([`file://${DIRECTORY}/`]);
      expect(state.deploys).toHaveLength(1);
      expect(state.deploys[0]).toMatchObject({
        projectRoot: "/owned",
        tool: TYPEORM,
        engine: provider,
        database: "library",
        port: 55521,
        directory: DIRECTORY,
        runtimeWorkdir: "/owned/runtime",
        projectId: "owned-project",
        entries: [COMPILED[0]],
        binding: {
          ...parseNativeMigrationBinding(typeormBinding({ provider })),
          toolchainSha256: "f".repeat(64),
        },
      });
      expect(state.events).toEqual([
        "prove-target",
        "deploy",
        "prove-target",
        "open:verify",
        "close:verify",
      ]);
      expect(state.expected).toEqual([manifest]);
      expect(state.reads[0]).toMatchObject({
        sql: TYPEORM_MYSQL_LEDGER_SQL,
        phase: "verify",
      });
    },
  );

  it.each([
    ["Knex", () => binding()],
    ["the other engine", () => typeormBinding({ provider: "mariadb" })],
    [
      "PostgreSQL",
      () =>
        typeormBinding({
          driver: "pg",
          driverVersion: "8.23.1",
          provider: "postgresql",
          ledger: { schema: "public", table: "migrations" },
        }),
    ],
  ])(
    "refuses a baseline made for %s before anything is inspected or run",
    async (_, binding) => {
      await expect(
        typeorm().replayBaseline(
          made({ nativeMigrations: binding() }),
          DIRECTORY,
        ),
      ).rejects.toThrow("TypeORM baseline binding is required.");
      expect(state.toolchains).toEqual([]);
      expect(state.inventories).toEqual([]);
      expect(state.events).toEqual([]);
    },
  );

  it("is refused by a Knex runtime, which runs only Knex's baselines", async () => {
    await expect(runtime().replayBaseline(made(), DIRECTORY)).rejects.toThrow(
      "Knex baseline binding is required.",
    );
    expect(state.events).toEqual([]);
  });

  it("runs the pending candidates and proves TypeORM's ledger lists them all", async () => {
    const receipt = {
      currentFiles: COMPILED,
      nativeMigrations: typeormBinding({ provider: "mariadb" }),
      candidates: [COMPILED[1]],
      candidateSha256: "e".repeat(64),
    };
    expect(await typeorm(MARIADB_ENGINE).apply(made(), receipt, 1)).toBe(0);
    expect(state.events).toEqual([]);
    state.ledgerAfterDeploy = printed(...CLASSES);
    expect(await typeorm(MARIADB_ENGINE).apply(made(), receipt, 0)).toBe(1);
    expect(state.deploys).toHaveLength(1);
    expect(state.deploys[0]).toMatchObject({
      tool: TYPEORM,
      engine: "mariadb",
      directory: "/owned/migrations",
      entries: COMPILED,
      binding: parseNativeMigrationBinding(
        typeormBinding({ provider: "mariadb" }),
      ),
    });
    expect(state.toolchains).toEqual([]);
    state.ledgerAfterDeploy = printed(CLASSES[0]);
    await expect(
      typeorm(MARIADB_ENGINE).apply(made(), receipt, 0),
    ).rejects.toThrow(
      "Applied MariaDB migration history does not match the confirmed candidates.",
    );
    await expect(
      typeorm().apply(made(), { ...receipt, currentFiles: FILES }, 0),
    ).rejects.toThrow("TypeORM native names are required.");
  });

  it("names a failed migration by TypeORM's command when the target names the tool", async () => {
    const receipt = {
      currentFiles: COMPILED,
      nativeMigrations: typeormBinding(),
      candidates: [COMPILED[1]],
      candidateSha256: "e".repeat(64),
    };
    state.deployFailure = workerFailure();
    const candidate = await withIsolatedToolLabel(TYPEORM, () =>
      typeorm()
        .apply(made(), receipt, 0)
        .catch((failure) => failure),
    );
    expect(candidate.message).toBe(
      "The confirmed candidate native migration failed (TypeORM migration:run, exit 1). SQL, credentials and provider output are withheld.",
    );
    expect(readKnexFailure(candidate)).toMatchObject({
      primary: { stage: "worker-result-nonzero" },
      cleanup: null,
    });
    state.inventory = [COMPILED[0]];
    const replayed = await withIsolatedToolLabel(TYPEORM, () =>
      typeorm()
        .replayBaseline(made(), DIRECTORY)
        .catch((failure) => failure),
    );
    expect(replayed.message).toBe(
      "The baseline native migration failed (TypeORM migration:run, exit 1). SQL, credentials and provider output are withheld.",
    );
    expect(state.reads).toEqual([]);
  });

  it("says which account ran out of time restoring the baseline's rows", async () => {
    state.clientFailure = markKnexFailure(
      Error("Restricted Knex phase deadline expired; dispatch is refused."),
      { phase: "restore", stage: "sql", reason: "deadline" },
    );
    const error = await typeorm()
      .restoreRows({ plan: { tables: [] }, records: (async function* () {})() })
      .catch((failure) => failure);
    expect(error.message).toBe(
      "Restoring the baseline's rows as the restricted TypeORM account took longer than the 120 seconds one phase may last. Nothing was removed; a baseline with fewer rows restores in time.",
    );
    expect(state.accounts[0]).toMatchObject({
      engine: "mysql",
      phase: "restore",
      database: "library",
    });
  });
});
