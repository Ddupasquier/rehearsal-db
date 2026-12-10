import { readKnexFailure } from "../../../../../dist/src/runtime/migrations/native/knex/knex_failure_diagnostic.mjs";
import { configureKnexApplication } from "../../../../../dist/src/targets/native/knex/knex_application_configuration.mjs";
import { performance } from "node:perf_hooks";
import { mkdtemp, rm, readFile, chmod } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import {
  withKnexRestrictedRole,
  currentKnexSqlRemainingMs,
  currentKnexSqlSignal,
  currentKnexSqlCredentials,
} from "../../../../../dist/src/targets/native/knex/knex_restricted_role.mjs";
import { EventEmitter } from "node:events";
import {
  runWithOperationCancellation,
  throwIfOperationCancelled,
} from "../../../../../dist/src/shared/cancellation.mjs";
const roots = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
const fixture = async () => {
  const root = await mkdtemp(join(tmpdir(), "knex-role-"));
  roots.push(root);
  await chmod(root, 0o700);
  const state = {
    authentications: 0,
    sessions: 0,
    terminations: 0,
    createdOid: 20000,
    oid: null,
    parameter: false,
    systemIdentifier: "1234567890123456789",
    databaseOid: 5,
    login: false,
    password: false,
    secret: null,
    mutations: [],
    unsafe: false,
    schemaCreate: false,
    activateFailure: false,
  };
  const options = {
    projectId: "safe-project",
    generationId: "synthetic-generation-1",
    authenticateApplication: (credentials) => {
      state.authentications++;
      if (!state.login || state.secret !== credentials.password)
        throw Error("Authentication refused");
    },
    database: "postgres",
    runtimeWorkdir: root,
    assertOwnedTarget: () => "a".repeat(64),
    runSql: (qualifiedQuery) => {
      const query = qualifiedQuery.replaceAll("pg_catalog.", "");
      if (query.includes("json_build_object('systemIdentifier'"))
        return JSON.stringify({
          systemIdentifier: state.systemIdentifier,
          databaseOid: state.databaseOid,
          roleOid: state.oid,
        });
      if (query.includes("json_build_object('roles'"))
        return JSON.stringify({
          roles: 1,
          memberships: 0,
          definers: 0,
          extensions: 0,
          foreignServers: 0,
          foreignWrappers: 0,
          unsafeFunctions: 0,
          databaseCreate: state.unsafe,
          schemaCreate: state.schemaCreate,
        });
      if (query.startsWith("select has_parameter_privilege"))
        return state.parameterReply ?? (state.parameter ? "true" : "false");
      if (query.startsWith("grant set on parameter")) {
        state.parameter = true;
        return "";
      }
      if (query.startsWith("revoke set on parameter")) {
        state.parameter = false;
        return "";
      }
      if (query.startsWith("grant select")) return "";
      if (query.startsWith("select count(*)::text from pg_authid"))
        return !state.login && !state.password && state.sessions === 0
          ? "1"
          : "0";
      if (query.startsWith("select count(*)::text from pg_stat_activity"))
        return String(state.sessions);
      state.mutations.push(query.split(" ")[0]);
      if (query.startsWith("create role")) {
        state.oid = state.createdOid;
        return "";
      }
      if (query.includes(" nologin password null")) {
        if (query.includes("pg_terminate_backend")) {
          state.sessions = 0;
          state.terminations++;
        }
        state.login = state.password = false;
        return "";
      }
      if (query.includes(" login password")) {
        state.secret =
          query.match(/login password '([a-f0-9]{64})'/)?.[1] ?? null;
        state.login = state.password = true;
        if (state.activateFailure) throw Error("PRIVATE_PASSWORD_CANARY");
        return "";
      }
      if (query.startsWith("grant connect")) return "";
      throw Error("Unexpected fake SQL");
    },
  };
  return { root, state, options };
};
it("creates private OID/cluster receipt, rotates only owned restricted credential and disables it after work", async () => {
  const f = await fixture();
  let calls = 0;
  const work = async (c) => {
    calls++;
    expect(c.user).toMatch(/^rehearsal_knex_[a-f0-9]{16}$/);
    expect(c.password).toMatch(/^[a-f0-9]{64}$/);
    expect(f.state.login).toBe(true);
    return "done";
  };
  expect(await withKnexRestrictedRole({ ...f.options, work })).toBe("done");
  expect(f.state.login).toBe(false);
  expect(f.state.password).toBe(false);
  const receipt = JSON.parse(
    await readFile(join(f.root, "knex-role.json"), "utf8"),
  );
  expect(receipt.roleOid).toBe(20000);
  expect(Object.keys(receipt)).not.toContain("password");
  expect(
    await withKnexRestrictedRole({
      ...f.options,
      assertOwnedTarget: () => "b".repeat(64),
      work,
    }),
  ).toBe("done");
  expect(calls).toBe(2);
  expect(f.state.mutations).not.toContain("revoke");
});
it("refuses unknown same-name role before any grants/password/session mutations", async () => {
  const f = await fixture();
  f.state.oid = 9000;
  await expect(
    withKnexRestrictedRole({
      ...f.options,
      work: () => {
        throw Error("MUST_NOT_RUN");
      },
    }),
  ).rejects.toThrow(/unsafe/);
  expect(f.state.mutations).toEqual([]);
});
it("refuses changed database cluster and preserves the known role", async () => {
  const f = await fixture();
  await withKnexRestrictedRole({ ...f.options, work: async () => {} });
  f.state.systemIdentifier = "999999";
  f.state.mutations = [];
  await expect(
    withKnexRestrictedRole({
      ...f.options,
      work: async () => {
        throw Error("MUST_NOT_RUN");
      },
    }),
  ).rejects.toThrow();
  expect(f.state.mutations).toEqual([]);
});
it("refuses unsafe PUBLIC effective privileges without changing PUBLIC ACLs", async () => {
  const f = await fixture();
  f.state.unsafe = true;
  await expect(
    withKnexRestrictedRole({
      ...f.options,
      work: async () => {
        throw Error("MUST_NOT_RUN");
      },
    }),
  ).rejects.toThrow();
  expect(f.state.login).toBe(false);
  expect(f.state.mutations).not.toContain("revoke");
  expect(f.state.mutations).not.toContain("grant");
});
it("cleans partial credential activation and never exposes raw SQL failure text", async () => {
  const f = await fixture();
  f.state.activateFailure = true;
  let error;
  try {
    await withKnexRestrictedRole({
      ...f.options,
      work: async () => {
        throw Error("MUST_NOT_RUN");
      },
    });
  } catch (e) {
    error = e;
  }
  expect(error).toBeTruthy();
  expect(String(error)).not.toContain("PRIVATE_PASSWORD_CANARY");
  expect(JSON.stringify(error)).not.toContain("PRIVATE_PASSWORD_CANARY");
  expect(f.state.login).toBe(false);
  expect(f.state.password).toBe(false);
});
it("refuses nonprivate receipts and active owned role without password/session changes", async () => {
  const f = await fixture();
  await withKnexRestrictedRole({ ...f.options, work: async () => {} });
  await chmod(join(f.root, "knex-role.json"), 0o644);
  f.state.mutations = [];
  await expect(
    withKnexRestrictedRole({ ...f.options, work: async () => {} }),
  ).rejects.toThrow();
  expect(f.state.mutations).toEqual([]);
  await chmod(join(f.root, "knex-role.json"), 0o600);
  f.state.login = true;
  await expect(
    withKnexRestrictedRole({ ...f.options, work: async () => {} }),
  ).rejects.toThrow();
  expect(f.state.mutations).toEqual([]);
});
it("cancellation shields only owned credential/backend cleanup instead of leaving the role active", async () => {
  const f = await fixture(),
    signals = new EventEmitter(),
    original = f.options.runSql;
  await expect(
    runWithOperationCancellation({
      signalTarget: signals,
      input: null,
      task: async () =>
        withKnexRestrictedRole({
          ...f.options,
          runSql: (sql) => {
            throwIfOperationCancelled();
            return original(sql);
          },
          work: async () => {
            signals.emit("SIGINT");
            throwIfOperationCancelled();
          },
        }),
    }),
  ).rejects.toThrow();
  expect(f.state.login).toBe(false);
  expect(f.state.password).toBe(false);
});

it("binds restore separately, limits parameter permission to work, then revokes and disables login", async () => {
  const f = await fixture();
  let user;
  await withKnexRestrictedRole({
    ...f.options,
    phase: "restore",
    work: async (credentials) => {
      user = credentials.user;
      expect(user).toMatch(/_restore$/);
      expect(f.state.parameter).toBe(true);
    },
  });
  expect(f.state.parameter).toBe(false);
  expect(f.state.login).toBe(false);
  const receipt = JSON.parse(
    await readFile(join(f.root, "knex-restore-role.json"), "utf8"),
  );
  expect(receipt.role).toBe(user);
  await expect(
    readFile(join(f.root, "knex-role.json"), "utf8"),
  ).rejects.toThrow();
});
it("revokes restore permission even when restricted work fails", async () => {
  const f = await fixture();
  await expect(
    withKnexRestrictedRole({
      ...f.options,
      phase: "restore",
      work: async () => {
        throw Error("untrusted failure");
      },
    }),
  ).rejects.toThrow();
  expect(f.state.parameter).toBe(false);
  expect(f.state.login).toBe(false);
});
it("retains only a successful application login, without restore permission or administrative identity", async () => {
  const f = await fixture();
  await withKnexRestrictedRole({
    ...f.options,
    phase: "application",
    work: async (c) => {
      expect(c.user).toMatch(/_application$/);
      expect(f.state.parameter).toBe(false);
    },
  });
  expect(f.state.login).toBe(true);
  expect(f.state.parameter).toBe(false);
});

it("verification credentials cannot acquire restore permission or DML grants", async () => {
  const f = await fixture();
  const queries = [];
  const runSql = f.options.runSql;
  await withKnexRestrictedRole({
    ...f.options,
    phase: "verify",
    runSql: (sql) => {
      queries.push(sql);
      return runSql(sql);
    },
    work: async (c) => {
      expect(c.user).toMatch(/_verify$/);
    },
  });
  expect(queries.some((sql) => sql.startsWith("grant set"))).toBe(false);
  expect(
    queries.some((sql) => sql.startsWith("grant select on all tables")),
  ).toBe(true);
  expect(
    queries.some((sql) => sql.includes("grant select on all sequences")),
  ).toBe(true);
  expect(f.state.login).toBe(false);
});
it("an unsuccessful application activation revokes its credential instead of retaining login", async () => {
  const f = await fixture();
  await expect(
    withKnexRestrictedRole({
      ...f.options,
      phase: "application",
      work: async () => {
        throw Error("failure");
      },
    }),
  ).rejects.toThrow();
  expect(f.state.login).toBe(false);
});
it("unknown phase names are refused before target or administrator work", async () => {
  const f = await fixture();
  await expect(
    withKnexRestrictedRole({
      ...f.options,
      phase: "../../foreign",
      work: async () => {
        throw Error("must not run");
      },
    }),
  ).rejects.toThrow();
  expect(f.state.mutations).toEqual([]);
});

it("reuses and authenticates the exact application password across repeated start/verify phases without rotation", async () => {
  const f = await fixture();
  const seen = [];
  const work = async (c) => seen.push({ ...c });
  await withKnexRestrictedRole({ ...f.options, phase: "application", work });
  const first = await readFile(
    join(f.root, "knex-application-credential.json"),
    "utf8",
  );
  f.state.mutations = [];
  await withKnexRestrictedRole({ ...f.options, phase: "application", work });
  expect(seen[1]).toEqual(seen[0]);
  expect(f.state.authentications).toBe(2);
  expect(f.state.mutations).not.toContain("set");
  expect(
    await readFile(join(f.root, "knex-application-credential.json"), "utf8"),
  ).toBe(first);
  expect(f.state.login).toBe(true);
});
it("refuses generation drift or failed authentication without rotating or disabling a live application credential", async () => {
  const f = await fixture();
  await withKnexRestrictedRole({
    ...f.options,
    phase: "application",
    work: async () => {},
  });
  const secret = f.state.secret;
  const rejectedWork = vi.fn(async () => undefined);
  f.state.mutations = [];
  await expect(
    withKnexRestrictedRole({
      ...f.options,
      phase: "application",
      generationId: "different-generation",
      work: async () => {},
    }),
  ).rejects.toThrow();
  expect(f.state.mutations).toEqual([]);
  await expect(
    withKnexRestrictedRole({
      ...f.options,
      phase: "application",
      authenticateApplication: () => {
        throw Error("refused");
      },
      work: rejectedWork,
    }),
  ).rejects.toThrow();
  expect(rejectedWork).not.toHaveBeenCalled();
  expect(f.state.login).toBe(true);
  expect(f.state.secret).toBe(secret);
  expect(f.state.mutations).not.toContain("set");
});

it("does not repair a forged stored application password or revoke the still-live original", async () => {
  const f = await fixture();
  await withKnexRestrictedRole({
    ...f.options,
    phase: "application",
    work: async () => {},
  });
  const path = join(f.root, "knex-application-credential.json"),
    original = JSON.parse(await readFile(path, "utf8")),
    forged = { ...original, password: "e".repeat(64) };
  const { writeFile } = await import("node:fs/promises");
  await writeFile(path, JSON.stringify(forged));
  f.state.mutations = [];
  const rejectedWork = vi.fn(async () => undefined);
  await expect(
    withKnexRestrictedRole({
      ...f.options,
      phase: "application",
      work: rejectedWork,
    }),
  ).rejects.toThrow();
  expect(rejectedWork).not.toHaveBeenCalled();
  expect(f.state.secret).toBe(original.password);
  expect(f.state.login).toBe(true);
  expect(f.state.mutations).not.toContain("set");
  expect(await readFile(path, "utf8")).toBe(JSON.stringify(forged));
});

it("inherits the earlier monotonic parent deadline for nested phases", async () => {
  const outer = await fixture(),
    inner = await fixture();
  let now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  await withKnexRestrictedRole({
    ...outer.options,
    work: async () => {
      expect(currentKnexSqlRemainingMs()).toBe(120000);
      now = 119000;
      await withKnexRestrictedRole({
        ...inner.options,
        phase: "verify",
        work: async () => {
          expect(currentKnexSqlRemainingMs()).toBe(2000);
          expect(currentKnexSqlSignal().aborted).toBe(false);
        },
      });
    },
  });
});
it("refuses expired work synchronously even when the abort timer has not fired, while still cleaning up", async () => {
  const f = await fixture();
  let now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  await expect(
    withKnexRestrictedRole({
      ...f.options,
      work: async () => {
        now = 121001;
        expect(currentKnexSqlSignal().aborted).toBe(false);
        expect(() => currentKnexSqlCredentials()).toThrow(/deadline expired/);
        try {
          currentKnexSqlCredentials();
        } catch (error) {
          expect(readKnexFailure(error)?.primary).toEqual({
            phase: "worker",
            stage: "execution",
            reason: "deadline",
          });
        }
      },
    }),
  ).rejects.toThrow(/deadline expired/);
  expect(f.state.login).toBe(false);
  expect(f.state.password).toBe(false);
});

it("captures the persistent application environment before entering an ephemeral configuration query role", async () => {
  const app = await fixture(),
    query = await fixture();
  query.state.createdOid = 20001;
  let published;
  await withKnexRestrictedRole({
    ...app.options,
    phase: "application",
    work: async () => {
      const captured = currentKnexSqlCredentials();
      const environment = await configureKnexApplication({
        captureEnvironment: () => ({
          user: captured.user,
          password: captured.password,
          databaseUrl: `postgresql://${captured.user}@127.0.0.1/owned`,
        }),
        withQueryPhase: (work) =>
          withKnexRestrictedRole({
            ...query.options,
            phase: "application_query",
            work,
          }),
        configure: (env) => {
          expect(Object.isFrozen(env)).toBe(true);
          expect(env.user).toBe(captured.user);
          expect(currentKnexSqlCredentials().user).toMatch(
            /_application_query$/,
          );
          expect(currentKnexSqlCredentials().user).not.toBe(env.user);
          query.state.sessions = 1;
          return { value: "configured" };
        },
        publish: async (env, result) => {
          expect(currentKnexSqlCredentials().user).toBe(captured.user);
          expect(query.state.login).toBe(false);
          published = { env, result };
        },
      });
      expect(environment.user).toBe(captured.user);
      expect(published.env).toBe(environment);
    },
  });
  expect(query.state.sessions).toBe(0);
  expect(query.state.terminations).toBeGreaterThan(0);
  expect(app.state.login).toBe(true);
});
it("tears down failed Core application queries without rotating credentials or terminating prior application sessions", async () => {
  const app = await fixture(),
    query = await fixture();
  query.state.createdOid = 20001;
  await withKnexRestrictedRole({
    ...app.options,
    phase: "application",
    work: async () => {},
  });
  app.state.sessions = 2;
  const secret = app.state.secret,
    credential = await readFile(
      join(app.root, "knex-application-credential.json"),
      "utf8",
    ),
    publish = vi.fn();
  await expect(
    withKnexRestrictedRole({
      ...app.options,
      phase: "application",
      work: async () =>
        configureKnexApplication({
          captureEnvironment: () => ({ ...currentKnexSqlCredentials() }),
          withQueryPhase: (work) =>
            withKnexRestrictedRole({
              ...query.options,
              phase: "application_query",
              work,
            }),
          configure: (env) => {
            expect(env.user).toMatch(/_application$/);
            expect(currentKnexSqlCredentials().user).toMatch(
              /_application_query$/,
            );
            query.state.sessions = 1;
            throw Error("simulated query timeout");
          },
          publish,
        }),
    }),
  ).rejects.toThrow(/simulated query timeout/);
  expect(publish).not.toHaveBeenCalled();
  expect(query.state.login).toBe(false);
  expect(query.state.sessions).toBe(0);
  expect(query.state.terminations).toBeGreaterThan(0);
  expect(app.state.login).toBe(true);
  expect(app.state.sessions).toBe(2);
  expect(app.state.secret).toBe(secret);
  expect(
    await readFile(join(app.root, "knex-application-credential.json"), "utf8"),
  ).toBe(credential);
});

it("refuses inherited PUBLIC schema CREATE for Core application queries without rewriting application ACLs", async () => {
  const f = await fixture();
  f.state.schemaCreate = true;
  const work = vi.fn(async () => undefined);
  await expect(
    withKnexRestrictedRole({ ...f.options, phase: "application_query", work }),
  ).rejects.toThrow();
  expect(work).not.toHaveBeenCalled();
  expect(f.state.schemaCreate).toBe(true);
  expect(f.state.login).toBe(false);
});

it.each([
  "f",
  "t",
  "FALSE",
  "TRUE",
  "0",
  "1",
  "",
  "false\nfalse",
  "PRIVATE_BOOLEAN_CANARY",
])(
  "refuses noncanonical boolean-text privilege result %j before restricted work",
  async (value) => {
    const f = await fixture();
    f.state.parameterReply = value;
    const work = vi.fn(async () => "must not run");
    await expect(
      withKnexRestrictedRole({ ...f.options, work }),
    ).rejects.toThrow();
    expect(work).not.toHaveBeenCalled();
    expect(f.state.login).toBe(false);
    expect(f.state.password).toBe(false);
  },
);
it("refuses a genuinely true preexisting restore grant rather than changing it", async () => {
  const f = await fixture();
  f.state.parameter = true;
  const work = vi.fn(async () => "must not run");
  await expect(withKnexRestrictedRole({ ...f.options, work })).rejects.toThrow(
    /unsafe/u,
  );
  expect(work).not.toHaveBeenCalled();
  expect(f.state.parameter).toBe(true);
  expect(f.state.login).toBe(false);
});

it.each([
  [
    "identity",
    (f) => {
      f.state.systemIdentifier = "PRIVATE_PROOF_CANARY";
    },
  ],
  [
    "parameter-before",
    (f) => {
      f.state.parameterReply = "PRIVATE_PROOF_CANARY";
    },
  ],
  [
    "effective-privileges",
    (f) => {
      f.state.unsafe = true;
    },
  ],
])(
  "labels successful-query invalid %s proof without exposing its values",
  async (stage, change) => {
    const f = await fixture();
    change(f);
    const work = vi.fn();
    await expect(
      withKnexRestrictedRole({ ...f.options, work }),
    ).rejects.toThrow(`[knex-proof phase=worker stage=${stage}]`);
    expect(work).not.toHaveBeenCalled();
    try {
      await withKnexRestrictedRole({ ...f.options, work });
    } catch (error) {
      expect(error.message).not.toContain("PRIVATE_PROOF_CANARY");
    }
  },
);
it("distinguishes post-work privilege proof and keeps invalid phase private", async () => {
  const f = await fixture();
  await expect(
    withKnexRestrictedRole({
      ...f.options,
      work: async () => {
        f.state.unsafe = true;
      },
    }),
  ).rejects.toThrow("[knex-proof phase=worker stage=postcondition]");
  await expect(
    withKnexRestrictedRole({
      ...f.options,
      phase: "PRIVATE_PHASE_CANARY",
      work: vi.fn(),
    }),
  ).rejects.toThrow("[knex-proof phase=unknown stage=invalid-phase]");
  try {
    await withKnexRestrictedRole({
      ...f.options,
      phase: "PRIVATE_PHASE_CANARY",
      work: vi.fn(),
    });
  } catch (error) {
    expect(error.message).not.toContain("PRIVATE_PHASE_CANARY");
  }
});

it("closes worker credentials before sibling phases and gives each its own unchanged budget", async () => {
  const phases = ["worker", "verify", "restore", "application"];
  const fixtures = await Promise.all(phases.map(() => fixture()));
  let now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  for (let index = 0; index < phases.length; index++) {
    const f = fixtures[index];
    if (index) {
      expect(fixtures[0].state.login).toBe(false);
      expect(fixtures[0].state.password).toBe(false);
      expect(() => currentKnexSqlCredentials()).toThrow(
        /authentication is required/,
      );
    }
    await withKnexRestrictedRole({
      ...f.options,
      phase: phases[index],
      work: async () => {
        expect(currentKnexSqlRemainingMs()).toBe(120000);
        now += 119000;
        expect(currentKnexSqlRemainingMs()).toBe(1000);
      },
    });
    if (phases[index] !== "application") expect(f.state.login).toBe(false);
  }
  expect(now).toBe(477000);
  expect(fixtures[2].state.parameter).toBe(false);
  expect(fixtures[3].state.login).toBe(true);
});

it("keeps unrelated abort failures unclassified rather than declaring a deadline", async () => {
  const f = await fixture();
  const error = new Error("PRIVATE_ABORT_NOT_A_DEADLINE");
  await expect(
    withKnexRestrictedRole({
      ...f.options,
      phase: "verify",
      work: async () => {
        throw error;
      },
    }),
  ).rejects.toBe(error);
  expect(readKnexFailure(error)?.primary).toEqual({
    phase: "verify",
    stage: "execution",
    reason: "unclassified",
  });
  expect(JSON.stringify(readKnexFailure(error))).not.toContain("PRIVATE");
});

it("does not classify actual operation cancellation as a private-phase deadline", async () => {
  const f = await fixture(),
    signals = new EventEmitter();
  let observed;
  let final;
  try {
    await runWithOperationCancellation({
      signalTarget: signals,
      task: () =>
        withKnexRestrictedRole({
          ...f.options,
          phase: "verify",
          work: async () => {
            signals.emit("SIGINT");
            try {
              currentKnexSqlRemainingMs();
            } catch (error) {
              observed = error;
              throw error;
            }
          },
        }),
    });
  } catch (error) {
    final = error;
  }
  expect(observed).toBeDefined();
  expect(final).toBe(observed);
  expect(readKnexFailure(observed)?.primary).toEqual({
    phase: "verify",
    stage: "execution",
    reason: "unclassified",
  });
  expect(f.state.login).toBe(false);
});

it("records the actual private deadline signal and retains it before cleanup uncertainty", async () => {
  const f = await fixture(),
    deadline = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  const reason = new DOMException("PRIVATE_TIMER", "TimeoutError");
  let original;
  const runSql = f.options.runSql;
  let cleaning = false;
  let final;
  try {
    await withKnexRestrictedRole({
      ...f.options,
      phase: "verify",
      runSql: (sql) => {
        if (cleaning && sql.includes("pg_terminate_backend"))
          throw Error("PRIVATE_CLEANUP");
        return runSql(sql);
      },
      work: async () => {
        deadline.abort(reason);
        cleaning = true;
        try {
          currentKnexSqlRemainingMs();
        } catch (error) {
          original = error;
          throw error;
        }
      },
    });
  } catch (error) {
    final = error;
  }
  expect(original).toBe(reason);
  expect(final).toBeInstanceOf(AggregateError);
  expect(readKnexFailure(final)).toMatchObject({
    primary: { phase: "verify", stage: "execution", reason: "deadline" },
    cleanup: {
      phase: "verify",
      stage: "cleanup",
      reason: "cleanup-unconfirmed",
    },
  });
  expect(JSON.stringify(readKnexFailure(final))).not.toContain("PRIVATE");
});

const capturedFailure = async (task) => {
  try {
    await task();
  } catch (error) {
    return error;
  }
  throw Error("Expected owned phase refusal");
};
it("retains the actual proof checkpoint when admission expires before any role mutation", async () => {
  const f = await fixture();
  let now = 1000,
    workCalls = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const error = await capturedFailure(() =>
    withKnexRestrictedRole({
      ...f.options,
      phase: "application",
      assertOwnedTarget: () => {
        now = 121001;
        return "a".repeat(64);
      },
      work: async () => {
        workCalls++;
      },
    }),
  );
  expect(String(error)).toContain("privilege isolation");
  expect(readKnexFailure(error)?.primary).toEqual({
    phase: "application",
    stage: "identity",
    reason: "deadline",
  });
  expect(f.state.oid).toBeNull();
  expect(f.state.mutations).toEqual([]);
  expect(f.state.authentications).toBe(0);
  expect(workCalls).toBe(0);
});

it("labels completed admission expiry before authentication and does not start the callback", async () => {
  const f = await fixture();
  let now = 1000,
    workCalls = 0;
  const runSql = f.options.runSql;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const error = await capturedFailure(() =>
    withKnexRestrictedRole({
      ...f.options,
      phase: "application",
      runSql: (sql) => {
        const result = runSql(sql);
        if (sql.includes(" login password ")) now = 121001;
        return result;
      },
      work: async () => {
        workCalls++;
      },
    }),
  );
  expect(readKnexFailure(error)?.primary).toEqual({
    phase: "application",
    stage: "admission",
    reason: "deadline",
  });
  expect(f.state.authentications).toBe(0);
  expect(workCalls).toBe(0);
  expect(f.state.login).toBe(false);
});

it.each(["inside", "after"])(
  "records %s authentication expiry without starting application configuration",
  async (where) => {
    const f = await fixture();
    let now = 1000,
      workCalls = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const error = await capturedFailure(() =>
      withKnexRestrictedRole({
        ...f.options,
        phase: "application",
        authenticateApplication: (credentials) => {
          f.options.authenticateApplication(credentials);
          now = 121001;
          if (where === "inside") currentKnexSqlRemainingMs();
        },
        work: async () => {
          workCalls++;
        },
      }),
    );
    expect(readKnexFailure(error)?.primary).toEqual({
      phase: "application",
      stage: "authentication",
      reason: "deadline",
    });
    expect(f.state.authentications).toBe(1);
    expect(workCalls).toBe(0);
    expect(f.state.login).toBe(false);
  },
);

it("identifies credential capture separately from an expired nested entry", async () => {
  const app = await fixture();
  let now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const error = await capturedFailure(() =>
    withKnexRestrictedRole({
      ...app.options,
      phase: "application",
      work: async () => {
        now = 121001;
        currentKnexSqlCredentials();
      },
    }),
  );
  expect(readKnexFailure(error)?.primary).toEqual({
    phase: "application",
    stage: "application-credential",
    reason: "deadline",
  });
  expect(app.state.login).toBe(false);
});

it("refuses an expired parent at nested entry before any child admission or callback", async () => {
  const app = await fixture(),
    query = await fixture();
  let now = 1000,
    queryCalls = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const error = await capturedFailure(() =>
    withKnexRestrictedRole({
      ...app.options,
      phase: "application",
      work: async () => {
        now = 121001;
        await withKnexRestrictedRole({
          ...query.options,
          phase: "application_query",
          work: async () => {
            queryCalls++;
          },
        });
      },
    }),
  );
  expect(readKnexFailure(error)?.primary).toEqual({
    phase: "application",
    stage: "nested-binding",
    reason: "deadline",
  });
  expect(query.state.oid).toBeNull();
  expect(queryCalls).toBe(0);
  expect(app.state.login).toBe(false);
});

it("keeps a nested callback's inherited deadline before cleanup uncertainty", async () => {
  const app = await fixture(),
    query = await fixture();
  let now = 1000,
    queryCalls = 0,
    original;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const runSql = query.options.runSql;
  let cleaning = false;
  const error = await capturedFailure(() =>
    withKnexRestrictedRole({
      ...app.options,
      phase: "application",
      work: async () => {
        now = 119000;
        await withKnexRestrictedRole({
          ...query.options,
          phase: "application_query",
          runSql: (sql) => {
            if (cleaning && sql.includes("pg_terminate_backend"))
              throw Error("PRIVATE_CLEANUP");
            return runSql(sql);
          },
          work: async () => {
            queryCalls++;
            expect(currentKnexSqlRemainingMs()).toBe(2000);
            now = 121001;
            cleaning = true;
            try {
              currentKnexSqlRemainingMs();
            } catch (error) {
              original = error;
              throw error;
            }
          },
        });
      },
    }),
  );
  expect(error).toBeInstanceOf(AggregateError);
  expect(error.errors[0]).toBe(original);
  expect(readKnexFailure(error)).toMatchObject({
    primary: {
      phase: "application_query",
      stage: "execution",
      reason: "deadline",
    },
    cleanup: {
      phase: "application_query",
      stage: "cleanup",
      reason: "cleanup-unconfirmed",
    },
  });
  expect(queryCalls).toBe(1);
  expect(app.state.login).toBe(false);
  expect(JSON.stringify(readKnexFailure(error))).not.toContain("PRIVATE");
});

it("labels postcondition expiry only after the callback returns", async () => {
  const f = await fixture();
  let now = 1000,
    workCalls = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const error = await capturedFailure(() =>
    withKnexRestrictedRole({
      ...f.options,
      phase: "verify",
      work: async () => {
        workCalls++;
        now = 121001;
        return "done";
      },
    }),
  );
  expect(readKnexFailure(error)?.primary).toEqual({
    phase: "verify",
    stage: "postcondition",
    reason: "deadline",
  });
  expect(workCalls).toBe(1);
  expect(f.state.login).toBe(false);
});

it("runs the full asynchronous ownership proof before binding a phase target", async () => {
  const f = await fixture();
  const events = [];
  const result = await withKnexRestrictedRole({
    ...f.options,
    verifyTarget: async () => {
      events.push("verify");
      return "a".repeat(64);
    },
    assertOwnedTarget: () => {
      events.push("bind");
      return "a".repeat(64);
    },
    work: async () => "done",
  });
  expect(result).toBe("done");
  expect(events[0]).toBe("verify");
  expect(events).toContain("bind");
});

it("refuses before any role SQL when the ownership proof fails", async () => {
  const f = await fixture();
  await expect(
    withKnexRestrictedRole({
      ...f.options,
      verifyTarget: async () => {
        throw Error("Native PostgreSQL resources are unconfirmed.");
      },
      runSql: () => {
        throw Error("MUST_NOT_RUN");
      },
      work: () => {
        throw Error("MUST_NOT_RUN");
      },
    }),
  ).rejects.toThrow(/unconfirmed/);
  expect(f.state.mutations).toEqual([]);
});
