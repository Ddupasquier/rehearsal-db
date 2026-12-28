/** Program text only: nothing here runs TypeORM, a migration or a worker. */
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { createCleanProcessEnvironment } from "../../../../../dist/src/shared/process_environment.mjs";
import {
  KNEX_MYSQL_WORKER_PROGRAMS,
  KNEX_WORKER_PROGRAMS,
} from "../../../../../dist/src/targets/native/knex/knex_worker_programs.mjs";
import {
  TYPEORM_MARIADB_WORKER_PROGRAMS,
  TYPEORM_MYSQL_WORKER_PROGRAMS,
  TYPEORM_WORKER_DIRECTORY_KEYS,
  TYPEORM_WORKER_PROGRAMS,
} from "../../../../../dist/src/targets/native/typeorm/typeorm_worker_programs.mjs";
import {
  TYPEORM_WORKER_APPLICATION_NAME,
  TYPEORM_WORKER_CHILD_SOURCE,
  typeormMysqlWorkerChildSource,
} from "../../../../../dist/src/targets/native/typeorm/typeorm_worker_child.mjs";
import { isolatedWorkerSpec } from "../../../../../dist/src/targets/native/isolated_worker_tools.mjs";

const program = (programs, name) =>
  new Map(programs.map(([file, text]) => [file, text])).get(name);

const UNQUALIFIED =
  "This isolated migration tool is not qualified for the selected database.";
const typeormMysqlTool = (version = "1.1.4") => ({
  kind: "typeorm",
  version,
  driver: "mysql2",
  driverVersion: "3.25.0",
  packageDirectory: "tools/node_modules/typeorm",
  driverPackageDirectory: "tools/node_modules/mysql2",
});

it.each([
  ["PostgreSQL", TYPEORM_WORKER_PROGRAMS],
  ["MySQL", TYPEORM_MYSQL_WORKER_PROGRAMS],
  ["MariaDB", TYPEORM_MARIADB_WORKER_PROGRAMS],
])(
  "parses TypeORM's three worker programs for %s without executing them",
  (_label, programs) => {
    expect(Object.isFrozen(programs)).toBe(true);
    expect(programs.map(([name]) => name)).toEqual([
      "bootstrap.mjs",
      "child.mjs",
      "protocol.mjs",
    ]);
    for (const [name, text] of programs) {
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
  },
);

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

it("gives MySQL and MariaDB the loopback bootstrap Knex uses there, with TypeORM's folders", () => {
  const bootstrap = program(TYPEORM_MYSQL_WORKER_PROGRAMS, "bootstrap.mjs");
  expect(program(TYPEORM_MARIADB_WORKER_PROGRAMS, "bootstrap.mjs")).toBe(
    bootstrap,
  );
  expect(bootstrap).not.toBe(program(TYPEORM_WORKER_PROGRAMS, "bootstrap.mjs"));
  expect(bootstrap).toContain(
    "'database,driverDirectory,password,typeormDirectory,user'",
  );
  expect(bootstrap).not.toContain("knexDirectory");
  for (const key of TYPEORM_WORKER_DIRECTORY_KEYS)
    expect(bootstrap).toContain(
      `!/^[/]sdk[/][A-Za-z0-9_@./-]+$/.test(c.${key})`,
    );
  // What differs from Knex's MySQL bootstrap is only the folders it accepts.
  const knex = program(KNEX_MYSQL_WORKER_PROGRAMS, "bootstrap.mjs");
  const folders = (text) =>
    text
      .replace(/'database,[A-Za-z,]+,user'/u, "KEYS")
      .replaceAll(
        /(?:[|][|])?!\/\^\[\/\]sdk\[\/\]\[A-Za-z0-9_@.\/-\]\+\$\/[.]test[(]c[.][A-Za-z]+Directory[)]/gu,
        "",
      );
  expect(folders(bootstrap)).toBe(folders(knex));
  for (const programs of [
    TYPEORM_MYSQL_WORKER_PROGRAMS,
    TYPEORM_MARIADB_WORKER_PROGRAMS,
  ])
    expect(program(programs, "protocol.mjs")).toBe(
      program(KNEX_WORKER_PROGRAMS, "protocol.mjs"),
    );
});

it("builds the MySQL and MariaDB data source itself, with mysql2 and no file loading", () => {
  const mysql = program(TYPEORM_MYSQL_WORKER_PROGRAMS, "child.mjs"),
    mariadb = program(TYPEORM_MARIADB_WORKER_PROGRAMS, "child.mjs");
  expect(mysql).toBe(typeormMysqlWorkerChildSource("mysql"));
  expect(mariadb).toBe(typeormMysqlWorkerChildSource("mariadb"));
  // TypeORM has a driver type for each engine; nothing else differs.
  expect(mysql).toContain("type:'mysql',host:'127.0.0.1',port:3306,");
  expect(mariadb).toContain("type:'mariadb',host:'127.0.0.1',port:3306,");
  expect(mariadb.replace("type:'mariadb'", "type:'mysql'")).toBe(mysql);
  for (const child of [mysql, mariadb]) {
    expect(child).toContain(
      "const mysql2=createRequire(c.driverDirectory+'/package.json')(c.driverDirectory);",
    );
    expect(child).toContain(
      "username:c.user,password:c.password,database:c.database,connectTimeout:5000,poolSize:1,flags:['-LOCAL_FILES'],",
    );
    expect(child).toContain(
      `extra:{connectAttributes:{program_name:'${TYPEORM_WORKER_APPLICATION_NAME}'}},driver:mysql2,`,
    );
    // TypeORM 0.3 looks for the older `mysql` package unless told otherwise.
    expect(child).toContain(
      "...(version.startsWith('0.')?{connectorPackage:'mysql2'}:{})",
    );
    // A ledger that isn't there yet is the one error that reads as "none applied".
    expect(child).toContain(
      "try{applied=await source.query('select cast(m.timestamp as char) as stamp,m.name as name from migrations m');}catch(error){if(error?.errno!==1146)throw error;}",
    );
    expect(child).toContain(
      "for(const row of applied){if(named.has(row.stamp)&&named.get(row.stamp)!==row.name)throw refuse();}",
    );
    expect(child).toContain("function classifyKnexMysqlWorkerReportedFailure(");
    expect(child).toContain(
      "classifyKnexMysqlWorkerReportedFailure(error)]));",
    );
    // The rest is the PostgreSQL child's: one transaction, no override, no schema sync.
    expect(child).toContain("migrationsTableName:'migrations'");
    expect(child).toContain("migrationsTransactionMode:'all'");
    expect(child).toContain("runMigrations({transaction:'all'})");
    expect(child).toContain("synchronize:false");
    expect(child).toContain("dropSchema:false");
    expect(child).toContain("migrationsRun:false");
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
      "type:'postgres'",
      "/tmp/rehearsal-pg",
      "ssl:",
      "socketPath",
      "multipleStatements",
      "localInfile",
      "infileStreamFactory",
      "to_regclass",
      "public.migrations",
      "classifyKnexWorkerReportedFailure",
      "const pg=",
    ])
      expect([forbidden, child.includes(forbidden)]).toEqual([
        forbidden,
        false,
      ]);
  }
  // Outside the driver, connection and applied-name query the two families match.
  const shape = (text) =>
    text
      .replace(
        /function classify[A-Za-z]+[(][^]*?\nconst report=/u,
        "const report=",
      )
      .replaceAll(/classifyKnex(?:Mysql)?WorkerReportedFailure/gu, "classify")
      .replace(
        /const (?:pg|mysql2)=createRequire/u,
        "const DRIVER=createRequire",
      )
      .replace(/new typeorm[.]DataSource[(][{].*?,entities:\[\]/u, "DATASOURCE")
      .replace(
        /\/\/ An applied migration keeps its recorded name[^]*?\n {2}await source[.]runMigrations/u,
        "APPLIED\n  await source.runMigrations",
      );
  expect(shape(mysql)).toBe(shape(TYPEORM_WORKER_CHILD_SOURCE));
  expect(shape(mysql)).toContain(
    "DATASOURCE,subscribers:[],migrations:classes",
  );
  expect(shape(mysql)).toContain("APPLIED\n  await source.runMigrations");
});

it("has a MySQL-family child for MySQL and MariaDB only", () => {
  for (const engine of [
    "postgresql",
    "postgres",
    "MySQL",
    "aurora-mysql",
    "",
    null,
    undefined,
  ])
    expect(() => typeormMysqlWorkerChildSource(engine)).toThrow(
      "TypeORM worker engine is unsupported.",
    );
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

it.each(["1.1.4", "0.3.31"])(
  "gives TypeORM %s with mysql2 each engine's own programs",
  (version) => {
    const tool = typeormMysqlTool(version);
    const common = {
      protocol: "mysql",
      // TypeORM is handed its driver, so both folders are named.
      directories: {
        typeormDirectory: "/sdk/tools/node_modules/typeorm",
        driverDirectory: "/sdk/tools/node_modules/mysql2",
      },
      applicationName: "rehearsal-typeorm-worker",
      workspacePrefix: ".typeorm-worker-",
    };
    expect(isolatedWorkerSpec(tool, "mysql")).toEqual({
      ...common,
      programs: TYPEORM_MYSQL_WORKER_PROGRAMS,
    });
    expect(isolatedWorkerSpec(tool, "mariadb")).toEqual({
      ...common,
      programs: TYPEORM_MARIADB_WORKER_PROGRAMS,
    });
    expect(isolatedWorkerSpec(tool, "mysql").programs).toBe(
      TYPEORM_MYSQL_WORKER_PROGRAMS,
    );
    expect(isolatedWorkerSpec(tool, "mariadb").programs).toBe(
      TYPEORM_MARIADB_WORKER_PROGRAMS,
    );
    expect(TYPEORM_MYSQL_WORKER_PROGRAMS).not.toEqual(
      TYPEORM_MARIADB_WORKER_PROGRAMS,
    );
    expect(TYPEORM_MYSQL_WORKER_PROGRAMS).not.toEqual(TYPEORM_WORKER_PROGRAMS);
  },
);

it("refuses a database the tool's driver does not serve, and TypeORM with mysql2 on an unnamed one", () => {
  const typeormPg = {
    kind: "typeorm",
    version: "1.1.4",
    driver: "pg",
    driverVersion: "8.23.1",
    packageDirectory: "node_modules/typeorm",
    driverPackageDirectory: "node_modules/pg",
  };
  const knexPg = {
    ...typeormPg,
    kind: "knex",
    version: "3.3.0",
    packageDirectory: "node_modules/knex",
  };
  const knexMysql = {
    ...knexPg,
    driver: "mysql2",
    driverVersion: "3.25.0",
    driverPackageDirectory: "node_modules/mysql2",
  };
  for (const [tool, provider] of [
    // TypeORM's mysql2 programs differ by engine, so the engine must be named.
    [typeormMysqlTool(), undefined],
    [typeormMysqlTool("0.3.31"), undefined],
    [typeormMysqlTool(), "postgresql"],
    [typeormPg, "mysql"],
    [typeormPg, "mariadb"],
    [knexPg, "mysql"],
    [knexPg, "mariadb"],
    [knexMysql, "postgresql"],
  ])
    expect(() => isolatedWorkerSpec(tool, provider)).toThrow(UNQUALIFIED);
  // A named database the driver serves changes nothing for the others.
  expect(isolatedWorkerSpec(typeormPg, "postgresql")).toEqual(
    isolatedWorkerSpec(typeormPg),
  );
  expect(isolatedWorkerSpec(knexPg, "postgresql")).toEqual(
    isolatedWorkerSpec(knexPg),
  );
  for (const provider of ["mysql", "mariadb"])
    expect(isolatedWorkerSpec(knexMysql, provider)).toEqual(
      isolatedWorkerSpec(knexMysql),
    );
  expect(isolatedWorkerSpec(typeormPg).programs).toBe(TYPEORM_WORKER_PROGRAMS);
});
