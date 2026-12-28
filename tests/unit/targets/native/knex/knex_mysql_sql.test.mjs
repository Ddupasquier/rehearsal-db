import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readKnexFailure } from "../../../../../dist/src/runtime/migrations/native/knex/knex_failure_diagnostic.mjs";
import {
  MYSQL_COMMAND_BUDGETS,
  MysqlTransportError,
} from "../../../../../dist/src/targets/mysql/mysql_process.mjs";
import {
  KNEX_MYSQL_SQL_MAXIMUM_BYTES,
  knexMysqlAdministratorArguments,
  knexMysqlRestrictedInvocation,
  runKnexMysqlAdministratorSql,
  runKnexMysqlRestrictedClient,
  runKnexMysqlRestrictedSql,
} from "../../../../../dist/src/targets/native/knex/knex_mysql_sql.mjs";
import { runKnexPhaseScope } from "../../../../../dist/src/targets/native/knex/knex_phase_scope.mjs";

const containerId = "c".repeat(64);
const credentials = {
  user: `rehearsal_knex_${"a".repeat(16)}`,
  password: "b".repeat(64),
  database: "my_app",
};
const ok = (stdout = "") => ({ status: 0, signal: null, stdout, stderr: "" });
/** Records each call and answers from a queue; the default answer is success. */
const runner = (...answers) => {
  const calls = [];
  const runCommand = async (command, args, options) => {
    calls.push({ command, args: [...args], options });
    const answer = answers.shift() ?? ok("answer\n");
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { calls, runCommand };
};
const caught = async (promise) => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected a rejection.");
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("administrator SQL", () => {
  it("runs each engine's client as root over the socket, with no database selected", () => {
    expect(
      knexMysqlAdministratorArguments({ containerId, engine: "mysql" }),
    ).toEqual([
      "exec",
      "--interactive",
      containerId,
      "sh",
      "-c",
      'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql --protocol=SOCKET --user=root --batch --raw --skip-column-names --default-character-set=utf8mb4 --skip-reconnect',
    ]);
    expect(
      knexMysqlAdministratorArguments({ containerId, engine: "mariadb" }).at(
        -1,
      ),
    ).toBe(
      'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb --protocol=SOCKET --user=root --batch --raw --skip-column-names --default-character-set=utf8mb4 --skip-reconnect --skip-print-query-on-error',
    );
  });

  it("refuses anything but a full container id and a known engine", () => {
    for (const [id, engine] of [
      ["shop-mysql", "mysql"],
      ["c".repeat(63), "mysql"],
      [`${"c".repeat(64)};id`, "mysql"],
      ["C".repeat(64), "mysql"],
      [containerId, "postgresql"],
      [containerId, "constructor"],
    ])
      expect(() =>
        knexMysqlAdministratorArguments({ containerId: id, engine }),
      ).toThrow(/administrative query failed/u);
  });

  it("sends the script on stdin within the metadata budget and returns what the client printed", async () => {
    const { calls, runCommand } = runner(ok("server\tidentity\n"));
    const sql =
      "SET SESSION sql_mode='';\nSELECT 'server', @@global.server_uuid;";
    expect(
      await runKnexMysqlAdministratorSql({
        runCommand,
        containerId,
        engine: "mysql",
        sql,
      }),
    ).toBe("server\tidentity\n");
    expect(calls).toHaveLength(1);
    expect(calls[0].command).toBe("docker");
    expect(calls[0].options).toEqual({
      input: sql,
      capture: true,
      allowFailure: true,
      purpose: "metadata",
    });
    expect(calls[0].args.join(" ")).not.toContain("SELECT");
  });

  it("withholds the client's message, which may quote a statement holding a password", async () => {
    const { runCommand } = runner({
      status: 1,
      signal: null,
      stdout: "PRIVATE_OUTPUT",
      stderr:
        "ERROR 1064 (42000) at line 2: You have an error near 'IDENTIFIED BY 'PRIVATE_PASSWORD''",
    });
    const error = await caught(
      runKnexMysqlAdministratorSql({
        runCommand,
        containerId,
        engine: "mariadb",
        sql: "ALTER USER x IDENTIFIED BY 'PRIVATE_PASSWORD';",
      }),
    );
    expect(error.message).toMatch(/administrative query failed/u);
    expect(error.message).not.toContain("PRIVATE");
    expect(error.message).not.toContain("1064");
  });

  it("refuses an oversized script before any dispatch and passes a transport failure through", async () => {
    const big = runner();
    await expect(
      runKnexMysqlAdministratorSql({
        runCommand: big.runCommand,
        containerId,
        engine: "mysql",
        sql: "x".repeat(KNEX_MYSQL_SQL_MAXIMUM_BYTES + 1),
      }),
    ).rejects.toThrow(/administrative query failed/u);
    expect(big.calls).toHaveLength(0);
    const { runCommand } = runner(new MysqlTransportError());
    await expect(
      runKnexMysqlAdministratorSql({
        runCommand,
        containerId,
        engine: "mysql",
        sql: "SELECT 1;",
      }),
    ).rejects.toBeInstanceOf(MysqlTransportError);
  });
});

describe("restricted SQL", () => {
  const options = (runCommand, overrides = {}) => ({
    runCommand,
    engine: "mysql",
    credentials,
    assertOwnedTarget: () => containerId,
    sql: "select 'PRIVATE_INPUT';",
    ...overrides,
  });

  it("logs the account in over TCP, its password in the environment and never in the arguments", () => {
    const mysql = knexMysqlRestrictedInvocation({
      containerId,
      engine: "mysql",
      credentials,
    });
    expect(mysql.args).toEqual([
      "exec",
      "--interactive",
      "--env",
      "MYSQL_PWD",
      containerId,
      "mysql",
      "--protocol=TCP",
      "--host=127.0.0.1",
      "--port=3306",
      "--connect-timeout=5",
      `--user=${credentials.user}`,
      "--batch",
      "--raw",
      "--skip-column-names",
      "--default-character-set=utf8mb4",
      "--skip-reconnect",
      "--database=my_app",
    ]);
    expect(mysql.environment).toEqual({ MYSQL_PWD: credentials.password });
    const mariadb = knexMysqlRestrictedInvocation({
      containerId,
      engine: "mariadb",
      credentials,
    });
    expect(mariadb.args.slice(5, 6)).toEqual(["mariadb"]);
    expect(mariadb.args.slice(-3)).toEqual([
      "--skip-print-query-on-error",
      "--skip-ssl-verify-server-cert",
      "--database=my_app",
    ]);
    for (const invocation of [mysql, mariadb])
      expect(invocation.args.join(" ")).not.toContain(credentials.password);
  });

  it("refuses any login but the restricted account's own", () => {
    for (const overrides of [
      { containerId: "shop-mysql" },
      { engine: "postgresql" },
      { credentials: { ...credentials, user: "root" } },
      { credentials: { ...credentials, user: "rehearsal" } },
      { credentials: { ...credentials, user: `${credentials.user}_restore` } },
      { credentials: { ...credentials, user: `${credentials.user} --host=x` } },
      { credentials: { ...credentials, password: "short" } },
      { credentials: { ...credentials, password: `${"b".repeat(63)}'` } },
      { credentials: { ...credentials, database: "my-app" } },
      { credentials: { ...credentials, database: "app --execute=x" } },
    ])
      expect(() =>
        knexMysqlRestrictedInvocation({
          containerId,
          engine: "mysql",
          credentials,
          ...overrides,
        }),
      ).toThrow(/could not be verified/u);
  });

  it("outside a phase, runs within the metadata budget and returns the client's output", async () => {
    const { calls, runCommand } = runner(ok("rows\n"));
    expect(await runKnexMysqlRestrictedSql(options(runCommand))).toBe("rows\n");
    expect(calls[0].options).toEqual({
      input: "select 'PRIVATE_INPUT';",
      capture: true,
      allowFailure: true,
      purpose: "metadata",
      environment: { MYSQL_PWD: credentials.password },
      timeoutMilliseconds: MYSQL_COMMAND_BUDGETS.metadata,
    });
    expect(calls[0].args.join(" ")).not.toContain("PRIVATE_INPUT");
  });

  it("withholds a failed client's output and marks the failure as unconfirmed execution", async () => {
    const { runCommand } = runner({
      status: 1,
      signal: null,
      stdout: "PRIVATE_ROW",
      stderr:
        "ERROR 1146 (42S02) at line 1: Table 'PRIVATE_TABLE' doesn't exist",
    });
    const error = await caught(runKnexMysqlRestrictedSql(options(runCommand)));
    expect(error.message).toMatch(/could not be verified/u);
    expect(error.message).not.toContain("PRIVATE");
    expect(readKnexFailure(error)?.primary).toEqual({
      phase: "unknown",
      stage: "sql",
      reason: "execution-unconfirmed",
    });
  });

  it("refuses an oversized script, and a target that changed while the script ran", async () => {
    const big = runner();
    await expect(
      runKnexMysqlRestrictedSql(
        options(big.runCommand, {
          sql: "x".repeat(KNEX_MYSQL_SQL_MAXIMUM_BYTES + 1),
        }),
      ),
    ).rejects.toThrow(/could not be verified/u);
    expect(big.calls).toHaveLength(0);
    const { runCommand } = runner(ok("PRIVATE_ROW\n"));
    let asked = 0;
    const error = await caught(
      runKnexMysqlRestrictedSql(
        options(runCommand, {
          assertOwnedTarget: () => (asked++ ? "d".repeat(64) : containerId),
        }),
      ),
    );
    expect(error.message).toMatch(/could not be verified/u);
    expect(error.message).not.toContain("PRIVATE");
  });

  const scope = (overrides = {}) => {
    const deadline = new AbortController();
    return {
      controller: deadline,
      value: {
        phase: "verify",
        projectId: "shop",
        database: "my_app",
        runtimeWorkdir: "/owned/runtime",
        identity: containerId,
        credentials,
        signal: deadline.signal,
        deadlineSignal: deadline.signal,
        deadline: performance.now() + 4_000,
        checkpoint: "execution",
        ...overrides,
      },
    };
  };

  it("inside a phase, runs under the phase's signal and never past its remaining time", async () => {
    let now = 10_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const short = scope({ deadline: now + 4_000 });
    const { calls, runCommand } = runner(ok("rows\n"), ok("rows\n"));
    await runKnexPhaseScope(short.value, () =>
      runKnexMysqlRestrictedSql(options(runCommand)),
    );
    expect(calls[0].options.timeoutMilliseconds).toBe(4_000);
    expect(calls[0].options.signal).toBe(short.controller.signal);
    // A long phase still gives one script no more than the metadata budget.
    const long = scope({ deadline: now + 100_000 });
    await runKnexPhaseScope(long.value, () =>
      runKnexMysqlRestrictedSql(options(runCommand)),
    );
    expect(calls[1].options.timeoutMilliseconds).toBe(
      MYSQL_COMMAND_BUDGETS.metadata,
    );
    // Past the deadline nothing is dispatched.
    now += 200_000;
    const late = runner();
    const error = await caught(
      runKnexPhaseScope(long.value, () =>
        runKnexMysqlRestrictedSql(options(late.runCommand)),
      ),
    );
    expect(late.calls).toHaveLength(0);
    expect(readKnexFailure(error)?.primary).toEqual({
      phase: "verify",
      stage: "execution",
      reason: "deadline",
    });
  });

  it("does not accept a result that arrived after its phase ended", async () => {
    const ending = scope();
    const runCommand = async () => {
      ending.controller.abort(new Error("phase ended"));
      return ok("PRIVATE_ROW\n");
    };
    const error = await caught(
      runKnexPhaseScope(ending.value, () =>
        runKnexMysqlRestrictedSql(options(runCommand)),
      ),
    );
    expect(error.message).toBe("phase ended");
    expect(readKnexFailure(error)?.primary).toMatchObject({ phase: "verify" });
  });

  it("gives a result that grows with the project the sql budget, as one bounded script still", async () => {
    const { calls, runCommand } = runner(ok("rows\n"));
    expect(
      await runKnexMysqlRestrictedSql(options(runCommand, { purpose: "sql" })),
    ).toBe("rows\n");
    expect(calls[0].options).toMatchObject({
      purpose: "sql",
      timeoutMilliseconds: MYSQL_COMMAND_BUDGETS.sql,
    });
    const big = runner();
    await expect(
      runKnexMysqlRestrictedSql(
        options(big.runCommand, {
          purpose: "sql",
          sql: "x".repeat(KNEX_MYSQL_SQL_MAXIMUM_BYTES + 1),
        }),
      ),
    ).rejects.toThrow(/could not be verified/u);
    expect(big.calls).toHaveLength(0);
  });

  describe("the phase's own client", () => {
    const client = (runCommand, overrides = {}) =>
      options(runCommand, { purpose: "sql", ...overrides });
    const failed = {
      status: 1,
      signal: null,
      stdout: "",
      stderr: "ERROR 1062 (23000) at line 3: Duplicate entry 'PRIVATE_VALUE'",
    };

    it("is refused outside a phase, where nothing bounds it or holds the account", async () => {
      const { calls, runCommand } = runner();
      for (const purpose of ["sql", "restore"])
        await expect(
          runKnexMysqlRestrictedClient(client(runCommand, { purpose })),
        ).rejects.toThrow("Restricted Knex phase required.");
      expect(calls).toHaveLength(0);
    });

    it("returns the client's own result, failed or not, for the caller to name its error", async () => {
      const held = scope();
      const { calls, runCommand } = runner(ok("1\t2\n"), failed);
      const result = await runKnexPhaseScope(held.value, async () => [
        await runKnexMysqlRestrictedClient(client(runCommand)),
        await runKnexMysqlRestrictedClient(client(runCommand)),
      ]);
      expect(result).toEqual([ok("1\t2\n"), failed]);
      expect(calls).toHaveLength(2);
      expect(calls[0].options).toMatchObject({
        input: "select 'PRIVATE_INPUT';",
        capture: true,
        allowFailure: true,
        purpose: "sql",
        environment: { MYSQL_PWD: credentials.password },
        signal: held.controller.signal,
      });
      expect(calls[0].args.join(" ")).not.toContain("PRIVATE_INPUT");
    });

    it("streams a whole restore in one session, bounded by what is left of the phase", async () => {
      let now = 50_000;
      vi.spyOn(performance, "now").mockImplementation(() => now);
      const held = scope({ phase: "restore", deadline: now + 90_000 });
      const statements = (async function* () {
        yield "INSERT INTO t VALUES (1);";
      })();
      const { calls, runCommand } = runner(ok(), ok());
      await runKnexPhaseScope(held.value, async () => {
        await runKnexMysqlRestrictedClient(
          client(runCommand, { sql: statements, purpose: "restore" }),
        );
        // A string of any length is one session too: only the phase bounds it.
        await runKnexMysqlRestrictedClient(
          client(runCommand, {
            sql: "x".repeat(KNEX_MYSQL_SQL_MAXIMUM_BYTES + 1),
            purpose: "restore",
          }),
        );
      });
      expect(calls).toHaveLength(2);
      expect(calls[0].options.input).toBe(statements);
      expect(calls[0].options.purpose).toBe("restore");
      // The restore budget is longer than any phase.
      expect(MYSQL_COMMAND_BUDGETS.restore).toBeGreaterThan(90_000);
      expect(calls[0].options.timeoutMilliseconds).toBe(90_000);
      // A query inside the same phase gets what is left, up to the sql budget.
      const short = scope({ phase: "restore", deadline: now + 3_000 });
      const later = runner(ok());
      await runKnexPhaseScope(short.value, () =>
        runKnexMysqlRestrictedClient(client(later.runCommand)),
      );
      expect(later.calls[0].options.timeoutMilliseconds).toBe(3_000);
    });

    it("refuses a result from a target that changed, and dispatches nothing past the deadline", async () => {
      const held = scope();
      const { runCommand } = runner(ok("PRIVATE_ROW\n"));
      let asked = 0;
      const changed = await caught(
        runKnexPhaseScope(held.value, () =>
          runKnexMysqlRestrictedClient(
            client(runCommand, {
              assertOwnedTarget: () => (asked++ ? "d".repeat(64) : containerId),
            }),
          ),
        ),
      );
      expect(changed.message).toMatch(/could not be verified/u);
      expect(changed.message).not.toContain("PRIVATE");

      let now = 10_000;
      vi.spyOn(performance, "now").mockImplementation(() => now);
      const ended = scope({ deadline: now - 1 });
      const late = runner();
      const error = await caught(
        runKnexPhaseScope(ended.value, () =>
          runKnexMysqlRestrictedClient(client(late.runCommand)),
        ),
      );
      expect(late.calls).toHaveLength(0);
      expect(readKnexFailure(error)?.primary).toMatchObject({
        phase: "verify",
        reason: "deadline",
      });
    });

    it("names the phase's deadline when that is what stopped the client, not a lost transport", async () => {
      let now = 10_000;
      vi.spyOn(performance, "now").mockImplementation(() => now);
      const held = scope({ phase: "restore", deadline: now + 4_000 });
      const stopped = await caught(
        runKnexPhaseScope(held.value, () =>
          runKnexMysqlRestrictedClient(
            client(
              async () => {
                now += 4_001;
                throw new MysqlTransportError();
              },
              { purpose: "restore" },
            ),
          ),
        ),
      );
      expect(stopped).not.toBeInstanceOf(MysqlTransportError);
      expect(readKnexFailure(stopped)?.primary).toMatchObject({
        phase: "restore",
        reason: "deadline",
      });
      // With time left, a lost transport stays what it is.
      const lost = await caught(
        runKnexPhaseScope(scope({ deadline: now + 4_000 }).value, () =>
          runKnexMysqlRestrictedClient(
            client(async () => {
              throw new MysqlTransportError();
            }),
          ),
        ),
      );
      expect(lost).toBeInstanceOf(MysqlTransportError);
    });
  });
});
