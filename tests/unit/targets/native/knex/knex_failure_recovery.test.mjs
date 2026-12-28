import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ fail: false, written: [] }));
vi.mock("node:fs/promises", () => ({
  writeFile: async (path, bytes, options) => {
    state.written.push({ path, bytes, options });
    if (state.fail) throw Error("PRIVATE_DISK_FAILURE");
  },
}));
import {
  retainKnexResetFailure,
  assertKnexFirstStartResourcesAbsent,
  createKnexFailureRecovery,
  stopKnexPostgresqlShell,
} from "../../../../../dist/src/targets/native/knex/knex_failure_recovery.mjs";
import {
  runWithOperationCancellation,
  throwIfOperationCancelled,
} from "../../../../../dist/src/shared/cancellation.mjs";
afterEach(() => {
  state.fail = false;
  state.written = [];
});
const options = {
  runtimeWorkdir: "/owned/private/runtime",
  baselineGenerationId: "owned-generation",
  migrationTool: undefined,
};
it("attempts exact owned stop even when failure receipt write fails, preserving the original recovery fault", async () => {
  state.fail = true;
  let stops = 0,
    error;
  try {
    await retainKnexResetFailure({
      ...options,
      stopOwnedContainer: () => {
        stops++;
      },
    });
  } catch (e) {
    error = e;
  }
  expect(stops).toBe(1);
  expect(error).toBeInstanceOf(AggregateError);
  expect(error.errors).toHaveLength(1);
  expect(String(error.errors[0])).toMatch(/receipt could not be written/);
  expect(String(error.errors[0])).not.toContain("PRIVATE_DISK_FAILURE");
});
it("reports both write and stop failures without data removal or raw callback errors", async () => {
  state.fail = true;
  let error;
  try {
    await retainKnexResetFailure({
      ...options,
      stopOwnedContainer: () => {
        throw Error("PRIVATE_ENGINE_FAILURE");
      },
    });
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(AggregateError);
  expect(error.errors).toHaveLength(2);
  expect(error.errors.map(String).join(" ")).not.toContain("PRIVATE_");
  expect(state.written[0].options).toEqual({ mode: 0o600, flag: "wx" });
});
it("shields only owned recording/stop from operation cancellation and still returns cancellation to its caller", async () => {
  const signals = new EventEmitter();
  let stops = 0;
  await expect(
    runWithOperationCancellation({
      input: null,
      signalTarget: signals,
      task: async () => {
        signals.emit("SIGINT");
        await retainKnexResetFailure({
          ...options,
          stopOwnedContainer: () => {
            throwIfOperationCancelled();
            stops++;
          },
        });
      },
    }),
  ).rejects.toThrow();
  expect(stops).toBe(1);
  expect(state.written).toHaveLength(1);
});
it("missing marker allows only positively absent resources; retained volumes, shells and unknown metadata cannot auto-reset", () => {
  const names = {
    containerName: "owned-postgresql",
    volumeName: "owned-postgresql-data",
    endpoint: "unix:///owned/socket",
  };
  expect(() =>
    assertKnexFirstStartResourcesAbsent({ ...names, run: () => "" }),
  ).not.toThrow();
  for (const [containers, volumes] of [
    ["a".repeat(64) + "\towned-postgresql", ""],
    ["", "owned-postgresql-data"],
    ["unclassified", ""],
    ["", "invalid/private"],
  ])
    expect(() =>
      assertKnexFirstStartResourcesAbsent({
        ...names,
        run: (args) => (args[2] === "ps" ? containers : volumes),
      }),
    ).toThrow(/Data was preserved/);
  expect(() =>
    assertKnexFirstStartResourcesAbsent({
      ...names,
      run: () => {
        throw Error("PRIVATE_ENGINE_FAILURE");
      },
    }),
  ).toThrow(/Data was preserved/);
});

const receipt = (extra = {}) => ({
  schemaVersion: 1,
  state: "failed_or_interrupted",
  baselineGenerationId: "owned-generation",
  ...extra,
  recovery: "retained-volume-review-required",
});
it("records the candidates a failed migrate was running, and none for a failed reset", async () => {
  const candidateSha256 = "c".repeat(64);
  const migrationTool = { kind: "knex", provider: "mysql" };
  await retainKnexResetFailure({ ...options, stopOwnedContainer: () => {} });
  await retainKnexResetFailure({
    ...options,
    candidateSha256,
    migrationTool,
    stopOwnedContainer: () => {},
  });
  expect(state.written.map(({ path }) => path)).toEqual([
    "/owned/private/runtime/native-migration-failure.json",
    "/owned/private/runtime/native-migration-failure.json",
  ]);
  // The key order is the one a failed PostgreSQL migrate writes.
  expect(state.written.map(({ bytes }) => bytes)).toEqual([
    `${JSON.stringify(receipt())}\n`,
    `${JSON.stringify(receipt({ candidateSha256, migrationTool }))}\n`,
  ]);
});
it.each([
  [undefined, "PostgreSQL"],
  ["MySQL", "MySQL"],
  ["MariaDB", "MariaDB"],
])(
  "names the database whose shutdown is unconfirmed (%s)",
  async (database, label) => {
    const named = database ? { database } : {};
    const error = await retainKnexResetFailure({
      ...options,
      ...named,
      stopOwnedContainer: () => {
        throw Error("PRIVATE_ENGINE_FAILURE");
      },
    }).catch((caught) => caught);
    expect(error).toBeInstanceOf(AggregateError);
    expect(error.errors.map(({ message }) => message)).toEqual([
      `Owned ${label} shell shutdown is unconfirmed; its data and worker evidence remain retained.`,
    ]);
    for (const run of [
      () => "unclassified",
      () => {
        throw Error("PRIVATE_ENGINE_FAILURE");
      },
    ])
      expect(() =>
        stopKnexPostgresqlShell({
          containerName: "owned-database",
          projectId: "owned",
          endpoint: "unix:///owned/socket",
          run,
          ...named,
        }),
      ).toThrow(
        `Exact owned ${label} shutdown could not be established; data and worker evidence were retained.`,
      );
  },
);
it("stops the one labelled container of a MySQL-family sandbox by its full id", () => {
  const id = "a".repeat(64);
  const calls = [];
  stopKnexPostgresqlShell({
    containerName: "shop-mariadb",
    projectId: "shop",
    endpoint: "unix:///owned/socket",
    database: "MariaDB",
    run: (args) => {
      calls.push(args);
      if (args[2] === "ps")
        return `${id}\tshop-mariadb\n${"b".repeat(64)}\tshop-mariadb-other\n`;
      if (args[2] === "container")
        return JSON.stringify({ "com.rehearsal-db.project": "shop" });
      return "";
    },
  });
  expect(calls.at(-1)).toEqual([
    "--host",
    "unix:///owned/socket",
    "stop",
    "--time",
    "10",
    id,
  ]);
  // Another project's container under the same name is never stopped.
  const foreign = [];
  expect(() =>
    stopKnexPostgresqlShell({
      containerName: "shop-mariadb",
      projectId: "shop",
      endpoint: "unix:///owned/socket",
      database: "MariaDB",
      run: (args) => {
        foreign.push(args);
        if (args[2] === "ps") return `${id}\tshop-mariadb\n`;
        return JSON.stringify({ "com.rehearsal-db.project": "other" });
      },
    }),
  ).toThrow("Exact owned MariaDB shutdown could not be established");
  expect(foreign.some((args) => args[2] === "stop")).toBe(false);
});
it("a sandbox's recovery records the failed candidates' binding, or the baseline's for a reset", async () => {
  const recovery = createKnexFailureRecovery({
    runtimeWorkdir: "/owned/private/runtime",
    containerName: "shop-mysql",
    volumeName: "shop-mysql-data",
    projectId: "shop",
    database: "MySQL",
    run: () => {
      throw Error("MUST_NOT_RUN_WITHOUT_AN_ENDPOINT");
    },
  });
  const baseline = {
    generationId: "owned-generation",
    nativeMigrations: { kind: "knex", bundleSha256: "baseline" },
  };
  const candidateSha256 = "c".repeat(64);
  // No engine endpoint is bound in this process, so the stop is unconfirmed.
  const unconfirmed = [
    "Owned MySQL shell shutdown is unconfirmed; its data and worker evidence remain retained.",
  ];
  for (const candidates of [
    undefined,
    {
      candidateSha256,
      nativeMigrations: { kind: "knex", bundleSha256: "candidates" },
    },
  ]) {
    const error = await recovery
      .retain(baseline, candidates)
      .catch((caught) => caught);
    expect(error.errors.map(({ message }) => message)).toEqual(unconfirmed);
  }
  expect(state.written.map(({ bytes }) => JSON.parse(bytes))).toEqual([
    receipt({ migrationTool: baseline.nativeMigrations }),
    receipt({
      candidateSha256,
      migrationTool: { kind: "knex", bundleSha256: "candidates" },
    }),
  ]);
});
