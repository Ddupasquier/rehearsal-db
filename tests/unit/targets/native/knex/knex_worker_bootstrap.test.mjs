/** Program text and inert control flow only: no SDK module, socket, migration or worker runs. */
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { createCleanProcessEnvironment } from "../../../../../dist/src/shared/process_environment.mjs";
import {
  KNEX_MYSQL_WORKER_BOOTSTRAP_SOURCE,
  KNEX_MYSQL_WORKER_CHILD_SOURCE,
  KNEX_WORKER_BOOTSTRAP_SOURCE,
  isolatedWorkerBootstrapSource,
} from "../../../../../dist/src/targets/native/knex/knex_worker_bootstrap.mjs";
import {
  KNEX_MYSQL_WORKER_PROGRAMS,
  KNEX_WORKER_PROGRAMS,
} from "../../../../../dist/src/targets/native/knex/knex_worker_programs.mjs";
import {
  createKnexWorkerHintCollector,
  projectKnexWorkerReportedHint,
} from "../../../../../dist/src/targets/native/knex/knex_worker_observation.mjs";

const UNIX_SOCKET =
  "await mkdir('/tmp/rehearsal-pg',{mode:448});await new Promise((ok,no)=>{server.once('error',no);server.listen('/tmp/rehearsal-pg/.s.PGSQL.5432',ok);});await chmod('/tmp/rehearsal-pg/.s.PGSQL.5432',384);";
const LOOPBACK =
  "await new Promise((ok,no)=>{server.once('error',no);server.listen(3306,'127.0.0.1',ok);});";
const program = (programs, name) =>
  new Map(programs.map(([file, text]) => [file, text])).get(name);

it("keeps the PostgreSQL bootstrap on its private Unix socket by default", () => {
  expect(isolatedWorkerBootstrapSource(["knexDirectory"])).toBe(
    KNEX_WORKER_BOOTSTRAP_SOURCE,
  );
  expect(isolatedWorkerBootstrapSource(["knexDirectory"], "postgresql")).toBe(
    KNEX_WORKER_BOOTSTRAP_SOURCE,
  );
  expect(KNEX_WORKER_BOOTSTRAP_SOURCE).toContain(UNIX_SOCKET);
  expect(KNEX_WORKER_BOOTSTRAP_SOURCE).not.toContain("127.0.0.1");
  expect(KNEX_WORKER_BOOTSTRAP_SOURCE.split("server.listen(")).toHaveLength(2);
});

it("listens only on the worker's own loopback interface for MySQL drivers and changes nothing else", () => {
  expect(isolatedWorkerBootstrapSource(["knexDirectory"], "mysql")).toBe(
    KNEX_MYSQL_WORKER_BOOTSTRAP_SOURCE,
  );
  expect(KNEX_MYSQL_WORKER_BOOTSTRAP_SOURCE).toContain(LOOPBACK);
  expect(KNEX_MYSQL_WORKER_BOOTSTRAP_SOURCE).not.toContain(".s.PGSQL");
  expect(KNEX_MYSQL_WORKER_BOOTSTRAP_SOURCE).not.toContain("0.0.0.0");
  expect(
    KNEX_MYSQL_WORKER_BOOTSTRAP_SOURCE.split("server.listen("),
  ).toHaveLength(2);
  // The account, folder, frame, connection and output limits are the shared ones.
  expect(
    KNEX_MYSQL_WORKER_BOOTSTRAP_SOURCE.replace(LOOPBACK, UNIX_SOCKET),
  ).toBe(KNEX_WORKER_BOOTSTRAP_SOURCE);
});

it("refuses a listener it does not know", () => {
  for (const listener of ["sqlite", "", "__proto__", "toString", null])
    expect(() =>
      isolatedWorkerBootstrapSource(["knexDirectory"], listener),
    ).toThrow(/unsupported/);
});

it("parses the three MySQL worker programs without executing them and shares the frame protocol", () => {
  expect(KNEX_MYSQL_WORKER_PROGRAMS.map(([name]) => name)).toEqual([
    "bootstrap.mjs",
    "child.mjs",
    "protocol.mjs",
  ]);
  expect(program(KNEX_MYSQL_WORKER_PROGRAMS, "bootstrap.mjs")).toBe(
    KNEX_MYSQL_WORKER_BOOTSTRAP_SOURCE,
  );
  expect(program(KNEX_MYSQL_WORKER_PROGRAMS, "child.mjs")).toBe(
    KNEX_MYSQL_WORKER_CHILD_SOURCE,
  );
  expect(program(KNEX_MYSQL_WORKER_PROGRAMS, "protocol.mjs")).toBe(
    program(KNEX_WORKER_PROGRAMS, "protocol.mjs"),
  );
  for (const [name, text] of KNEX_MYSQL_WORKER_PROGRAMS) {
    const checked = spawnSync(
      process.execPath,
      ["--input-type=module", "--check"],
      {
        input: text,
        env: createCleanProcessEnvironment(),
        encoding: "utf8",
        timeout: 5000,
        maxBuffer: 1024 * 1024,
      },
    );
    expect(checked.status, name).toBe(0);
    expect(checked.error).toBeUndefined();
  }
});

// Run the exact trusted MySQL child control flow with inert imports and a fake process.
const childControl = new (Object.getPrototypeOf(
  async function () {},
).constructor)(
  "createRequire",
  "writeSync",
  "process",
  "Buffer",
  KNEX_MYSQL_WORKER_CHILD_SOURCE.replace(
    /^import .*from 'node:(?:module|fs)';\n/gmu,
    "",
  ),
);
const INITIALIZATION = {
  knexDirectory: "/sdk/node_modules/knex",
  user: "rehearsal_knex_0123456789abcdef",
  password: "PRIVATE_EPHEMERAL_CANARY",
  database: "app",
};
const exerciseChild = async (
  failure = null,
  input = JSON.stringify(INITIALIZATION),
) => {
  const collector = createKnexWorkerHintCollector();
  const seen = { from: null, directory: null, configuration: null };
  let destroyed = false;
  const process = {
    stdin: {
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(input);
      },
    },
    exitCode: undefined,
    exit(code) {
      this.exitCode = code;
      throw Error("synthetic process exit");
    },
  };
  await childControl(
    (from) => {
      seen.from = from;
      return (directory) => {
        seen.directory = directory;
        return (configuration) => {
          seen.configuration = configuration;
          return {
            migrate: {
              async latest() {
                if (failure) throw failure;
              },
            },
            async destroy() {
              destroyed = true;
            },
          };
        };
      };
    },
    (fd, bytes) => {
      expect(fd).toBe(3);
      collector.accept(bytes);
    },
    process,
    Buffer,
  );
  return {
    process,
    seen,
    destroyed,
    reported: projectKnexWorkerReportedHint(collector.result()),
  };
};

it("gives Knex exactly the reviewed MySQL connection: loopback, no local files, its own name, no TLS, socket or statement options", async () => {
  const result = await exerciseChild();
  expect(result.process.exitCode).toBeUndefined();
  expect(result.destroyed).toBe(true);
  expect(result.reported.state).toBe("absent");
  expect(result.seen.from).toBe("/sdk/node_modules/knex/package.json");
  expect(result.seen.directory).toBe("/sdk/node_modules/knex");
  expect(result.seen.configuration).toEqual({
    client: "mysql2",
    connection: {
      host: "127.0.0.1",
      port: 3306,
      user: "rehearsal_knex_0123456789abcdef",
      password: "PRIVATE_EPHEMERAL_CANARY",
      database: "app",
      flags: ["-LOCAL_FILES"],
      connectAttributes: { program_name: "rehearsal-knex-worker" },
      connectTimeout: 5000,
    },
    pool: { min: 0, max: 1 },
    acquireConnectionTimeout: 5000,
    migrations: {
      directory: "/inputs",
      loadExtensions: [".cjs"],
      tableName: "knex_migrations",
      disableMigrationsListValidation: false,
      disableTransactions: false,
    },
  });
  for (const forbidden of ["process.env", "dotenv", "eval(", "readFileSync"])
    expect(KNEX_MYSQL_WORKER_CHILD_SOURCE).not.toContain(forbidden);
});

it("the exact MySQL child reports a fixed boundary and category without raw errors", async () => {
  const failed = await exerciseChild({
    code: "ER_TABLEACCESS_DENIED_ERROR",
    errno: 1142,
    sqlState: "42000",
    get message() {
      throw Error("PRIVATE_MESSAGE");
    },
  });
  expect(failed.process.exitCode).toBe(1);
  expect(failed.destroyed).toBe(true);
  expect(failed.reported).toEqual({
    trust: "untrusted",
    state: "reported",
    hint: "migrate",
    category: "permission",
  });
  expect(JSON.stringify(failed.reported)).not.toMatch(/PRIVATE|1142|ER_/);
  expect((await exerciseChild(null, "invalid JSON")).reported).toMatchObject({
    hint: "input",
    category: "unclassified",
  });
});
