import { afterEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  calls: [],
  fail: false,
  bound: true,
  stdout: "0",
}));
vi.mock("node:child_process", () => ({
  spawnSync: (command, args, options) => {
    state.calls.push({ command, args, options });
    return {
      status: state.fail ? null : 0,
      error: state.fail ? Error("PRIVATE_TRANSPORT_CANARY") : undefined,
      stdout: state.fail ? "PRIVATE_SQL_OUTPUT" : state.stdout,
      stderr: "PRIVATE_PROVIDER_CANARY",
    };
  },
}));
vi.mock(
  "../../../../../dist/src/runtime/engines/local_docker_context.mjs",
  () => ({
    runtimeDockerEnvironment: () =>
      state.bound
        ? {
            DOCKER_HOST: "unix:///owned/private.sock",
            DOCKER_CONFIG: "/owned/docker-config",
          }
        : {},
    scopedDockerEnvironment: ({ inheritedEnvironment, endpoint }) => ({
      ...inheritedEnvironment,
      DOCKER_HOST: endpoint,
    }),
  }),
);
import {
  runKnexAdminSql,
  runKnexDockerCommand,
  confirmKnexContainer,
} from "../../../../../dist/src/targets/native/knex/knex_admin_sql.mjs";
afterEach(() => {
  state.calls = [];
  state.fail = false;
  state.bound = true;
  state.stdout = "0";
});
const options = {
  cwd: "/owned/project",
  containerId: "a".repeat(64),
  database: "postgres",
  user: "rehearsal",
  sql: "select 'PRIVATE_INPUT_CANARY';",
};
it("pins administrative probes to exact fullID/endpoint/config with transport and server bounds, no SQL in argv", () => {
  expect(runKnexAdminSql(options)).toBe("0");
  const call = state.calls[0];
  expect(call.args.slice(0, 4)).toEqual([
    "--host",
    "unix:///owned/private.sock",
    "exec",
    "--interactive",
  ]);
  expect(call.args).toContain(options.containerId);
  expect(call.args).toContain("--no-psqlrc");
  expect(call.args).toContain("--no-password");
  expect(call.args).toContain("PGCONNECT_TIMEOUT=2");
  expect(call.args).toContain(
    "PGOPTIONS=-c search_path=pg_catalog -c statement_timeout=5000 -c lock_timeout=1000 -c idle_session_timeout=5000",
  );
  expect(call.options.env.DOCKER_CONFIG).toBe("/owned/docker-config");
  expect(call.options.timeout).toBe(7000);
  expect(call.options.input).toBe(options.sql);
  expect(call.args.join(" ")).not.toContain("PRIVATE_INPUT_CANARY");
});
it("refuses missing runtime binding, oversized SQL and failed transport without leaking provider text", () => {
  state.bound = false;
  expect(() => runKnexAdminSql(options)).toThrow(/withheld/);
  expect(state.calls).toEqual([]);
  state.bound = true;
  expect(() =>
    runKnexAdminSql({ ...options, sql: "x".repeat(65537) }),
  ).toThrow();
  state.fail = true;
  let error;
  try {
    runKnexAdminSql(options);
  } catch (e) {
    error = e;
  }
  expect(String(error)).not.toContain("PRIVATE_");
  expect(error.cause).toBeUndefined();
});
it("bounds recovery Docker commands to the scoped engine and withholds provider output", () => {
  state.stdout = "listing";
  expect(
    runKnexDockerCommand({ cwd: "/owned/project", args: ["ps", "--all"] }),
  ).toBe("listing");
  expect(state.calls[0].options.timeout).toBe(45000);
  expect(state.calls[0].options.killSignal).toBe("SIGKILL");
  expect(state.calls[0].options.env.DOCKER_HOST).toBe(
    "unix:///owned/private.sock",
  );
  state.fail = true;
  expect(() =>
    runKnexDockerCommand({ cwd: "/owned/project", args: ["ps"] }),
  ).toThrow(/withheld/);
  state.fail = false;
  state.bound = false;
  state.calls = [];
  expect(() =>
    runKnexDockerCommand({ cwd: "/owned/project", args: ["ps"] }),
  ).toThrow(/unavailable/);
  expect(state.calls).toEqual([]);
});

it("confirms only the exact verified running container id", () => {
  const containerId = "a".repeat(64);
  state.stdout = `"${containerId}" true\n`;
  confirmKnexContainer({ cwd: "/owned/project", containerId });
  expect(state.calls[0].args).toEqual([
    "--host",
    "unix:///owned/private.sock",
    "container",
    "inspect",
    "--format",
    "{{json .Id}} {{json .State.Running}}",
    containerId,
  ]);
  expect(state.calls[0].options.timeout).toBe(5000);
  for (const stdout of [
    `"${containerId}" false`,
    `"${"b".repeat(64)}" true`,
    "",
  ]) {
    state.stdout = stdout;
    expect(() =>
      confirmKnexContainer({ cwd: "/owned/project", containerId }),
    ).toThrow(/no longer running/);
  }
  state.calls = [];
  expect(() =>
    confirmKnexContainer({ cwd: "/owned/project", containerId: "short" }),
  ).toThrow(/no longer running/);
  expect(state.calls).toEqual([]);
  state.fail = true;
  expect(() =>
    confirmKnexContainer({ cwd: "/owned/project", containerId }),
  ).toThrow(/no longer running/);
});

it.each([
  [undefined, "PostgreSQL"],
  ["MySQL", "MySQL"],
  ["MariaDB", "MariaDB"],
])("names the database whose container stopped (%s)", (database, label) => {
  const containerId = "a".repeat(64);
  state.stdout = `"${containerId}" false`;
  expect(() =>
    confirmKnexContainer({
      cwd: "/owned/project",
      containerId,
      ...(database ? { database } : {}),
    }),
  ).toThrow(
    `The verified Knex ${label} container is no longer running; no SQL was dispatched.`,
  );
  state.stdout = `"${containerId}" true`;
  expect(() =>
    confirmKnexContainer({
      cwd: "/owned/project",
      containerId,
      ...(database ? { database } : {}),
    }),
  ).not.toThrow();
});

it("pins catalog-only startup independently of ambient PostgreSQL startup options", () => {
  const before = process.env.PGOPTIONS;
  process.env.PGOPTIONS =
    "-c search_path=public -c session_preload_libraries=attacker";
  try {
    runKnexAdminSql(options);
    const args = state.calls[0].args;
    const startup = args.filter((value) => value.startsWith("PGOPTIONS="));
    expect(startup).toHaveLength(1);
    expect(startup[0]).toContain("search_path=pg_catalog ");
    expect(startup[0]).not.toContain("public");
    expect(startup[0]).not.toContain("attacker");
    expect(args).toContain("--no-psqlrc");
  } finally {
    if (before === undefined) delete process.env.PGOPTIONS;
    else process.env.PGOPTIONS = before;
  }
});
