/** Program text only: nothing here runs TypeORM, a migration or a worker. */
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { createCleanProcessEnvironment } from "../../../../../dist/src/shared/process_environment.mjs";
import {
  KNEX_MYSQL_WORKER_PROGRAMS,
  KNEX_WORKER_PROGRAMS,
} from "../../../../../dist/src/targets/native/knex/knex_worker_programs.mjs";
import {
  TYPEORM_WORKER_DIRECTORY_KEYS,
  TYPEORM_WORKER_PROGRAMS,
} from "../../../../../dist/src/targets/native/typeorm/typeorm_worker_programs.mjs";
import {
  TYPEORM_WORKER_APPLICATION_NAME,
  TYPEORM_WORKER_CHILD_SOURCE,
} from "../../../../../dist/src/targets/native/typeorm/typeorm_worker_child.mjs";
import { isolatedWorkerSpec } from "../../../../../dist/src/targets/native/isolated_worker_tools.mjs";

const program = (programs, name) =>
  new Map(programs.map(([file, text]) => [file, text])).get(name);

it("parses TypeORM's three worker programs without executing them", () => {
  expect(TYPEORM_WORKER_PROGRAMS.map(([name]) => name)).toEqual([
    "bootstrap.mjs",
    "child.mjs",
    "protocol.mjs",
  ]);
  for (const [name, text] of TYPEORM_WORKER_PROGRAMS) {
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
  }
});

it("shares Knex's protocol and bootstrap shape, accepting only TypeORM's folders", () => {
  expect(program(TYPEORM_WORKER_PROGRAMS, "protocol.mjs")).toBe(
    program(KNEX_WORKER_PROGRAMS, "protocol.mjs"),
  );
  const bootstrap = program(TYPEORM_WORKER_PROGRAMS, "bootstrap.mjs");
  expect(bootstrap).toContain(
    "'database,driverDirectory,password,typeormDirectory,user'",
  );
  expect(bootstrap).not.toContain("knexDirectory");
  for (const key of TYPEORM_WORKER_DIRECTORY_KEYS)
    expect(bootstrap).toContain(
      `!/^[/]sdk[/][A-Za-z0-9_@./-]+$/.test(c.${key})`,
    );
});

it("builds its own data source: no project data-source file, ormconfig or .env, and no transaction override", () => {
  const child = TYPEORM_WORKER_CHILD_SOURCE;
  expect(child).toContain(
    `applicationName:'${TYPEORM_WORKER_APPLICATION_NAME}'`,
  );
  expect(child).toContain("migrationsTransactionMode:'all'");
  expect(child).toContain("runMigrations({transaction:'all'})");
  expect(child).toContain("synchronize:false");
  expect(child).toContain("entities:[]");
  expect(child).toContain(
    "if(instance.transaction!==undefined)throw refuse();",
  );
  for (const forbidden of [
    "dotenv",
    ".env",
    "ormconfig",
    "process.env",
    "readFileSync",
    "eval(",
  ])
    expect(child).not.toContain(forbidden);
});

it("gives each tool its programs, package folders, connection name and workspace", () => {
  const pinned = {
    version: "1.1.4",
    driver: "pg",
    driverVersion: "8.23.1",
    packageDirectory: "node_modules/typeorm",
    driverPackageDirectory: "node_modules/pg",
  };
  expect(isolatedWorkerSpec({ ...pinned, kind: "typeorm" })).toEqual({
    protocol: "postgresql",
    programs: TYPEORM_WORKER_PROGRAMS,
    directories: {
      typeormDirectory: "/sdk/node_modules/typeorm",
      driverDirectory: "/sdk/node_modules/pg",
    },
    applicationName: "rehearsal-typeorm-worker",
    workspacePrefix: ".typeorm-worker-",
  });
  expect(
    isolatedWorkerSpec({
      ...pinned,
      kind: "knex",
      version: "3.3.0",
      packageDirectory: "node_modules/knex",
    }),
  ).toEqual({
    protocol: "postgresql",
    programs: KNEX_WORKER_PROGRAMS,
    directories: { knexDirectory: "/sdk/node_modules/knex" },
    applicationName: "rehearsal-knex-worker",
    workspacePrefix: ".knex-worker-",
  });
});

it("gives Knex with mysql2 the programs that speak the MySQL protocol", () => {
  expect(
    isolatedWorkerSpec({
      kind: "knex",
      version: "3.3.0",
      driver: "mysql2",
      driverVersion: "3.25.0",
      packageDirectory: "tools/node_modules/knex",
      driverPackageDirectory: "tools/node_modules/mysql2",
    }),
  ).toEqual({
    protocol: "mysql",
    programs: KNEX_MYSQL_WORKER_PROGRAMS,
    // Knex resolves mysql2 from its own folder, so only Knex's is named.
    directories: { knexDirectory: "/sdk/tools/node_modules/knex" },
    applicationName: "rehearsal-knex-worker",
    workspacePrefix: ".knex-worker-",
  });
  expect(KNEX_MYSQL_WORKER_PROGRAMS).not.toEqual(KNEX_WORKER_PROGRAMS);
});
