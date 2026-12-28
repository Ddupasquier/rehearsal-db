import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readKnexFailure } from "../../../../../dist/src/runtime/migrations/native/knex/knex_failure_diagnostic.mjs";
import {
  runWithOperationCancellation,
  throwIfOperationCancelled,
} from "../../../../../dist/src/shared/cancellation.mjs";
import {
  KNEX_MYSQL_SESSION_END_MILLISECONDS,
  endKnexMysqlAccountSession,
  knexMysqlAccountName,
  withKnexMysqlRestrictedAccount,
} from "../../../../../dist/src/targets/native/knex/knex_mysql_account.mjs";
import {
  currentKnexSqlCredentials,
  currentKnexSqlRemainingMs,
  currentKnexSqlSignal,
} from "../../../../../dist/src/targets/native/knex/knex_restricted_role.mjs";

const SHARED = [
  "ALTER",
  "ALTER ROUTINE",
  "CREATE",
  "CREATE ROUTINE",
  "CREATE TEMPORARY TABLES",
  "CREATE VIEW",
  "DELETE",
  "DROP",
  "EVENT",
  "EXECUTE",
  "INDEX",
  "INSERT",
  "LOCK TABLES",
  "REFERENCES",
  "SELECT",
  "SHOW VIEW",
  "TRIGGER",
  "UPDATE",
];
const ENGINES = {
  mysql: {
    serverIdentity: "05b19659-0295-11f2-a0a4-fe0041bd4745",
    plugin: "caching_sha2_password",
    locked: "Y",
    unlocked: "N",
    all: SHARED,
    counts: ["dynamicPrivileges", "mandatoryRoles"],
    accountTable: "mysql.user",
  },
  mariadb: {
    serverIdentity: "pa2XYrxBFQour08FAW946z9fwEo=",
    plugin: "mysql_native_password",
    locked: "1",
    unlocked: "0",
    all: [...SHARED, "DELETE HISTORY", "SHOW CREATE ROUTINE"],
    counts: ["publicGrants"],
    accountTable: "mysql.global_priv",
  },
};
const SHARED_COUNTS = [
  "tablePrivileges",
  "columnPrivileges",
  "routinePrivileges",
  "proxies",
  "roles",
  "anonymousAccounts",
  "loadableFunctions",
  "foreignServers",
  "otherEngines",
];
const projectId = "shop";
const database = "my_app";
const name = knexMysqlAccountName(projectId);
const containerId = "c".repeat(64);
const HEX = "[a-f0-9]{64}";
/**
 * Where a receipt says its account was created: MySQL's server_uuid, which its data
 * directory keeps, and on MariaDB the container, because a restart changes server_uid.
 */
const receiptIdentity = (engine) =>
  engine === "mariadb" ? containerId : ENGINES.mysql.serverIdentity;

const roots = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

/** A server that keeps one account and answers the module's own scripts. */
const fixture = async (engine = "mysql") => {
  const profile = ENGINES[engine];
  const root = await mkdtemp(join(tmpdir(), "knex-mysql-account-"));
  roots.push(root);
  await chmod(root, 0o700);
  const state = {
    serverIdentity: profile.serverIdentity,
    accounts: [],
    sessions: [],
    counts: {},
    settings: { eventScheduler: "OFF", localInfile: "0" },
    statements: [],
    scripts: 0,
    extraRows: [],
    target: containerId,
    failing: null,
    endsByItself: [],
    unkillable: false,
    /** Called with each statement and its script before the server answers. */
    watch: null,
    /** Rows the server leaves out. */
    omit: null,
    onGrant: null,
    /** Privileges recorded under the name while no account has it. */
    orphan: { global: [], schema: [] },
    unexpected: [],
  };
  const account = () => state.accounts[0];
  const own = () => state.accounts.find((row) => row.host === "%");
  const rows = (statement) => {
    const tag = /^SELECT '([a-z]+)'/u.exec(statement)?.[1];
    if (tag && state.omit?.(statement)) return [];
    if (tag === "server") return [`server\t${state.serverIdentity}`];
    if (tag === "account") {
      expect(statement).toContain(
        `FROM ${profile.accountTable} WHERE User = '${name}'`,
      );
      return state.accounts.map(
        (row) =>
          `account\t${row.host}\t${row.plugin}\t${row.locked ? profile.locked : profile.unlocked}`,
      );
    }
    if (tag === "session") return state.sessions.map((id) => `session\t${id}`);
    if (tag === "global") {
      expect(statement).toContain(`GRANTEE = '''${name}''@''%'''`);
      return (account()?.global ?? state.orphan.global).map(
        (row) => `global\t${row}`,
      );
    }
    if (tag === "schema")
      return (account()?.schema ?? state.orphan.schema).map(
        (row) => `schema\t${row.join("\t")}`,
      );
    if (tag === "count") {
      const key = /^SELECT 'count', '([A-Za-z]+)'/u.exec(statement)[1];
      return [`count\t${key}\t${state.counts[key] ?? 0}`];
    }
    if (tag === "setting") {
      const key = /^SELECT 'setting', '([A-Za-z]+)'/u.exec(statement)[1];
      return [`setting\t${key}\t${state.settings[key]}`];
    }
    return null;
  };
  const change = (statement) => {
    const user = `'${name}'@'%'`;
    let match;
    if (
      (match = new RegExp(
        `^CREATE USER ${user} IDENTIFIED BY '(${HEX})' ACCOUNT LOCK;$`,
        "u",
      ).exec(statement))
    ) {
      state.statements.push("create");
      if (account()) throw new Error("PRIVATE account exists");
      state.accounts.push({
        host: "%",
        plugin: profile.plugin,
        locked: true,
        password: match[1],
        global: ["USAGE\tNO"],
        schema: [],
      });
    } else if (
      (match = /^GRANT ALL PRIVILEGES ON `([^`]+)`\.\* TO (.+);$/u.exec(
        statement,
      ))
    ) {
      state.statements.push("grant");
      expect(match[2]).toBe(user);
      own().schema = profile.all.map((privilege) => [
        match[1],
        privilege,
        "NO",
      ]);
      state.onGrant?.(state);
    } else if (
      (match = new RegExp(
        `^ALTER USER ${user} IDENTIFIED BY '(${HEX})' ACCOUNT (LOCK|UNLOCK);$`,
        "u",
      ).exec(statement))
    ) {
      // The statement names the account for `%`: no other host's account answers.
      if (!own()) throw new Error("PRIVATE no such account");
      state.statements.push(match[2].toLowerCase());
      own().password = match[1];
      own().locked = match[2] === "LOCK";
    } else if ((match = /^KILL ([1-9][0-9]*);$/u.exec(statement))) {
      state.statements.push(`kill ${match[1]}`);
      if (!state.sessions.includes(match[1]))
        throw new Error("PRIVATE unknown thread");
      if (!state.unkillable)
        state.sessions = state.sessions.filter((id) => id !== match[1]);
    } else {
      state.unexpected.push(statement);
      throw new Error(`Unexpected fake SQL: ${statement.slice(0, 40)}`);
    }
  };
  const options = {
    engine,
    projectId,
    database,
    runtimeWorkdir: root,
    assertOwnedTarget: () => state.target,
    pause: async () => {},
    runSql: async (script) => {
      state.scripts++;
      const [mode, ...statements] = script.split("\n");
      expect(mode).toBe("SET SESSION sql_mode='';");
      const output = [];
      for (const statement of statements) {
        state.watch?.(statement, statements);
        if (state.failing?.(statement)) throw new Error("PRIVATE provider");
        const answer = rows(statement);
        if (answer) output.push(...answer);
        else change(statement);
      }
      // A session that ends on its own is gone before the next script.
      state.sessions = state.sessions.filter(
        (id) => !state.endsByItself.includes(id),
      );
      output.push(...state.extraRows);
      return output.length ? `${output.join("\n")}\n` : "";
    },
  };
  const receiptPath = join(root, `knex-${engine}-account.json`);
  return { root, state, options, profile, account, receiptPath };
};

const run = (f, work = async () => "done", overrides = {}) =>
  withKnexMysqlRestrictedAccount({ ...f.options, work, ...overrides });
const caught = async (promise) => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected a rejection.");
};
/** A locked, granted account with its receipt, as one finished phase leaves it. */
const afterFirstPhase = async (engine = "mysql") => {
  const f = await fixture(engine);
  expect(await run(f)).toBe("done");
  f.state.statements.length = 0;
  f.state.scripts = 0;
  return f;
};

describe.each(["mysql", "mariadb"])("restricted %s account", (engine) => {
  it("creates one locked account with every privilege on its database alone, opens it for the work and locks it again", async () => {
    const f = await fixture(engine);
    let seen;
    const result = await run(f, async (credentials) => {
      seen = { ...credentials };
      expect(f.account().locked).toBe(false);
      expect(f.account().password).toBe(credentials.password);
      // The PostgreSQL role module's readers see this phase: one scope serves both.
      expect(currentKnexSqlCredentials()).toEqual(credentials);
      expect(currentKnexSqlSignal().aborted).toBe(false);
      expect(currentKnexSqlRemainingMs()).toBeGreaterThan(100_000);
      return "worked";
    });
    expect(result).toBe("worked");
    expect(seen).toEqual({
      user: name,
      password: expect.stringMatching(/^[a-f0-9]{64}$/u),
      database,
    });
    expect(f.state.statements).toEqual(["create", "grant", "unlock", "lock"]);
    expect(f.account().locked).toBe(true);
    expect(f.account().password).not.toBe(seen.password);
    // `_` is escaped, so the grant names one database and not every `my?app`.
    expect(new Set(f.account().schema.map((row) => row[0]))).toEqual(
      new Set(["my\\_app"]),
    );
    const receipt = JSON.parse(await readFile(f.receiptPath, "utf8"));
    expect(receipt).toEqual({
      schemaVersion: 1,
      kind: "knex-mysql-restricted-account",
      projectId,
      engine,
      account: name,
      database,
      serverIdentity: receiptIdentity(engine),
    });
    expect(() => currentKnexSqlCredentials()).toThrow(/phase authentication/u);
  });

  it("reuses its account in a later phase under a new password, creating and granting nothing", async () => {
    const f = await afterFirstPhase(engine);
    const before = f.account().password;
    const passwords = [];
    for (const phase of ["verify", "restore"])
      await run(f, async (c) => void passwords.push(c.password), { phase });
    expect(f.state.statements).toEqual(["unlock", "lock", "unlock", "lock"]);
    expect(new Set([before, ...passwords, f.account().password]).size).toBe(4);
  });

  it("refuses when the server reports anything that reaches past the account's database", async () => {
    const unsafe = [
      ...[...SHARED_COUNTS, ...ENGINES[engine].counts].map((key) => (s) => {
        s.counts[key] = 1;
      }),
      (s) => (s.settings.eventScheduler = "ON"),
      (s) => (s.settings.localInfile = "1"),
      (s) => s.accounts[0].global.push("FILE\tNO"),
      (s) => (s.accounts[0].global = ["USAGE\tYES"]),
      (s) => (s.accounts[0].global = []),
      (s) => s.accounts[0].schema.push(["other", "SELECT", "NO"]),
      (s) => (s.accounts[0].schema[0][0] = "my_app"),
      (s) => (s.accounts[0].schema[3][2] = "YES"),
      (s) => s.accounts[0].schema.pop(),
      (s) => s.accounts[0].schema.push(["my\\_app", "SUPER", "NO"]),
    ];
    for (const spoil of unsafe) {
      const f = await afterFirstPhase(engine);
      spoil(f.state);
      let worked = false;
      const error = await caught(run(f, async () => (worked = true)));
      expect(error.message).toContain("stage=effective-privileges");
      expect(readKnexFailure(error)?.primary).toEqual({
        phase: "worker",
        stage: "effective-privileges",
        reason: "guard-refused",
      });
      expect(worked).toBe(false);
      expect(f.state.statements).toEqual([]);
    }
  });

  it("refuses an account that is open, in use, doubled or under another password plugin", async () => {
    for (const spoil of [
      (s) => (s.accounts[0].locked = false),
      (s) => s.sessions.push("77"),
      (s) => s.accounts.push({ ...s.accounts[0], host: "localhost" }),
      (s) => (s.accounts[0].host = "localhost"),
      (s) => (s.accounts[0].plugin = "sha256_password"),
    ]) {
      const f = await afterFirstPhase(engine);
      spoil(f.state);
      const error = await caught(run(f));
      expect(error.message).toContain("stage=inactive-role");
      expect(f.state.statements).toEqual([]);
    }
  });
});

it("names the account as the PostgreSQL worker role is named, within MySQL's 32 characters", () => {
  expect(name).toBe(
    `rehearsal_knex_${createHash("sha256").update(projectId).digest("hex").slice(0, 16)}`,
  );
  expect(name.length).toBeLessThanOrEqual(32);
});

it("adopts an account only with its own receipt", async () => {
  // An account nobody holds a receipt for.
  const stray = await afterFirstPhase();
  await rm(stray.receiptPath);
  expect((await caught(run(stray))).message).toContain("stage=receipt");
  expect(stray.state.statements).toEqual([]);

  // A receipt for another project, database or server.
  for (const [key, value] of [
    ["projectId", "other"],
    ["database", "other"],
    ["serverIdentity", "15b19659-0295-11f2-a0a4-fe0041bd4745"],
    ["account", `rehearsal_knex_${"0".repeat(16)}`],
  ]) {
    const f = await afterFirstPhase();
    const receipt = JSON.parse(await readFile(f.receiptPath, "utf8"));
    await rm(f.receiptPath);
    await writeFile(
      f.receiptPath,
      JSON.stringify({ ...receipt, [key]: value }),
      {
        mode: 0o600,
      },
    );
    expect((await caught(run(f))).message).toContain("stage=receipt");
    expect(f.state.statements).toEqual([]);
  }

  // The same data directory under another server identity: the receipt no longer fits.
  const moved = await afterFirstPhase();
  moved.state.serverIdentity = "25b19659-0295-11f2-a0a4-fe0041bd4745";
  expect((await caught(run(moved))).message).toContain("stage=receipt");
});

describe("where a MariaDB receipt says its account was created", () => {
  it("names the container, so a server that was stopped and started keeps its account", async () => {
    const f = await afterFirstPhase("mariadb");
    // The restarted server answers under another server_uid.
    f.state.serverIdentity = "qb3XYrxBFQour08FAW946z9fwEo=";
    expect(await run(f)).toBe("done");
    expect(f.state.statements).toEqual(["unlock", "lock"]);
  });

  it("does not adopt an account from another container, even under the same server_uid", async () => {
    const f = await afterFirstPhase("mariadb");
    f.state.target = "d".repeat(64);
    expect((await caught(run(f))).message).toContain("stage=receipt");
    expect(f.state.statements).toEqual([]);
  });

  it("refuses a target that is not named by a container id, and claims nothing", async () => {
    for (const target of ["shop-mariadb", "C".repeat(64), "c".repeat(63), ""]) {
      const f = await fixture("mariadb");
      f.state.target = target;
      expect((await caught(run(f))).message).toContain("stage=identity");
      expect(f.state.statements).toEqual([]);
      await expect(readFile(f.receiptPath, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      });
    }
  });

  it("still refuses a server that answers under another name while a phase is open", async () => {
    const f = await afterFirstPhase("mariadb");
    const error = await caught(
      run(f, async () => {
        f.state.serverIdentity = "qb3XYrxBFQour08FAW946z9fwEo=";
      }),
    );
    expect(error).toBeInstanceOf(AggregateError);
    expect(error.errors[0].message).toContain("stage=postcondition");
    expect(f.state.statements).toEqual(["unlock"]);
  });

  it("keeps MySQL's receipt on the server's own name, whichever container id is given", async () => {
    const f = await afterFirstPhase("mysql");
    f.state.target = "d".repeat(64);
    expect(await run(f)).toBe("done");
    f.state.target = "not-a-container-id";
    expect(await run(f)).toBe("done");
    expect(
      JSON.parse(await readFile(f.receiptPath, "utf8")).serverIdentity,
    ).toBe(ENGINES.mysql.serverIdentity);
  });
});

it("finishes a first phase that stopped before it created or granted the account", async () => {
  // Stopped after the receipt and before the account.
  const early = await fixture();
  early.state.failing = (statement) => statement.startsWith("CREATE USER");
  const error = await caught(run(early));
  expect(error.message).toContain("stage=sql-binding-or-result");
  expect(error.message).not.toContain("PRIVATE");
  expect(early.state.accounts).toEqual([]);
  early.state.failing = null;
  expect(await run(early)).toBe("done");
  expect(early.state.statements).toEqual(["create", "grant", "unlock", "lock"]);

  // Stopped after the account and before its grant: the account stayed locked.
  const late = await fixture();
  late.state.failing = (statement) => statement.startsWith("GRANT");
  await caught(run(late));
  expect(late.account()).toMatchObject({ locked: true, schema: [] });
  expect(late.state.statements).toEqual(["create", "lock"]);
  late.state.failing = null;
  late.state.statements.length = 0;
  expect(await run(late)).toBe("done");
  expect(late.state.statements).toEqual(["grant", "unlock", "lock"]);

  // A receipt alone that names something else is not this runtime's trace.
  const foreign = await fixture();
  await writeFile(
    foreign.receiptPath,
    JSON.stringify({
      schemaVersion: 1,
      kind: "knex-mysql-restricted-account",
      projectId: "other",
      engine: "mysql",
      account: name,
      database,
      serverIdentity: foreign.profile.serverIdentity,
    }),
    { mode: 0o600 },
  );
  expect((await caught(run(foreign))).message).toContain("stage=receipt");
  expect(foreign.state.statements).toEqual([]);
});

it("locks the account and ends its sessions when the work fails, and hands back the work's own error", async () => {
  const f = await afterFirstPhase();
  const failure = new Error("migration failed");
  let password;
  const error = await caught(
    run(f, async (credentials) => {
      password = credentials.password;
      f.state.sessions.push("41", "42");
      throw failure;
    }),
  );
  expect(error).toBe(failure);
  expect(readKnexFailure(error)?.primary).toEqual({
    phase: "worker",
    stage: "execution",
    reason: "unclassified",
  });
  expect(f.state.statements).toEqual(["unlock", "lock", "kill 41", "kill 42"]);
  expect(f.state.sessions).toEqual([]);
  expect(f.account().locked).toBe(true);
  expect(f.account().password).not.toBe(password);
});

it("lists sessions again when one ends by itself and the kill batch stops at it", async () => {
  const f = await afterFirstPhase();
  await run(f, async () => {
    f.state.sessions.push("41", "42", "43");
    f.state.failing = (statement) => {
      // 41 is gone by the time its kill arrives; the client stops at that error.
      if (statement !== "KILL 41;") return false;
      f.state.sessions = f.state.sessions.filter((id) => id !== "41");
      f.state.failing = null;
      return true;
    };
  });
  expect(f.state.statements).toEqual(["unlock", "lock", "kill 42", "kill 43"]);
  expect(f.state.sessions).toEqual([]);
});

it("reports cleanup as unconfirmed when a session will not end, keeping the work's error inside", async () => {
  const f = await afterFirstPhase();
  let now = 1_000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  f.state.unkillable = true;
  const failure = new Error("migration failed");
  let pauses = 0;
  const error = await caught(
    run(
      f,
      async () => {
        f.state.sessions.push("41");
        throw failure;
      },
      {
        pause: async (milliseconds) => {
          pauses++;
          now += milliseconds + KNEX_MYSQL_SESSION_END_MILLISECONDS / 4;
        },
      },
    ),
  );
  expect(error).toBeInstanceOf(AggregateError);
  expect(error.errors).toEqual([failure]);
  expect(error.message).toContain("cleanup is unconfirmed");
  expect(readKnexFailure(error)).toMatchObject({
    primary: { phase: "worker", stage: "execution" },
    cleanup: {
      phase: "worker",
      stage: "cleanup",
      reason: "cleanup-unconfirmed",
    },
  });
  expect(pauses).toBe(4);
  // The account stays locked even though a session outlived the phase.
  expect(f.account().locked).toBe(true);
});

it("reports cleanup as unconfirmed when the lock cannot be issued or the account is gone", async () => {
  const unlocked = await afterFirstPhase();
  unlocked.state.failing = (statement) => statement.endsWith("ACCOUNT LOCK;");
  const first = await caught(run(unlocked));
  expect(first).toBeInstanceOf(AggregateError);
  expect(first.errors).toEqual([]);
  expect(readKnexFailure(first)?.primary).toEqual({
    phase: "worker",
    stage: "cleanup",
    reason: "cleanup-unconfirmed",
  });
  expect(first.message).not.toContain("PRIVATE");

  const gone = await afterFirstPhase();
  const second = await caught(
    run(gone, async () => void gone.state.accounts.pop()),
  );
  expect(second).toBeInstanceOf(AggregateError);
  expect(gone.state.statements).toEqual(["unlock"]);

  // The receipt disappears during the phase: the account is no longer provably ours.
  const unowned = await afterFirstPhase();
  const third = await caught(run(unowned, () => rm(unowned.receiptPath)));
  expect(third).toBeInstanceOf(AggregateError);
  expect(unowned.state.statements).toEqual(["unlock"]);
});

it("refuses after the work when the account's privileges or lock state changed, and still locks it", async () => {
  for (const spoil of [
    (f) => (f.state.counts.tablePrivileges = 1),
    (f) => f.account().global.push("SUPER\tNO"),
    (f) => f.account().schema.push(["other", "SELECT", "NO"]),
    (f) => f.account().schema.pop(),
    (f) => (f.account().schema[0][2] = "YES"),
    (f) => (f.account().plugin = "sha256_password"),
    (f) => (f.account().locked = true),
  ]) {
    const f = await afterFirstPhase();
    const error = await caught(run(f, async () => void spoil(f)));
    expect(error).not.toBeInstanceOf(AggregateError);
    expect(error.message).toContain("stage=postcondition");
    expect(readKnexFailure(error)?.primary).toEqual({
      phase: "worker",
      stage: "postcondition",
      reason: "guard-refused",
    });
    expect(f.state.statements).toEqual(["unlock", "lock"]);
    expect(f.account().locked).toBe(true);
  }
});

it("proves a new account's shape before it opens it", async () => {
  for (const spoil of [
    (s) => (s.accounts[0].locked = false),
    (s) => s.sessions.push("55"),
    (s) => (s.counts.columnPrivileges = 1),
    (s) => s.accounts[0].global.push("FILE\tNO"),
    // A server where ALL PRIVILEGES means something this build has not seen.
    (s) => s.accounts[0].schema.push(["my\\_app", "NEW PRIVILEGE", "NO"]),
    (s) => s.accounts[0].schema.pop(),
  ]) {
    const f = await fixture();
    f.state.onGrant = spoil;
    let worked = false;
    const error = await caught(run(f, async () => (worked = true)));
    expect(error.message).toContain("stage=effective-privileges");
    expect(worked).toBe(false);
    expect(f.state.statements.slice(0, 3)).toEqual(["create", "grant", "lock"]);
    expect(f.state.statements).not.toContain("unlock");
    expect(f.account().locked).toBe(true);
    expect(f.state.sessions).toEqual([]);
  }

  // Another server answers after the grant: nothing more is sent to it.
  const moved = await fixture();
  moved.state.onGrant = (s) =>
    (s.serverIdentity = "25b19659-0295-11f2-a0a4-fe0041bd4745");
  const error = await caught(run(moved));
  expect(error).toBeInstanceOf(AggregateError);
  expect(error.errors[0].message).toContain("stage=effective-privileges");
  expect(moved.state.statements).toEqual(["create", "grant"]);
});

it("refuses to create its account over privileges or sessions already under its name", async () => {
  for (const spoil of [
    (s) => s.orphan.global.push("USAGE\tNO"),
    (s) => s.orphan.schema.push(["my\\_app", "SELECT", "NO"]),
    (s) => s.sessions.push("77"),
  ]) {
    const f = await fixture();
    spoil(f.state);
    const error = await caught(run(f));
    expect(error.message).toContain("stage=inactive-role");
    expect(f.state.statements).toEqual([]);
    // Nothing was begun, so nothing claims the name.
    await expect(readFile(f.receiptPath, "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
  }
});

it("changes nothing on a server that is no longer the one it proved", async () => {
  const f = await afterFirstPhase();
  const error = await caught(
    run(f, async () => {
      f.state.serverIdentity = "25b19659-0295-11f2-a0a4-fe0041bd4745";
    }),
  );
  expect(error).toBeInstanceOf(AggregateError);
  expect(error.errors[0].message).toContain("stage=postcondition");
  expect(f.state.statements).toEqual(["unlock"]);
});

it("locks its own account even when another appears under its name, and reports the phase unconfirmed", async () => {
  const f = await afterFirstPhase();
  const error = await caught(
    run(f, async () => {
      f.state.accounts.push({ ...f.account(), host: "localhost" });
    }),
  );
  expect(error).toBeInstanceOf(AggregateError);
  expect(error.errors[0].message).toContain("stage=postcondition");
  expect(f.state.statements).toEqual(["unlock", "lock"]);
  expect(f.account()).toMatchObject({ host: "%", locked: true });

  // Its own account is gone and another host's stands in its place: nothing to lock.
  const replaced = await afterFirstPhase();
  const second = await caught(
    run(replaced, async () => {
      replaced.account().host = "localhost";
    }),
  );
  expect(second).toBeInstanceOf(AggregateError);
  expect(second.message).not.toContain("PRIVATE");
  expect(replaced.state.statements).toEqual(["unlock"]);
});

it("reports cleanup as unconfirmed when its last proof finds a session, an open account or another server", async () => {
  for (const spoil of [
    (s) => (s.sessions = ["55"]),
    (s) => (s.accounts[0].locked = false),
    (s) => (s.serverIdentity = "25b19659-0295-11f2-a0a4-fe0041bd4745"),
  ]) {
    const f = await afterFirstPhase();
    let spoiled = false;
    f.state.watch = (statement) => {
      // Everything looks ended until the proof that follows the lock.
      if (
        f.state.statements.at(-1) !== "lock" ||
        !statement.startsWith("SELECT 'server'")
      )
        return;
      spoiled = true;
      spoil(f.state);
    };
    const error = await caught(run(f));
    expect(spoiled).toBe(true);
    expect(error).toBeInstanceOf(AggregateError);
    expect(error.errors).toEqual([]);
    expect(readKnexFailure(error)?.primary).toEqual({
      phase: "worker",
      stage: "cleanup",
      reason: "cleanup-unconfirmed",
    });
    expect(f.state.statements).toEqual(["unlock", "lock"]);
  }
});

it("never puts a session id it does not recognize into a statement", async () => {
  const f = await afterFirstPhase();
  let now = 1_000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  f.state.watch = (statement, script) => {
    // Only the list read while sessions are being ended carries the odd id.
    if (
      f.state.statements.at(-1) === "lock" &&
      script.length === 1 &&
      statement.startsWith("SELECT 'session'")
    )
      f.state.sessions = ["41; DROP DATABASE my_app"];
  };
  const error = await caught(
    run(f, undefined, {
      pause: async (milliseconds) => {
        now += milliseconds + KNEX_MYSQL_SESSION_END_MILLISECONDS;
      },
    }),
  );
  expect(error).toBeInstanceOf(AggregateError);
  expect(f.state.unexpected).toEqual([]);
  expect(f.state.statements).toEqual(["unlock", "lock"]);
});

it("stops sending SQL the moment the verified target changes", async () => {
  const f = await afterFirstPhase();
  const error = await caught(
    run(f, async () => {
      f.state.target = "d".repeat(64);
    }),
  );
  // Neither the proof after the work nor the cleanup reaches another container.
  expect(error).toBeInstanceOf(AggregateError);
  expect(error.errors[0].message).toContain("stage=sql-binding-or-result");
  expect(f.state.statements).toEqual(["unlock"]);
  expect(f.state.scripts).toBe(2);
});

it("refuses output that is not exactly what its script asks for", async () => {
  for (const spoil of [
    (s) => s.extraRows.push("server\t05b19659-0295-11f2-a0a4-fe0041bd4745"),
    (s) => s.extraRows.push("note\tanything"),
    (s) => s.extraRows.push("count\ttablePrivileges\t0"),
    (s) => s.extraRows.push("count\tunknownCount\t0"),
    (s) => s.extraRows.push("session\t0x10"),
    (s) => s.extraRows.push("global\tUSAGE"),
    (s) => s.extraRows.push(""),
    (s) => (s.serverIdentity = "not-a-server-identity"),
    (s) => (s.counts.proxies = "many"),
    (s) => (s.counts.proxies = "01"),
    (s) => (s.settings.localInfile = "0\t0"),
    (s) => s.extraRows.push("account\t%\tcaching_sha2_password"),
    (s) => s.extraRows.push("schema\tmy\\_app\tSELECT"),
    (s) => s.extraRows.push("session\t41\t42"),
    (s) => s.extraRows.push("setting\tsqlMode\tANSI"),
    (s) => s.extraRows.push("setting\tlocalInfile\t0"),
    // A row the script asks for is missing: nothing is read as zero by default.
    (s) => (s.omit = (statement) => statement.includes("'tablePrivileges'")),
    (s) => (s.omit = (statement) => statement.includes("'localInfile'")),
    (s) => (s.omit = (statement) => statement.startsWith("SELECT 'server'")),
    // A row under another name does not stand in for the one that was asked for.
    (s) => {
      s.omit = (statement) => statement.includes("'tablePrivileges'");
      s.extraRows.push("count\ttablePrivilege\t0");
    },
    (s) => {
      s.omit = (statement) => statement.includes("'localInfile'");
      s.extraRows.push("setting\tlocalInfiles\t0");
    },
    (s) => (s.serverIdentity = `${ENGINES.mysql.serverIdentity}\textra`),
  ]) {
    const f = await fixture();
    spoil(f.state);
    const error = await caught(run(f));
    expect(error.message).toContain("stage=identity");
    expect(f.state.statements).toEqual([]);
  }
  // MariaDB's identity is not accepted from a MySQL server, nor the other way round.
  const crossed = await fixture("mysql");
  crossed.state.serverIdentity = ENGINES.mariadb.serverIdentity;
  expect((await caught(run(crossed))).message).toContain("stage=identity");
});

it("lets the same phase nest and refuses any other binding while one is open", async () => {
  const f = await afterFirstPhase();
  const outer = await run(f, async (credentials) => {
    const inner = await run(f, async (again) => again);
    expect(inner).toBe(credentials);
    for (const overrides of [
      { phase: "verify" },
      { projectId: "other" },
      { database: "other" },
      { runtimeWorkdir: `${f.root}/other` },
      { assertOwnedTarget: () => "d".repeat(64) },
    ]) {
      const error = await caught(run(f, async () => "inner", overrides));
      expect(error.message).toContain("stage=nested-binding");
    }
    return "outer";
  });
  expect(outer).toBe("outer");
  // One unlock and one lock: no nested call touched the account.
  expect(f.state.statements).toEqual(["unlock", "lock"]);
});

it("refuses an unknown phase, engine or database name before it reads anything", async () => {
  const f = await fixture();
  const phase = await caught(run(f, undefined, { phase: "application" }));
  expect(phase.message).toContain("phase=unknown stage=invalid-phase");
  expect(readKnexFailure(phase)?.primary).toEqual({
    phase: "unknown",
    stage: "invalid-phase",
    reason: "guard-refused",
  });
  for (const overrides of [
    { engine: "postgresql" },
    { engine: "constructor" },
    { database: "my-app" },
    { database: "app`; DROP" },
    { database: "a".repeat(33) },
  ])
    expect((await caught(run(f, undefined, overrides))).message).toContain(
      "stage=nested-binding",
    );
  expect(f.state.scripts).toBe(0);
});

it("runs the full ownership proof before it binds a target", async () => {
  const f = await fixture();
  const order = [];
  await run(f, async () => void order.push("work"), {
    verifyTarget: async () => {
      order.push("verify");
      expect(f.state.scripts).toBe(0);
      return containerId;
    },
  });
  expect(order).toEqual(["verify", "work"]);
  const refused = new Error("not the owned container");
  const error = await caught(
    run(f, undefined, {
      verifyTarget: async () => {
        throw refused;
      },
    }),
  );
  expect(error).toBe(refused);
  expect(readKnexFailure(error)?.primary).toMatchObject({ stage: "admission" });
});

it("refuses to go on past its deadline and still locks the account", async () => {
  const f = await afterFirstPhase();
  let now = 5_000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const error = await caught(
    run(f, async () => {
      expect(currentKnexSqlRemainingMs()).toBe(120_000);
      now += 120_000;
      expect(() => currentKnexSqlRemainingMs()).toThrow(/deadline expired/u);
      // A nested call is refused before it proves or runs anything.
      const proof = vi.fn(async () => containerId);
      const nested = await caught(
        run(f, async () => "inner", { verifyTarget: proof }),
      );
      expect(nested.message).toContain("deadline expired");
      expect(proof).not.toHaveBeenCalled();
    }),
  );
  expect(error.message).toContain("deadline expired");
  expect(readKnexFailure(error)?.primary).toEqual({
    phase: "worker",
    stage: "postcondition",
    reason: "deadline",
  });
  expect(f.state.statements).toEqual(["unlock", "lock"]);
  expect(f.account().locked).toBe(true);
});

it("starts no work when its deadline passes while the account is being opened", async () => {
  const f = await afterFirstPhase();
  let now = 5_000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  f.state.watch = (statement) => {
    if (statement.endsWith("ACCOUNT UNLOCK;")) now += 120_000;
  };
  let worked = false;
  const error = await caught(run(f, async () => (worked = true)));
  expect(worked).toBe(false);
  expect(readKnexFailure(error)?.primary).toMatchObject({
    phase: "worker",
    reason: "deadline",
  });
  expect(f.state.statements).toEqual(["unlock", "lock"]);
  expect(f.account().locked).toBe(true);
});

it("sends nothing when its deadline passes while the target is being proven", async () => {
  const f = await afterFirstPhase();
  let now = 5_000,
    armed = false;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const error = await caught(
    run(f, async () => void (armed = true), {
      assertOwnedTarget: () => {
        if (armed) {
          armed = false;
          now += 120_000;
        }
        return containerId;
      },
    }),
  );
  expect(readKnexFailure(error)?.primary).toEqual({
    phase: "worker",
    stage: "postcondition",
    reason: "deadline",
  });
  // Two scripts before the work and four to lock up after it: the proof between was never sent.
  expect(f.state.scripts).toBe(6);
  expect(f.state.statements).toEqual(["unlock", "lock"]);
});

it("locks the account when the operation is cancelled during the work", async () => {
  const f = await afterFirstPhase();
  const signals = new EventEmitter();
  const error = await caught(
    runWithOperationCancellation({
      signalTarget: signals,
      input: null,
      task: () =>
        run(f, async () => {
          signals.emit("SIGINT");
          throwIfOperationCancelled();
        }),
    }),
  );
  expect(error.message).toContain("cancelled by SIGINT");
  expect(f.state.statements).toEqual(["unlock", "lock"]);
  expect(f.account().locked).toBe(true);
});

it("keeps passwords out of every message", async () => {
  const f = await afterFirstPhase();
  let password;
  f.state.failing = (statement) =>
    password !== undefined && statement.startsWith("SELECT 'server'");
  const error = await caught(
    run(f, async (credentials) => {
      password = credentials.password;
    }),
  );
  const told = JSON.stringify([
    error.message,
    ...(error.errors ?? []).map((inner) => inner.message),
    readKnexFailure(error),
  ]);
  expect(told).not.toContain(password);
  expect(told).not.toContain("PRIVATE");
  expect(told).not.toMatch(/[a-f0-9]{64}/u);
});

describe("ending one session the worker left open", () => {
  const LIST = `SET SESSION sql_mode='';\nSELECT 'session', ID FROM information_schema.PROCESSLIST WHERE USER = '${name}';`;
  /** A server that lists the account's sessions and ends one when it is asked to. */
  const server = (
    sessions,
    onKill = (id) => {
      sessions.splice(sessions.indexOf(id), 1);
    },
  ) => {
    const scripts = [];
    return {
      scripts,
      runSql: async (sql) => {
        scripts.push(sql);
        if (sql === LIST)
          return sessions.map((id) => `session\t${id}\n`).join("");
        const [, id] = /^KILL ([1-9][0-9]*);$/u.exec(sql) ?? [];
        if (!id) throw new Error("A script nothing asked for");
        return onKill(id) ?? "";
      },
    };
  };
  const end = (f, sessionId, pause = async () => {}) =>
    endKnexMysqlAccountSession({
      projectId,
      sessionId,
      runSql: f.runSql,
      pause,
    });

  it("says a session the server no longer lists is gone, and ends nothing", async () => {
    const f = server(["41"]);
    expect(await end(f, 7)).toBe(true);
    expect(f.scripts).toEqual([LIST]);
  });

  it("ends a listed session, leaves the account's others alone and confirms it left the list", async () => {
    const sessions = ["41", "42"];
    const f = server(sessions);
    const pauses = [];
    expect(
      await end(f, 41, async (milliseconds) => {
        pauses.push(milliseconds);
      }),
    ).toBe(true);
    expect(f.scripts).toEqual([LIST, "KILL 41;", LIST]);
    expect(sessions).toEqual(["42"]);
    expect(pauses).toEqual([100]);
  });

  it("takes the largest connection id a server gives", async () => {
    const f = server(["4294967295"]);
    expect(await end(f, 4294967295)).toBe(true);
    expect(f.scripts).toEqual([LIST, "KILL 4294967295;", LIST]);
  });

  it("lists again when the session ends by itself and its kill fails", async () => {
    const sessions = ["41"];
    const f = server(sessions, () => {
      sessions.length = 0;
      throw new Error("ERROR 1094 (HY000): Unknown thread id: 41");
    });
    expect(await end(f, 41)).toBe(true);
    expect(f.scripts).toEqual([LIST, "KILL 41;", LIST]);
  });

  it("gives up after its bound when the session will not end", async () => {
    let now = 1_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const f = server(["41"], () => "");
    let pauses = 0;
    expect(
      await end(f, 41, async (milliseconds) => {
        pauses++;
        now += milliseconds + KNEX_MYSQL_SESSION_END_MILLISECONDS / 4;
      }),
    ).toBe(false);
    expect(pauses).toBe(4);
    expect(f.scripts.filter((sql) => sql === "KILL 41;")).toHaveLength(4);
    expect(f.scripts.at(-1)).toBe(LIST);
  });

  it.each([
    [0],
    [-41],
    [1.5],
    [Number.NaN],
    [4294967296],
    [Number.POSITIVE_INFINITY],
    ["41"],
    [undefined],
  ])("refuses a session id of %s without sending any SQL", async (id) => {
    const f = server(["41"]);
    expect(await end(f, id)).toBe(false);
    expect(f.scripts).toEqual([]);
  });

  it.each([
    ["a row under another tag", "other\t41\n"],
    ["a row with no id", "session\n"],
    ["a row with more than an id", "session\t41\t42\n"],
    ["an id that is not a number", "session\t41; DROP DATABASE my_app\n"],
    ["an id that starts with zero", "session\t041\n"],
    ["a warning before the rows", "Warning: Using a password\nsession\t41\n"],
  ])("says no to %s in the list, and ends nothing", async (_, listed) => {
    const scripts = [];
    expect(
      await endKnexMysqlAccountSession({
        projectId,
        sessionId: 41,
        runSql: async (sql) => {
          scripts.push(sql);
          return listed;
        },
        pause: async () => {},
      }),
    ).toBe(false);
    expect(scripts).toEqual([LIST]);
  });

  it("hands on a list the administrator could not run", async () => {
    const failure = new AggregateError([], "The MySQL command was lost.");
    await expect(
      endKnexMysqlAccountSession({
        projectId,
        sessionId: 41,
        runSql: async () => {
          throw failure;
        },
        pause: async () => {},
      }),
    ).rejects.toBe(failure);
  });
});
