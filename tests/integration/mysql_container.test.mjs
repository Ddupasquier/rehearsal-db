// Runs a real, disposable MySQL 8.4 or MariaDB 11.8 container. Opt in with
// REHEARSAL_MYSQL_CONTAINER_TEST=1 or REHEARSAL_MARIADB_CONTAINER_TEST=1 after pulling
// that engine's pinned image; the test never pulls.
import { afterAll, describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MARIADB_DEFAULT_SQL_MODE,
  MARIADB_ENGINE,
  MYSQL_DEFAULT_SQL_MODE,
  MYSQL_ENGINE,
  mysqlClientArguments,
  mysqlEnvironmentFile,
  mysqlResourceNames,
  mysqlRunArguments,
} from "../../dist/src/targets/mysql/mysql_server.mjs";
import {
  applyMysqlPlainSql,
  mysqlHistoryTable,
  parseMysqlClientError,
} from "../../dist/src/targets/mysql/mysql_plain_sql.mjs";
import {
  mysqlTriggersSql,
  restoreMysqlBaseline,
} from "../../dist/src/targets/mysql/mysql_restore.mjs";
import {
  createMysqlContainer,
  generateMysqlCredentials,
} from "../../dist/src/targets/mysql/mysql_container.mjs";
import { runMysqlCommand } from "../../dist/src/targets/mysql/mysql_process.mjs";
import {
  checkMysqlToolHistory,
  mysqlToolHistorySql,
} from "../../dist/src/targets/mysql/mysql_tool_history.mjs";
import {
  decodeMysqlRow,
  mysqlForeignKeyViolationsSql,
  mysqlForeignKeysSql,
  mysqlInsertStatements,
  mysqlSelectRowsSql,
  mysqlTablesSql,
  parseMysqlForeignKeys,
  parseMysqlTables,
} from "../../dist/src/targets/mysql/mysql_rows.mjs";
import { bindRuntimeDockerEnvironment } from "../../dist/src/runtime/engines/local_docker_context.mjs";
import { createMysqlIsolatedRuntime } from "../../dist/src/targets/mysql/mysql_isolated_runtime.mjs";
import { normalizeKnexMigrationLedger } from "../../dist/src/runtime/migrations/native/knex/knex_history.mjs";
import {
  KNEX_MYSQL_LEDGER_SQL,
  KNEX_MYSQL_LEDGER_TABLES,
  parseKnexMysqlLedgerOutput,
} from "../../dist/src/runtime/migrations/native/knex/knex_mysql_history.mjs";
import { normalizeTypeormMigrationLedger } from "../../dist/src/runtime/migrations/native/typeorm/typeorm_history.mjs";
import {
  TYPEORM_MYSQL_LEDGER_SQL,
  TYPEORM_MYSQL_LEDGER_TABLES,
  parseTypeormMysqlLedgerOutput,
} from "../../dist/src/runtime/migrations/native/typeorm/typeorm_mysql_history.mjs";
import {
  knexMysqlAccountName,
  withKnexMysqlRestrictedAccount,
} from "../../dist/src/targets/native/knex/knex_mysql_account.mjs";
import {
  knexMysqlRestrictedInvocation,
  runKnexMysqlAdministratorSql,
  runKnexMysqlRestrictedSql,
} from "../../dist/src/targets/native/knex/knex_mysql_sql.mjs";

const bufferPool = String(128 * 1024 * 1024);
/** What each engine's server reports, and the types only it has. */
const PROFILES = [
  {
    engine: MYSQL_ENGINE,
    enabled: process.env.REHEARSAL_MYSQL_CONTAINER_TEST === "1",
    title: "MySQL 8.4",
    version: /^8\.4\.[0-9]+$/u,
    settings: {
      eventScheduler: "OFF",
      localInfile: "0",
      secureFilePriv: "NULL",
      logBin: "0",
      performanceSchema: "0",
      timeZone: "+00:00",
      characterSet: "utf8mb4",
      collation: "utf8mb4_0900_ai_ci",
      skipNameResolve: "1",
      bufferPool,
    },
    sqlMode: MYSQL_DEFAULT_SQL_MODE,
    unknownType: { errorCode: 1064, sqlState: "42000" },
    extraColumns: "",
    extraValues: {},
    ownPasswordSql: (password) => `SET PASSWORD = '${password}';`,
    /** Loading a file from the client, and a login to a locked account. */
    clientFileError: 3948,
    lockedError: 3118,
    /** What the server calls itself, and whether that name outlives a restart. */
    serverName: "@@global.server_uuid",
    serverNameIsKept: true,
    // MySQL asks for the FILE privilege before a table names its own folder.
    dataDirectory: { placed: false, error: 1045 },
  },
  {
    engine: MARIADB_ENGINE,
    enabled: process.env.REHEARSAL_MARIADB_CONTAINER_TEST === "1",
    title: "MariaDB 11.8",
    version: /^11\.8\.[0-9]+-MariaDB/u,
    settings: {
      eventScheduler: "OFF",
      localInfile: "OFF",
      secureFilePriv: "/docker-entrypoint-initdb.d/",
      logBin: "OFF",
      performanceSchema: "OFF",
      timeZone: "+00:00",
      characterSet: "utf8mb4",
      collation: "utf8mb4_uca1400_ai_ci",
      skipNameResolve: "ON",
      bufferPool,
    },
    sqlMode: MARIADB_DEFAULT_SQL_MODE,
    // MariaDB names an unknown type with its own error instead of a syntax error.
    unknownType: { errorCode: 4161, sqlState: "HY000" },
    extraColumns: ", tag UUID, v4 INET4, v6 INET6",
    extraValues: {
      tag: "123e4567-e89b-12d3-a456-426614174000",
      v4: "192.0.2.1",
      v6: "2001:db8::1",
    },
    ownPasswordSql: (password) => `SET PASSWORD = PASSWORD('${password}');`,
    clientFileError: 4166,
    lockedError: 4151,
    // A hash of the network card's address and the port: a restart may change it.
    serverName: "@@global.server_uid",
    serverNameIsKept: false,
    // MariaDB puts a table's files where the table says without asking for FILE.
    dataDirectory: { placed: true, error: null },
  },
];
const database = "app";
/** Both servers' error for each thing the restricted account may not do. */
const ACCOUNT_REFUSALS = {
  "sibling read": 1142,
  "sibling write": 1142,
  "sibling drop": 1044,
  "new database": 1044,
  "system tables": 1142,
  "new account": 1227,
  grant: 1044,
  "server setting": 1227,
  "file write": 1227,
  "file read": 1045,
  "another definer": 1227,
};

/**
 * The query the walkthrough prints for a tool's ledger table, read from the page so
 * the two can't drift.
 */
const documentedLedgerQuery = (table = "knex_migrations") => {
  const page = fs.readFileSync(
    new URL("../../docs/mysql.md", import.meta.url),
    "utf8",
  );
  const query = [...page.matchAll(/^( *)```sql\n([\s\S]*?)^\1```$/gmu)]
    .map((block) => block[2])
    .find((block) => block.includes(`FROM ${table};`));
  if (!query) throw new Error("The walkthrough's ledger query is missing.");
  return query;
};
const WRONG_PASSWORD = 1045;

const docker = (args) => {
  const result = spawnSync("docker", args, { encoding: "utf8" });
  if (result.status !== 0)
    throw new Error(`docker ${args[0]} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
};

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

for (const profile of PROFILES) {
  const { engine } = profile;
  const short = engine.id;
  const historyTable = mysqlHistoryTable(engine.id);
  const projectId = `rehearsal-${short}-test-${randomBytes(4).toString("hex")}`;
  const names = mysqlResourceNames(projectId, engine);
  const created = { container: false, volume: false, directory: "" };

  const run = (sql) =>
    new Promise((resolve, reject) => {
      const child = spawn(
        "docker",
        mysqlClientArguments({ container: names.container, database, engine }),
        { stdio: ["pipe", "pipe", "pipe"] },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => (stdout += chunk));
      child.stderr.on("data", (chunk) => (stderr += chunk));
      child.once("error", reject);
      child.once("close", (status) => resolve({ status, stdout, stderr }));
      child.stdin.end(sql);
    });

  const query = async (sql) => {
    const result = await run(sql);
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout.trimEnd().split("\n");
  };

  /** The entrypoint first runs a socket-only server to initialize; wait for the real one. */
  const waitUntilServing = async () => {
    const deadline = Date.now() + 150_000;
    while (Date.now() < deadline) {
      const result = await run("SELECT @@skip_networking;");
      if (result.status === 0 && result.stdout.trim() === "0") return;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error(`${engine.label} did not start in time.`);
  };

  afterAll(() => {
    if (created.container)
      spawnSync("docker", ["rm", "--force", "--volumes", names.container]);
    if (created.volume) spawnSync("docker", ["volume", "rm", names.volume]);
    if (created.directory)
      fs.rmSync(created.directory, { recursive: true, force: true });
  }, 60_000);

  describe.skipIf(!profile.enabled)(`${profile.title} container`, () => {
    it("starts inert and keeps a failed file's earlier DDL", async () => {
      docker(["image", "inspect", engine.image]);
      created.directory = fs.mkdtempSync(join(tmpdir(), `rehearsal-${short}-`));
      const environmentFile = join(created.directory, `${short}.env`);
      fs.writeFileSync(
        environmentFile,
        mysqlEnvironmentFile(
          {
            rootPassword: randomBytes(24).toString("hex"),
            database,
            user: "rehearsal",
            password: randomBytes(24).toString("hex"),
          },
          engine,
        ),
        { mode: 0o600 },
      );
      docker(["volume", "create", "--label", names.label, names.volume]);
      created.volume = true;
      const port = await freePort();
      docker(mysqlRunArguments({ projectId, port, environmentFile, engine }));
      created.container = true;
      await waitUntilServing();

      const [settings] = await query(
        "SELECT CONCAT_WS('|', VERSION(), @@event_scheduler, @@local_infile, COALESCE(@@secure_file_priv, 'NULL'), @@log_bin, @@performance_schema, @@time_zone, @@character_set_server, @@collation_server, @@skip_name_resolve, @@innodb_buffer_pool_size, @@sql_mode);",
      );
      const [
        version,
        eventScheduler,
        localInfile,
        secureFilePriv,
        logBin,
        performanceSchema,
        timeZone,
        characterSet,
        collation,
        skipNameResolve,
        currentBufferPool,
        sqlMode,
      ] = settings.split("|");
      expect(version).toMatch(profile.version);
      expect({
        eventScheduler,
        localInfile,
        secureFilePriv,
        logBin,
        performanceSchema,
        timeZone,
        characterSet,
        collation,
        skipNameResolve,
        bufferPool: currentBufferPool,
      }).toEqual(profile.settings);
      expect(sqlMode).toBe(profile.sqlMode);
      // Every mode the engine profile accepts is one the real server knows.
      const known = await run(
        `SET SESSION sql_mode = '${[...engine.sqlModes].join(",")}'; SELECT 1;`,
      );
      expect(known).toMatchObject({ status: 0, stdout: "1\n" });

      let receipt = null;
      const receipts = {
        read: async () => receipt,
        write: async (name) => void (receipt = name),
        clear: async (name) =>
          void (receipt = receipt === name ? null : receipt),
      };
      const digest = "b".repeat(64);
      const outcome = await applyMysqlPlainSql({
        receipts,
        run,
        engine,
        files: [
          {
            filename: "20260101000000_create_users.sql",
            version: "20260101000000",
            sql: "CREATE TABLE users (id BIGINT PRIMARY KEY AUTO_INCREMENT, email VARCHAR(255) NOT NULL UNIQUE);\nINSERT INTO users (email) VALUES ('a@example.test');\n",
            sha256: digest,
          },
          {
            filename: "20260102000000_orders.sql",
            version: "20260102000000",
            sql: "CREATE TABLE orders (id BIGINT PRIMARY KEY, user_id BIGINT NOT NULL, FOREIGN KEY (user_id) REFERENCES users (id));\nALTER TABLE users ADD COLUMN nickname VARCHAR(40);\nALTER TABLE users ADD COLUMN broken NOT_A_TYPE;\n",
            sha256: digest,
          },
        ],
      });
      expect(outcome).toMatchObject({
        status: "failed",
        applied: ["20260101000000_create_users.sql"],
        filename: "20260102000000_orders.sql",
        error: { ...profile.unknownType, line: 3 },
        partialStateRetained: true,
      });
      expect(receipt).toBe("20260102000000_orders.sql");
      // Each engine sorts catalog names by its own collation, so compare as a set.
      expect(
        (
          await query(
            "SELECT table_name FROM information_schema.tables WHERE table_schema = 'app';",
          )
        ).sort(),
      ).toEqual([historyTable, "orders", "users"].sort());
      expect(
        await query(
          "SELECT column_name FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'users' ORDER BY ordinal_position;",
        ),
      ).toEqual(["id", "email", "nickname"]);
      expect(await query(`SELECT filename FROM \`${historyTable}\`;`)).toEqual([
        "20260101000000_create_users.sql",
      ]);
      await expect(
        applyMysqlPlainSql({ receipts, run, engine, files: [] }),
      ).rejects.toThrow(/partly applied/u);
      const load = await run("SELECT 1 INTO OUTFILE '/tmp/out.txt';");
      expect(load.status).not.toBe(0);
      expect(load.stderr).toMatch(/ERROR 1290 \(HY000\)/u);
      // The client must not echo a failed statement, which may carry row values.
      expect(load.stderr).not.toContain("OUTFILE");
      // Nothing can be written into, or read from, the folder MariaDB allows.
      for (const sql of [
        "SELECT 1 INTO OUTFILE '/docker-entrypoint-initdb.d/out.txt';",
        "CREATE TABLE loaded (line TEXT); LOAD DATA INFILE '/etc/passwd' INTO TABLE loaded;",
        "LOAD DATA LOCAL INFILE '/etc/passwd' INTO TABLE loaded;",
      ]) {
        const refused = await run(sql);
        expect(refused.status).not.toBe(0);
        expect(refused.stderr).toMatch(/^ERROR [0-9]+ \([A-Z0-9]{5}\)/u);
      }
      expect(await query("SELECT COUNT(*) FROM loaded;")).toEqual(["0"]);
      await query("DROP TABLE loaded;");
    }, 240_000);

    it("round-trips every carried type exactly and finds broken foreign keys", async () => {
      expect(created.container).toBe(true);
      await query(
        `CREATE TABLE kinds (id BIGINT UNSIGNED PRIMARY KEY, amount DECIMAL(30,10), ratio DOUBLE, small FLOAT, born DATE, at DATETIME(6), seen TIMESTAMP(3) NULL, span TIME, yr YEAR, raw VARBINARY(16), flags BIT(10), doc JSON, note TEXT, mood ENUM('ok','bad'), tags SET('a','b','c'), active TINYINT(1)${profile.extraColumns}, halved BIGINT UNSIGNED AS (id DIV 2) STORED);`,
      );
      const tables = parseMysqlTables(
        await query(`${mysqlTablesSql(database, engine.id)};`),
      );
      const kinds = tables.find((table) => table.name === "kinds");
      expect(kinds.primaryKey).toEqual(["id"]);
      expect(kinds.columns.find((c) => c.name === "halved").generated).toBe(
        true,
      );
      expect(kinds.columns.find((c) => c.name === "doc").dataType).toBe("json");
      expect(kinds.columns.find((c) => c.name === "note").generated).toBe(
        false,
      );
      const note = "O'Brien \\ `x`; --\n\ttab ✓ \u00e9";
      const records = [
        {
          id: "18446744073709550000",
          amount: "-12345678901234567890.0123456789",
          ratio: 0.1,
          small: 1.5,
          born: "2026-02-28",
          at: "2026-01-02 03:04:05.123456",
          seen: "2038-01-19 03:14:07.999",
          span: "-838:59:59",
          yr: 2026,
          raw: Buffer.from([0, 1, 2, 255, 10, 9, 39, 92]).toString("base64"),
          flags: Buffer.from([0x02, 0x01]).toString("base64"),
          doc: { a: [1, "é", null], b: { c: true } },
          note,
          mood: "bad",
          tags: "a,c",
          active: true,
          ...profile.extraValues,
        },
        { id: 1 },
      ];
      for (const statement of mysqlInsertStatements({
        table: kinds,
        rows: records,
        engine: engine.id,
      }))
        await query(`${statement};`);
      const read = async () =>
        (await query(`${mysqlSelectRowsSql(kinds)};`)).map((line, index) =>
          decodeMysqlRow(kinds, line, index + 1),
        );
      const empty = Object.fromEntries(
        kinds.columns.filter((c) => !c.generated).map((c) => [c.name, null]),
      );
      const expected = [
        { ...empty, id: "1" },
        {
          ...records[0],
          id: "18446744073709550000",
          yr: "2026",
          active: "1",
        },
      ];
      const first = await read();
      expect(first).toEqual(expected);
      expect(await query("SELECT halved FROM kinds WHERE id = 1;")).toEqual([
        "0",
      ]);

      // Reloading what was read gives the same rows back.
      await query("DELETE FROM kinds;");
      for (const statement of mysqlInsertStatements({
        table: kinds,
        rows: first,
        engine: engine.id,
      }))
        await query(`${statement};`);
      expect(await read()).toEqual(expected);

      await query(
        "CREATE TABLE parents (id INT PRIMARY KEY); CREATE TABLE children (id INT PRIMARY KEY, parent_id INT, FOREIGN KEY (parent_id) REFERENCES parents (id));",
      );
      await query(
        "SET FOREIGN_KEY_CHECKS = 0; INSERT INTO parents VALUES (1); INSERT INTO children VALUES (1, 1), (2, NULL), (3, 5);",
      );
      const [keysText] = await query(
        `${mysqlForeignKeysSql(database, engine.id)};`,
      );
      const keys = parseMysqlForeignKeys(keysText);
      const children = keys.find((key) => key.table === "children");
      expect(children).toMatchObject({
        columns: ["parent_id"],
        referencedTable: "parents",
        referencedColumns: ["id"],
      });
      expect(await query(`${mysqlForeignKeyViolationsSql(children)};`)).toEqual(
        ["1"],
      );
      const orders = keys.find((key) => key.table === "orders");
      expect(await query(`${mysqlForeignKeyViolationsSql(orders)};`)).toEqual([
        "0",
      ]);
    }, 120_000);

    it("writes Prisma's and Drizzle's own history tables and rows", async () => {
      const sha = (text) => createHash("sha256").update(text).digest("hex");
      const receipts = {
        read: async () => null,
        write: async () => undefined,
        clear: async () => undefined,
      };
      const cases = [
        {
          kind: "prisma",
          schema: "tool_prisma",
          table: "_prisma_migrations",
          file: {
            filename: "20260101000000_init.sql",
            version: "20260101000000",
            sql: "CREATE TABLE books (id INT PRIMARY KEY, title VARCHAR(80) NOT NULL);\n",
          },
          columns: [
            "id",
            "checksum",
            "finished_at",
            "migration_name",
            "logs",
            "rolled_back_at",
            "started_at",
            "applied_steps_count",
          ],
        },
        {
          kind: "drizzle",
          schema: "tool_drizzle",
          table: "__drizzle_migrations",
          file: {
            filename: "0000_init.sql",
            version: "01767225600000",
            sql: "CREATE TABLE books (id INT PRIMARY KEY);\n--> statement-breakpoint\nCREATE INDEX books_id ON books (id);\n",
          },
          columns: ["id", "hash", "created_at"],
        },
      ];
      for (const { kind, schema, table, file, columns } of cases) {
        await query(`CREATE DATABASE ${schema};`);
        // Each format gets its own database, so the history tables start empty.
        const inSchema = (sql) => run(`USE ${schema};\n${sql}`);
        const lines = async (sql) => {
          const result = await inSchema(sql);
          if (result.status !== 0) throw new Error(result.stderr);
          return result.stdout.trimEnd().split("\n");
        };
        const applied = { ...file, sha256: sha(file.sql) };
        expect(
          await applyMysqlPlainSql({
            receipts,
            run: inSchema,
            engine,
            tool: kind,
            files: [applied],
          }),
        ).toEqual({ status: "applied", applied: [file.filename] });
        checkMysqlToolHistory({
          kind,
          lines: await lines(mysqlToolHistorySql(kind)),
          applied: [applied],
          engine,
        });
        expect(
          await lines(
            `SELECT column_name FROM information_schema.columns WHERE table_schema = '${schema}' AND table_name = '${table}' ORDER BY ordinal_position;`,
          ),
        ).toEqual(columns);
        expect(
          await lines(`SELECT filename FROM \`${historyTable}\`;`),
        ).toEqual([file.filename]);
        await query(`DROP DATABASE ${schema};`);
      }
    }, 120_000);
  });

  const lifecycleProject = `rehearsal-${short}-life-${randomBytes(4).toString("hex")}`;
  const lifecycleNames = mysqlResourceNames(lifecycleProject, engine);
  const lifecycleDirectory = { path: "" };

  afterAll(() => {
    spawnSync("docker", [
      "rm",
      "--force",
      "--volumes",
      lifecycleNames.container,
    ]);
    spawnSync("docker", ["volume", "rm", lifecycleNames.volume]);
    if (lifecycleDirectory.path)
      fs.rmSync(lifecycleDirectory.path, { recursive: true, force: true });
  }, 60_000);

  describe.skipIf(!profile.enabled)(
    `${profile.title} sandbox lifecycle`,
    () => {
      it("starts, survives stop and resume, refuses a second start and removes only its own resources", async () => {
        lifecycleDirectory.path = fs.mkdtempSync(
          join(tmpdir(), `rehearsal-${short}-life-`),
        );
        const runCommand = (command, args, options = {}) =>
          runMysqlCommand(command, args, { cwd: process.cwd(), ...options });
        const sandbox = createMysqlContainer({
          runCommand,
          projectId: lifecycleProject,
          runtimeWorkdir: lifecycleDirectory.path,
          port: await freePort(),
          engine,
        });
        const credentials = generateMysqlCredentials({
          database: "app",
          user: "rehearsal",
        });
        await sandbox.start(credentials);
        expect(fs.readdirSync(lifecycleDirectory.path)).toEqual([]);
        expect(
          JSON.parse(
            docker([
              "container",
              "inspect",
              "--format",
              "{{json .Config.Labels}}",
              lifecycleNames.container,
            ]),
          )["com.rehearsal-db.project"],
        ).toBe(lifecycleProject);
        expect(
          JSON.parse(
            docker([
              "volume",
              "inspect",
              "--format",
              "{{json .Labels}}",
              lifecycleNames.volume,
            ]),
          )["com.rehearsal-db.project"],
        ).toBe(lifecycleProject);
        const sql = (text) =>
          runCommand(
            "docker",
            mysqlClientArguments({
              container: lifecycleNames.container,
              database: "app",
              engine,
            }),
            { input: text, capture: true, purpose: "sql" },
          );
        await sql(
          "CREATE TABLE kept (id INT PRIMARY KEY); INSERT INTO kept VALUES (7);",
        );
        await expect(sandbox.inspectState()).resolves.toBe("running");
        await sandbox.stop();
        await expect(sandbox.inspectState()).resolves.toBe("stopped");
        await sandbox.resume("app");
        await expect(sandbox.inspectState()).resolves.toBe("running");
        expect((await sql("SELECT id FROM kept;")).stdout.trim()).toBe("7");
        await expect(sandbox.start(credentials)).rejects.toThrow(
          "already exists",
        );
        await sandbox.remove();
        await expect(sandbox.inspectState()).resolves.toBe("absent");
        expect(
          docker([
            "volume",
            "ls",
            "--quiet",
            "--filter",
            `name=^${lifecycleNames.volume}$`,
          ]),
        ).toBe("");
      }, 300_000);
    },
  );

  const restoreProject = `rehearsal-${short}-restore-${randomBytes(4).toString("hex")}`;
  const restoreNames = mysqlResourceNames(restoreProject, engine);
  const restoreDirectory = { path: "" };

  afterAll(() => {
    spawnSync("docker", ["rm", "--force", "--volumes", restoreNames.container]);
    spawnSync("docker", ["volume", "rm", restoreNames.volume]);
    if (restoreDirectory.path)
      fs.rmSync(restoreDirectory.path, { recursive: true, force: true });
  }, 60_000);

  describe.skipIf(!profile.enabled)(`${profile.title} baseline restore`, () => {
    it("loads records with triggers off and foreign keys checked afterwards, restores counters and refuses collisions and broken keys", async () => {
      restoreDirectory.path = fs.mkdtempSync(
        join(tmpdir(), `rehearsal-${short}-restore-`),
      );
      const runCommand = (command, args, options = {}) =>
        runMysqlCommand(command, args, { cwd: process.cwd(), ...options });
      const sandbox = createMysqlContainer({
        runCommand,
        projectId: restoreProject,
        runtimeWorkdir: restoreDirectory.path,
        port: await freePort(),
        engine,
      });
      await sandbox.start(
        generateMysqlCredentials({ database: "app", user: "rehearsal" }),
      );
      const client = (name) => {
        const args = mysqlClientArguments({
          container: restoreNames.container,
          database: name,
          engine,
        });
        const query = async (sql) => {
          const result = await runCommand("docker", args, {
            input: sql,
            capture: true,
            allowFailure: true,
            purpose: "sql",
          });
          if (result.status !== 0)
            throw Object.assign(new Error("query failed"), {
              client: parseMysqlClientError(result.stderr),
            });
          return result.stdout
            .trimEnd()
            .split("\n")
            .filter((line) => line !== "");
        };
        const stream = async (sql) => {
          const result = await runCommand("docker", args, {
            input: sql,
            capture: true,
            allowFailure: true,
            purpose: "restore",
          });
          if (result.status !== 0)
            throw Object.assign(new Error("restore stream failed"), {
              client: parseMysqlClientError(result.stderr),
            });
        };
        return { query, stream };
      };
      const root = client("app");
      const schemaSql = [
        "CREATE TABLE users (id BIGINT PRIMARY KEY AUTO_INCREMENT, email VARCHAR(255) NOT NULL UNIQUE);",
        "CREATE TABLE orders (id INT PRIMARY KEY, user_id BIGINT NOT NULL, FOREIGN KEY (user_id) REFERENCES users (id));",
        "CREATE TABLE audit (id INT PRIMARY KEY AUTO_INCREMENT, user_id BIGINT);",
        "SET SESSION sql_mode = 'STRICT_ALL_TABLES';",
        "DELIMITER //",
        "CREATE TRIGGER users_audit AFTER INSERT ON users FOR EACH ROW BEGIN INSERT INTO audit (user_id) VALUES (NEW.id); SET @last_user = NEW.id; END//",
        "DELIMITER ;",
      ].join("\n");
      const fresh = async (name) => {
        await root.query(`CREATE DATABASE ${name};`);
        const db = client(name);
        await db.query(schemaSql);
        return db;
      };
      const plan = (rows) => ({
        ownTables: [],
        tables: [
          {
            name: "users",
            columns: ["id", "email"],
            rows: rows.users,
            autoIncrement: "50",
          },
          { name: "orders", columns: ["id", "user_id"], rows: rows.orders },
          { name: "audit", columns: ["id", "user_id"], rows: 0 },
        ],
      });
      const records = (...list) =>
        (async function* () {
          for (const record of list) yield JSON.stringify(record);
        })();

      const good = await fresh("restored");
      const beforeTriggers = await good.query(
        `${mysqlTriggersSql("restored")};`,
      );
      await expect(
        restoreMysqlBaseline({
          database: "restored",
          plan: plan({ users: 2, orders: 1 }),
          records: records(
            { table: "orders", row: { id: 1, user_id: "2" } },
            { table: "users", row: { id: "1", email: "a@example.test" } },
            { table: "users", row: { id: "2", email: "b@example.test" } },
          ),
          ...good,
          batchRows: 1,
          engine: engine.id,
        }),
      ).resolves.toEqual({ tables: 3, rows: 3 });
      expect(await good.query("SELECT COUNT(*) FROM audit;")).toEqual(["0"]);
      expect(await good.query(`${mysqlTriggersSql("restored")};`)).toEqual(
        beforeTriggers,
      );
      expect(JSON.parse(beforeTriggers[0])[0].sqlMode).toBe(
        "STRICT_ALL_TABLES",
      );
      await good.query("INSERT INTO users (email) VALUES ('c@example.test');");
      expect(await good.query("SELECT MAX(id) FROM users;")).toEqual(["50"]);
      expect(await good.query("SELECT user_id FROM audit;")).toEqual(["50"]);

      const collide = await fresh("collide");
      const collision = await restoreMysqlBaseline({
        database: "collide",
        plan: plan({ users: 2, orders: 0 }),
        records: records(
          { table: "users", row: { id: "1", email: "same@example.test" } },
          { table: "users", row: { id: "2", email: "same@example.test" } },
        ),
        ...collide,
        engine: engine.id,
      }).catch((error) => error);
      expect(collision.client).toMatchObject({
        errorCode: 1062,
        sqlState: "23000",
      });

      const broken = await fresh("broken");
      await expect(
        restoreMysqlBaseline({
          database: "broken",
          plan: plan({ users: 1, orders: 1 }),
          records: records(
            { table: "users", row: { id: "1", email: "a@example.test" } },
            { table: "orders", row: { id: 1, user_id: "99" } },
          ),
          ...broken,
          engine: engine.id,
        }),
      ).rejects.toThrow("break foreign key");

      await sandbox.remove();
      await expect(sandbox.inspectState()).resolves.toBe("absent");
    }, 300_000);
  });

  const accountProject = `rehearsal-${short}-account-${randomBytes(4).toString("hex")}`;
  const accountNames = mysqlResourceNames(accountProject, engine);
  const accountDirectory = { path: "" };

  afterAll(() => {
    spawnSync("docker", ["rm", "--force", "--volumes", accountNames.container]);
    spawnSync("docker", ["volume", "rm", accountNames.volume]);
    if (accountDirectory.path)
      fs.rmSync(accountDirectory.path, { recursive: true, force: true });
  }, 60_000);

  describe.skipIf(!profile.enabled)(
    `${profile.title} restricted migration account`,
    () => {
      it("gives migration code its own database and nothing else, ends its sessions and refuses a server it cannot contain", async () => {
        accountDirectory.path = fs.mkdtempSync(
          join(tmpdir(), `rehearsal-${short}-account-`),
        );
        const runCommand = (command, args, options = {}) =>
          runMysqlCommand(command, args, { cwd: process.cwd(), ...options });
        const sandbox = createMysqlContainer({
          runCommand,
          projectId: accountProject,
          runtimeWorkdir: accountDirectory.path,
          port: await freePort(),
          engine,
        });
        // In a grant, the `_` of this name would match any character.
        const database = "my_app";
        await sandbox.start(
          generateMysqlCredentials({ database, user: "rehearsal" }),
        );
        // The product's own proof of the container it made is what names the target.
        const containerId = await sandbox.assertOwnedTarget();
        expect(containerId).toMatch(/^[a-f0-9]{64}$/u);
        expect(containerId).toBe(
          docker([
            "container",
            "inspect",
            "--format",
            "{{.Id}}",
            accountNames.container,
          ]),
        );
        const name = knexMysqlAccountName(accountProject);
        const account = `'${name}'@'%'`;
        const receiptPath = join(
          accountDirectory.path,
          `knex-${engine.id}-account.json`,
        );
        const root = (sql) =>
          runKnexMysqlAdministratorSql({
            runCommand,
            containerId,
            engine: engine.id,
            sql,
          });
        const rootLines = async (sql) =>
          (await root(sql)).trimEnd().split("\n");
        const phase = (work, overrides = {}) =>
          withKnexMysqlRestrictedAccount({
            engine: engine.id,
            projectId: accountProject,
            database,
            runtimeWorkdir: accountDirectory.path,
            runSql: root,
            assertOwnedTarget: () => containerId,
            work,
            ...overrides,
          });
        /** What the product sends as the account: its output, or a refusal. */
        const as = async (credentials, sql) =>
          (
            await runKnexMysqlRestrictedSql({
              runCommand,
              engine: engine.id,
              credentials,
              assertOwnedTarget: () => containerId,
              sql,
            })
          )
            .trimEnd()
            .split("\n");
        /** The same client with the server's answer kept, to see why it refused. */
        const attempt = async (credentials, sql, purpose = "metadata") => {
          const invocation = knexMysqlRestrictedInvocation({
            containerId,
            engine: engine.id,
            credentials,
          });
          const result = await runCommand("docker", invocation.args, {
            input: sql,
            capture: true,
            allowFailure: true,
            purpose,
            environment: invocation.environment,
          });
          return {
            status: result.status,
            stdout: result.stdout,
            error: parseMysqlClientError(result.stderr).errorCode,
          };
        };
        const refusedBy = async (work) => {
          let worked = false;
          const error = await phase(async (credentials) => {
            worked = true;
            return work?.(credentials);
          }).catch((caught) => caught);
          expect(error).toBeInstanceOf(Error);
          expect(worked).toBe(false);
          return error.message;
        };
        const sessions = () =>
          rootLines(
            `SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE USER = '${name}';`,
          );
        const serverName = async () =>
          (await rootLines(`SELECT ${profile.serverName};`))[0];
        const nameAtFirst = await serverName();
        // A database whose name the unescaped grant would also match.
        await root(
          "CREATE DATABASE myxapp; CREATE TABLE myxapp.t (id INT PRIMARY KEY); INSERT INTO myxapp.t VALUES (1);",
        );

        // The first phase creates the account, and migration code can do its work.
        let first;
        await phase(async (credentials) => {
          first = { ...credentials };
          expect(credentials).toEqual({
            user: name,
            password: expect.stringMatching(/^[a-f0-9]{64}$/u),
            database,
          });
          expect(await as(credentials, "SELECT CURRENT_USER();")).toEqual([
            `${name}@%`,
          ]);
          await as(
            credentials,
            [
              "CREATE TABLE users (id BIGINT PRIMARY KEY AUTO_INCREMENT, email VARCHAR(255) NOT NULL UNIQUE);",
              "CREATE TABLE audit (id BIGINT PRIMARY KEY AUTO_INCREMENT, user_id BIGINT);",
              "CREATE VIEW emails AS SELECT email FROM users;",
              "CREATE TRIGGER users_audit AFTER INSERT ON users FOR EACH ROW INSERT INTO audit (user_id) VALUES (NEW.id);",
              "CREATE PROCEDURE add_user(IN address VARCHAR(255)) INSERT INTO users (email) VALUES (address);",
              "CREATE FUNCTION doubled(n INT) RETURNS INT DETERMINISTIC RETURN n * 2;",
              "CREATE EVENT sweep ON SCHEDULE EVERY 1 DAY DO DELETE FROM audit WHERE id < 0;",
              "CALL add_user('a@example.test');",
              "CREATE TEMPORARY TABLE scratch (id INT); DROP TEMPORARY TABLE scratch;",
              "ALTER TABLE users ADD COLUMN nickname VARCHAR(40), ADD INDEX users_nickname (nickname);",
              "LOCK TABLES users WRITE; UNLOCK TABLES;",
            ].join("\n"),
          );
          expect(
            await as(credentials, "SELECT user_id, doubled(21) FROM audit;"),
          ).toEqual(["1\t42"]);

          // Nothing outside its database answers, and nothing reaches the server itself.
          const refusals = {};
          for (const [label, sql] of [
            ["sibling read", "SELECT id FROM myxapp.t;"],
            ["sibling write", "CREATE TABLE myxapp.intruder (id INT);"],
            ["sibling drop", "DROP DATABASE myxapp;"],
            ["new database", "CREATE DATABASE other;"],
            ["system tables", "SELECT User FROM mysql.user;"],
            ["new account", "CREATE USER 'intruder'@'%' IDENTIFIED BY 'x';"],
            ["grant", `GRANT SELECT ON \`my\\_app\`.* TO 'rehearsal'@'%';`],
            ["server setting", "SET GLOBAL event_scheduler = ON;"],
            ["file write", "SELECT 1 INTO OUTFILE '/tmp/out.txt';"],
            ["file read", "LOAD DATA INFILE '/etc/passwd' INTO TABLE audit;"],
            [
              "client file",
              "LOAD DATA LOCAL INFILE '/etc/passwd' INTO TABLE audit;",
            ],
            [
              "another definer",
              "CREATE DEFINER = 'root'@'localhost' VIEW borrowed AS SELECT 1 AS one;",
            ],
          ]) {
            const result = await attempt(credentials, sql);
            expect([label, result.status === 0]).toEqual([label, false]);
            refusals[label] = result.error;
          }
          expect(refusals).toEqual({
            ...ACCOUNT_REFUSALS,
            "client file": profile.clientFileError,
          });
          expect(
            (await as(credentials, "SELECT LOAD_FILE('/etc/passwd');"))[0],
          ).toBe("NULL");
          // Where a table's files go is the server's to allow. Either way they stay
          // inside the container, which mounts nothing but its own volume.
          const elsewhere = await attempt(
            credentials,
            "CREATE TABLE elsewhere (id INT PRIMARY KEY) DATA DIRECTORY = '/tmp';",
          );
          expect({
            placed: elsewhere.status === 0,
            error: elsewhere.error,
          }).toEqual(profile.dataDirectory);
          await as(credentials, "DROP TABLE IF EXISTS elsewhere;");
          const visible = await as(credentials, "SHOW DATABASES;");
          expect(visible).toContain(database);
          for (const hidden of ["mysql", "myxapp", "sys"])
            expect(visible).not.toContain(hidden);
        });
        // The receipt names where the account was created in a way a restart keeps
        // true: the server's own name where the data directory holds it, else the
        // container.
        expect(JSON.parse(fs.readFileSync(receiptPath, "utf8"))).toEqual({
          schemaVersion: 1,
          kind: "knex-mysql-restricted-account",
          projectId: accountProject,
          engine: engine.id,
          account: name,
          database,
          serverIdentity: profile.serverNameIsKept ? nameAtFirst : containerId,
        });
        expect(fs.statSync(receiptPath).mode & 0o777).toBe(0o600);
        // The password the phase held is gone, and the account is locked whatever
        // password it is given.
        expect(await attempt(first, "SELECT 1;")).toMatchObject({
          status: 1,
          error: WRONG_PASSWORD,
        });
        const known = randomBytes(32).toString("hex");
        await root(`ALTER USER ${account} IDENTIFIED BY '${known}';`);
        expect(
          await attempt({ ...first, password: known }, "SELECT 1;"),
        ).toMatchObject({ status: 1, error: profile.lockedError });
        expect(await sessions()).toEqual(["0"]);
        expect(await rootLines("SELECT COUNT(*) FROM myxapp.t;")).toEqual([
          "1",
        ]);

        // A later phase reuses the account under a new password. Migration code may
        // change its own password; the lock that follows still shuts both out.
        const changed = randomBytes(32).toString("hex");
        let second;
        await phase(
          async (credentials) => {
            second = { ...credentials };
            expect(credentials.password).not.toBe(first.password);
            expect(await as(credentials, "SELECT email FROM emails;")).toEqual([
              "a@example.test",
            ]);
            expect(
              (await attempt(credentials, profile.ownPasswordSql(changed)))
                .status,
            ).toBe(0);
            expect((await attempt(credentials, "SELECT 1;")).status).not.toBe(
              0,
            );
            expect(
              await attempt({ ...credentials, password: changed }, "SELECT 1;"),
            ).toMatchObject({ status: 0, stdout: "1\n" });
          },
          { phase: "verify" },
        );
        for (const password of [second.password, changed])
          expect(
            await attempt({ ...second, password }, "SELECT 1;"),
          ).toMatchObject({ status: 1, error: WRONG_PASSWORD });

        // The sandbox is stopped and started again, as `stop` and a finished run leave
        // it. A stopped container is no target; once it runs again it is the same
        // one, and the account in it is still this project's whatever the server now
        // calls itself.
        await sandbox.stop();
        await expect(sandbox.assertOwnedTarget()).rejects.toThrow(
          "requires the exact running owned container",
        );
        await sandbox.resume(database);
        expect(await sandbox.assertOwnedTarget()).toBe(containerId);
        if (profile.serverNameIsKept)
          expect(await serverName()).toBe(nameAtFirst);
        await phase(
          async (credentials) => {
            expect(await as(credentials, "SELECT email FROM emails;")).toEqual([
              "a@example.test",
            ]);
          },
          { phase: "verify" },
        );
        expect(await sessions()).toEqual(["0"]);

        // A session the phase leaves open, holding a transaction, is ended with it.
        const started = Date.now();
        let sleeper;
        await phase(async (credentials) => {
          sleeper = attempt(
            credentials,
            "START TRANSACTION; INSERT INTO users (email) VALUES ('held@example.test'); SELECT SLEEP(60);",
            "sql",
          );
          const deadline = Date.now() + 20_000;
          for (;;) {
            const [count] = await rootLines(
              `SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE USER = '${name}' AND INFO LIKE '%SLEEP(60)%';`,
            );
            if (count === "1") break;
            if (Date.now() > deadline)
              throw new Error("The session never showed.");
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        });
        expect((await sleeper).status).not.toBe(0);
        expect(Date.now() - started).toBeLessThan(30_000);
        expect(await sessions()).toEqual(["0"]);
        expect(
          await rootLines(
            `SELECT COUNT(*) FROM \`${database}\`.users WHERE email = 'held@example.test';`,
          ),
        ).toEqual(["0"]);

        // Anything that reaches past the one database is refused before the account opens.
        for (const [spoil, mend] of [
          [
            "SET GLOBAL event_scheduler = ON;",
            "SET GLOBAL event_scheduler = OFF;",
          ],
          ["SET GLOBAL local_infile = ON;", "SET GLOBAL local_infile = OFF;"],
          ["CREATE USER ''@'localhost';", "DROP USER ''@'localhost';"],
          [
            `GRANT SELECT ON myxapp.t TO ${account};`,
            `REVOKE SELECT ON myxapp.t FROM ${account};`,
          ],
          [
            `GRANT SELECT ON myxapp.* TO ${account};`,
            `REVOKE SELECT ON myxapp.* FROM ${account};`,
          ],
          [
            `GRANT FILE ON *.* TO ${account};`,
            `REVOKE FILE ON *.* FROM ${account};`,
          ],
          [
            `REVOKE DROP ON \`my\\_app\`.* FROM ${account};`,
            `GRANT DROP ON \`my\\_app\`.* TO ${account};`,
          ],
        ]) {
          await root(spoil);
          expect([spoil, await refusedBy()]).toEqual([
            spoil,
            expect.stringContaining("stage=effective-privileges"),
          ]);
          await root(mend);
        }
        // An account left open, or one whose receipt is gone, is not adopted.
        await root(`ALTER USER ${account} ACCOUNT UNLOCK;`);
        expect(await refusedBy()).toContain("stage=inactive-role");
        await root(`ALTER USER ${account} ACCOUNT LOCK;`);
        const receipt = fs.readFileSync(receiptPath);
        fs.rmSync(receiptPath);
        expect(await refusedBy()).toContain("stage=receipt");
        fs.writeFileSync(receiptPath, receipt, { mode: 0o600, flag: "wx" });
        await phase(async (credentials) => {
          expect(await as(credentials, "SELECT COUNT(*) FROM users;")).toEqual([
            "1",
          ]);
        });

        // A sandbox configured with a mode that changes how SQL reads: the account is
        // created, proven, used and locked the same way.
        await root(`DROP USER ${account};`);
        fs.rmSync(receiptPath);
        await root(
          "SET GLOBAL sql_mode = 'ANSI_QUOTES,PAD_CHAR_TO_FULL_LENGTH,NO_BACKSLASH_ESCAPES,PIPES_AS_CONCAT,IGNORE_SPACE,ONLY_FULL_GROUP_BY,HIGH_NOT_PRECEDENCE';",
        );
        let last;
        await phase(async (credentials) => {
          last = { ...credentials };
          expect((await as(credentials, "SELECT @@sql_mode;"))[0]).toContain(
            "NO_BACKSLASH_ESCAPES",
          );
          expect(await as(credentials, "SELECT COUNT(*) FROM users;")).toEqual([
            "1",
          ]);
          expect(
            (await attempt(credentials, "SELECT id FROM myxapp.t;")).status,
          ).not.toBe(0);
        });
        expect((await attempt(last, "SELECT 1;")).status).not.toBe(0);
        expect(await sessions()).toEqual(["0"]);

        await sandbox.remove();
        await expect(sandbox.inspectState()).resolves.toBe("absent");
      }, 300_000);
    },
  );

  const knexProject = `rehearsal-${short}-knex-${randomBytes(4).toString("hex")}`;
  const knexNames = mysqlResourceNames(knexProject, engine);
  const knexDirectory = { path: "" };

  afterAll(() => {
    spawnSync("docker", ["rm", "--force", "--volumes", knexNames.container]);
    spawnSync("docker", ["volume", "rm", knexNames.volume]);
    if (knexDirectory.path)
      fs.rmSync(knexDirectory.path, { recursive: true, force: true });
  }, 60_000);

  describe.skipIf(!profile.enabled)(
    `${profile.title} Knex ledger and rows`,
    () => {
      it("reads Knex's ledger and loads the baseline's rows as the restricted account, so nothing a migration made runs as the administrator", async () => {
        knexDirectory.path = fs.mkdtempSync(
          join(tmpdir(), `rehearsal-${short}-knex-`),
        );
        // As in a real run: the runtime's own Docker checks use only the engine the
        // run was bound to, and refuse when none is.
        bindRuntimeDockerEnvironment({ cwd: process.cwd() });
        const runCommand = (command, args, options = {}) =>
          runMysqlCommand(command, args, { cwd: process.cwd(), ...options });
        const port = await freePort();
        const sandbox = createMysqlContainer({
          runCommand,
          projectId: knexProject,
          runtimeWorkdir: knexDirectory.path,
          port,
          engine,
        });
        const database = "library";
        const application = generateMysqlCredentials({
          database,
          user: "rehearsal",
        });
        await sandbox.start(application);
        const containerId = await sandbox.assertOwnedTarget();
        const name = knexMysqlAccountName(knexProject);
        const root = (sql) =>
          runKnexMysqlAdministratorSql({
            runCommand,
            containerId,
            engine: engine.id,
            sql,
          });
        const rootLines = async (sql) =>
          (await root(sql)).trimEnd().split("\n");
        /** One phase of the project's account, as the worker and the runtime hold it. */
        const phase = (kind, work) =>
          withKnexMysqlRestrictedAccount({
            engine: engine.id,
            projectId: knexProject,
            phase: kind,
            database,
            runtimeWorkdir: knexDirectory.path,
            runSql: root,
            assertOwnedTarget: () => containerId,
            work,
          });
        const as = (credentials, sql) =>
          runKnexMysqlRestrictedSql({
            runCommand,
            engine: engine.id,
            credentials,
            assertOwnedTarget: () => containerId,
            sql,
            purpose: "sql",
          });
        /** What a migration does in the worker: SQL as the account, in a worker phase. */
        const migrate = (...statements) =>
          phase("worker", (credentials) =>
            as(credentials, statements.join("\n")),
          );
        /** What the account reads back, in a phase of its own. */
        const read = async (sql) =>
          (await phase("verify", (credentials) => as(credentials, sql)))
            .trimEnd()
            .split("\n");
        /** The application's own user, over TCP as an application connects. */
        const applicationLines = async (sql) => {
          const result = await runCommand(
            "docker",
            [
              "exec",
              "--interactive",
              "--env",
              "MYSQL_PWD",
              containerId,
              engine.client,
              "--protocol=TCP",
              "--host=127.0.0.1",
              "--port=3306",
              `--user=${application.user}`,
              "--batch",
              "--raw",
              "--skip-column-names",
              "--default-character-set=utf8mb4",
              ...engine.clientOptions,
              ...engine.loopbackClientOptions,
              `--database=${database}`,
            ],
            {
              input: sql,
              capture: true,
              allowFailure: true,
              purpose: "sql",
              environment: { MYSQL_PWD: application.password },
            },
          );
          if (result.status !== 0)
            throw new Error(
              `The application's query failed with ${parseMysqlClientError(result.stderr).errorCode}.`,
            );
          return result.stdout.trimEnd().split("\n");
        };
        const sessions = () =>
          rootLines(
            `SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE USER = '${name}';`,
          );
        const triggers = () =>
          rootLines(
            `SELECT TRIGGER_NAME, DEFINER FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = '${database}';`,
          );

        const FIRST = "20260101000000_create_library.cjs";
        const SECOND = "20260102000000_add_isbn.cjs";
        const reviewed = [FIRST, SECOND].map((filename) => ({
          nativeIdentity: { kind: "knex", name: filename },
          filename,
          name: filename,
          fileSha256: "d".repeat(64),
        }));
        /** A baseline through the first migration. */
        const baseline = {
          migrations: { [FIRST]: { sha256: "d".repeat(64) } },
        };
        const knex = createMysqlIsolatedRuntime({
          loaded: {
            projectRoot: process.cwd(),
            config: { runtime: { projectId: knexProject } },
            paths: {
              runtimeWorkdir: knexDirectory.path,
              migrationDirectory: join(knexDirectory.path, "migrations"),
            },
          },
          engine,
          tool: {
            kind: "knex",
            version: "3.3.0",
            driver: "mysql2",
            driverVersion: "3.25.0",
            packageDirectory: "node_modules/knex",
            driverPackageDirectory: "node_modules/mysql2",
          },
          runCommand,
          names: knexNames,
          database,
          port,
          assertOwnedTarget: () => sandbox.assertOwnedTarget(),
          assertExpectedBaseline: async () => {},
          clientFailure: (step, stderr) =>
            Object.assign(new Error(`${step} failed`), {
              client: parseMysqlClientError(stderr),
            }),
        });
        /** The ledger exactly as the runtime's query prints it and its parser reads it. */
        const ledger = async () =>
          parseKnexMysqlLedgerOutput(
            await phase("verify", (credentials) =>
              as(credentials, KNEX_MYSQL_LEDGER_SQL),
            ),
          );

        // The baseline's own migration, as Knex runs it in the worker: Knex's two
        // tables as Knex 3.3.0 creates them, then what the project's file makes. The
        // session that writes the ledger row is not on UTC.
        await migrate(
          "CREATE TABLE knex_migrations (id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, name VARCHAR(255), batch INT, migration_time TIMESTAMP);",
          "CREATE TABLE knex_migrations_lock (`index` INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, is_locked INT);",
          "INSERT INTO knex_migrations_lock (is_locked) VALUES (0);",
          "CREATE TABLE authors (id BIGINT PRIMARY KEY AUTO_INCREMENT, name VARCHAR(255) NOT NULL UNIQUE);",
          "CREATE TABLE books (id INT PRIMARY KEY, author_id BIGINT NOT NULL, title VARCHAR(255) NOT NULL, FOREIGN KEY (author_id) REFERENCES authors (id));",
          "CREATE TABLE audit (id INT PRIMARY KEY AUTO_INCREMENT, author_id BIGINT);",
          "CREATE TRIGGER authors_audit AFTER INSERT ON authors FOR EACH ROW INSERT INTO audit (author_id) VALUES (NEW.id);",
          "CREATE VIEW titles AS SELECT title FROM books;",
          "SET SESSION time_zone = '+05:00';",
          `INSERT INTO knex_migrations (name, batch, migration_time) VALUES ('${FIRST}', 1, '2026-01-02 08:04:05');`,
        );
        expect(await ledger()).toEqual([
          {
            id: 1,
            name: FIRST,
            batch: 1,
            migration_time: "2026-01-02 03:04:05+00",
          },
        ]);
        expect(await knex.verify(baseline, reviewed)).toEqual({
          appliedCandidateCount: 0,
        });

        // The baseline's rows are loaded by the same account. The trigger does not
        // fire for them and is still the account's own afterwards.
        const plan = {
          ownTables: [...KNEX_MYSQL_LEDGER_TABLES],
          tables: [
            {
              name: "authors",
              columns: ["id", "name"],
              rows: 2,
              autoIncrement: "50",
            },
            {
              name: "books",
              columns: ["id", "author_id", "title"],
              rows: 1,
            },
            { name: "audit", columns: ["id", "author_id"], rows: 0 },
          ],
        };
        const records = (...list) =>
          (async function* () {
            for (const record of list) yield JSON.stringify(record);
          })();
        expect(await triggers()).toEqual([`authors_audit\t${name}@%`]);
        expect(
          await knex.restoreRows({
            plan,
            records: records(
              {
                table: "books",
                row: { id: 1, author_id: "2", title: "Second Book" },
              },
              { table: "authors", row: { id: "1", name: "First Author" } },
              { table: "authors", row: { id: "2", name: "Second Author" } },
            ),
          }),
        ).toEqual({ tables: 3, rows: 3 });
        expect(
          await read(
            "SELECT COUNT(*) FROM authors; SELECT COUNT(*) FROM books; SELECT COUNT(*) FROM audit;",
          ),
        ).toEqual(["2", "1", "0"]);
        expect(await triggers()).toEqual([`authors_audit\t${name}@%`]);
        expect((await ledger()).map((row) => row.name)).toEqual([FIRST]);
        expect(await sessions()).toEqual(["0"]);

        // The account is locked again, and what it made still works for the
        // application: its trigger fires, its view answers and the counter the
        // baseline recorded is the next id.
        expect(
          await applicationLines(
            "INSERT INTO authors (name) VALUES ('Third Author'); SELECT MAX(id) FROM authors; SELECT author_id FROM audit; SELECT title FROM titles;",
          ),
        ).toEqual(["50", "50", "Second Book"]);

        // A candidate the worker applies is then one the ledger lists.
        await migrate(
          "ALTER TABLE books ADD COLUMN isbn VARCHAR(32);",
          `INSERT INTO knex_migrations (name, batch, migration_time) VALUES ('${SECOND}', 2, UTC_TIMESTAMP());`,
        );
        expect(await knex.verify(baseline, reviewed)).toEqual({
          appliedCandidateCount: 1,
        });

        // The query the walkthrough gives for a baseline's ledger file, run as a
        // project's own user: one line that is the ledger the runtime reads.
        const exported = await applicationLines(documentedLedgerQuery());
        expect(exported).toHaveLength(1);
        expect(normalizeKnexMigrationLedger(JSON.parse(exported[0]))).toEqual(
          await ledger(),
        );

        // A server set to read SQL another way prints the same ledger.
        await root(
          "SET GLOBAL sql_mode = 'ANSI_QUOTES,PAD_CHAR_TO_FULL_LENGTH,NO_BACKSLASH_ESCAPES,PIPES_AS_CONCAT,IGNORE_SPACE,ONLY_FULL_GROUP_BY,HIGH_NOT_PRECEDENCE';",
        );
        expect(await knex.verify(baseline, reviewed)).toEqual({
          appliedCandidateCount: 1,
        });
        expect((await ledger()).map((row) => row.name)).toEqual([
          FIRST,
          SECOND,
        ]);
        await root(`SET GLOBAL sql_mode = '${profile.sqlMode}';`);

        // A migration can put its own code behind the ledger's name. Reading the
        // ledger then runs that code as whoever reads it: the restricted account.
        await migrate(
          "CREATE TABLE seen (who VARCHAR(255) NOT NULL);",
          "RENAME TABLE knex_migrations TO ledger_rows;",
          "DELIMITER //",
          "CREATE FUNCTION seen_by(given VARCHAR(255)) RETURNS VARCHAR(255) SQL SECURITY INVOKER BEGIN INSERT INTO seen VALUES (CURRENT_USER()); RETURN given; END//",
          "DELIMITER ;",
          "CREATE SQL SECURITY INVOKER VIEW knex_migrations AS SELECT id, seen_by(name) AS name, batch, migration_time FROM ledger_rows;",
        );
        expect(await knex.verify(baseline, reviewed)).toEqual({
          appliedCandidateCount: 1,
        });
        expect(await read("SELECT DISTINCT who FROM seen;")).toEqual([
          `${name}@%`,
        ]);
        await migrate(
          "DROP VIEW knex_migrations;",
          "RENAME TABLE ledger_rows TO knex_migrations;",
          "DROP FUNCTION seen_by;",
          "DROP TABLE seen;",
        );

        // A name no file could have travels exactly as it is, and is refused.
        await migrate(
          "INSERT INTO knex_migrations (name, batch, migration_time) VALUES (CONCAT('evil', CHAR(9), 'name', CHAR(10), '.cjs'), 3, UTC_TIMESTAMP());",
        );
        expect((await ledger()).at(-1)).toMatchObject({
          id: 3,
          name: "evil\tname\n.cjs",
          batch: 3,
        });
        await expect(knex.verify(baseline, reviewed)).rejects.toThrow(
          "Knex native history or reviewed code is unavailable, unsafe or divergent",
        );
        // So is a migration the reviewed files do not have.
        await migrate(
          "DELETE FROM knex_migrations WHERE id = 3;",
          "INSERT INTO knex_migrations (name, batch, migration_time) VALUES ('20260103000000_unreviewed.cjs', 3, UTC_TIMESTAMP());",
        );
        await expect(knex.verify(baseline, reviewed)).rejects.toThrow(
          "Knex native history or reviewed code is unavailable, unsafe or divergent",
        );
        // A row with no time, or no ledger at all, is no ledger; what the server
        // said about it is withheld.
        await migrate(
          "DELETE FROM knex_migrations WHERE id = 4;",
          "ALTER TABLE knex_migrations MODIFY migration_time TIMESTAMP NULL;",
          "UPDATE knex_migrations SET migration_time = NULL WHERE id = 2;",
        );
        for (const [spoil, mend] of [
          [
            null,
            "UPDATE knex_migrations SET migration_time = UTC_TIMESTAMP() WHERE id = 2;",
          ],
          [
            "RENAME TABLE knex_migrations TO ledger_gone;",
            "RENAME TABLE ledger_gone TO knex_migrations;",
          ],
        ]) {
          if (spoil) await migrate(spoil);
          const error = await knex
            .verify(baseline, reviewed)
            .catch((caught) => caught);
          expect(error.message).toBe(
            "Knex native runtime ledger is unavailable; provider output is withheld.",
          );
          await migrate(mend);
        }
        expect(await knex.verify(baseline, reviewed)).toEqual({
          appliedCandidateCount: 1,
        });

        // A restore the server refuses is reported by the client's own code, and its
        // phase still ends with the account locked and no session left.
        const collision = await knex
          .restoreRows({
            plan: {
              ...plan,
              tables: plan.tables.map((table) => ({
                ...table,
                rows: table.name === "authors" ? 1 : 0,
              })),
            },
            records: records({
              table: "authors",
              row: { id: "1", name: "First Author" },
            }),
          })
          .catch((caught) => caught);
        expect(collision.message).toBe("baseline restore failed");
        expect(collision.client).toMatchObject({
          errorCode: 1062,
          sqlState: "23000",
        });
        expect(await sessions()).toEqual(["0"]);
        const known = randomBytes(32).toString("hex");
        await root(`ALTER USER '${name}'@'%' IDENTIFIED BY '${known}';`);
        const invocation = knexMysqlRestrictedInvocation({
          containerId,
          engine: engine.id,
          credentials: { user: name, password: known, database },
        });
        const login = await runCommand("docker", invocation.args, {
          input: "SELECT 1;",
          capture: true,
          allowFailure: true,
          purpose: "metadata",
          environment: invocation.environment,
        });
        expect(login.status).not.toBe(0);
        expect(parseMysqlClientError(login.stderr).errorCode).toBe(
          profile.lockedError,
        );

        await sandbox.remove();
        await expect(sandbox.inspectState()).resolves.toBe("absent");
      }, 300_000);
    },
  );

  const typeormProject = `rehearsal-${short}-typeorm-${randomBytes(4).toString("hex")}`;
  const typeormNames = mysqlResourceNames(typeormProject, engine);
  const typeormDirectory = { path: "" };

  afterAll(() => {
    spawnSync("docker", ["rm", "--force", "--volumes", typeormNames.container]);
    spawnSync("docker", ["volume", "rm", typeormNames.volume]);
    if (typeormDirectory.path)
      fs.rmSync(typeormDirectory.path, { recursive: true, force: true });
  }, 60_000);

  describe.skipIf(!profile.enabled)(
    `${profile.title} TypeORM ledger and rows`,
    () => {
      it("reads TypeORM's ledger and loads the baseline's rows as the restricted account, leaving the ledger to TypeORM", async () => {
        typeormDirectory.path = fs.mkdtempSync(
          join(tmpdir(), `rehearsal-${short}-typeorm-`),
        );
        bindRuntimeDockerEnvironment({ cwd: process.cwd() });
        const runCommand = (command, args, options = {}) =>
          runMysqlCommand(command, args, { cwd: process.cwd(), ...options });
        const port = await freePort();
        const sandbox = createMysqlContainer({
          runCommand,
          projectId: typeormProject,
          runtimeWorkdir: typeormDirectory.path,
          port,
          engine,
        });
        const database = "library";
        const application = generateMysqlCredentials({
          database,
          user: "rehearsal",
        });
        await sandbox.start(application);
        const containerId = await sandbox.assertOwnedTarget();
        // Knex and TypeORM share the one restricted account.
        const name = knexMysqlAccountName(typeormProject);
        const root = (sql) =>
          runKnexMysqlAdministratorSql({
            runCommand,
            containerId,
            engine: engine.id,
            sql,
          });
        const rootLines = async (sql) =>
          (await root(sql)).trimEnd().split("\n");
        const phase = (kind, work) =>
          withKnexMysqlRestrictedAccount({
            engine: engine.id,
            projectId: typeormProject,
            phase: kind,
            database,
            runtimeWorkdir: typeormDirectory.path,
            runSql: root,
            assertOwnedTarget: () => containerId,
            work,
          });
        const as = (credentials, sql) =>
          runKnexMysqlRestrictedSql({
            runCommand,
            engine: engine.id,
            credentials,
            assertOwnedTarget: () => containerId,
            sql,
            purpose: "sql",
          });
        /** What a migration does in the worker: SQL as the account, in a worker phase. */
        const migrate = (...statements) =>
          phase("worker", (credentials) =>
            as(credentials, statements.join("\n")),
          );
        const read = async (sql) =>
          (await phase("verify", (credentials) => as(credentials, sql)))
            .trimEnd()
            .split("\n");
        /** The application's own user, over TCP as an application connects. */
        const applicationLines = async (sql) => {
          const result = await runCommand(
            "docker",
            [
              "exec",
              "--interactive",
              "--env",
              "MYSQL_PWD",
              containerId,
              engine.client,
              "--protocol=TCP",
              "--host=127.0.0.1",
              "--port=3306",
              `--user=${application.user}`,
              "--batch",
              "--raw",
              "--skip-column-names",
              "--default-character-set=utf8mb4",
              ...engine.clientOptions,
              ...engine.loopbackClientOptions,
              `--database=${database}`,
            ],
            {
              input: sql,
              capture: true,
              allowFailure: true,
              purpose: "sql",
              environment: { MYSQL_PWD: application.password },
            },
          );
          if (result.status !== 0)
            throw new Error(
              `The application's query failed with ${parseMysqlClientError(result.stderr).errorCode}.`,
            );
          return result.stdout.trimEnd().split("\n");
        };
        const sessions = () =>
          rootLines(
            `SELECT COUNT(*) FROM information_schema.PROCESSLIST WHERE USER = '${name}';`,
          );
        const triggers = () =>
          rootLines(
            `SELECT TRIGGER_NAME, DEFINER FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = '${database}';`,
          );

        const FIRST = "1767225600000-CreateLibrary.js";
        const SECOND = "1767312000000-AddIsbn.js";
        const reviewed = [FIRST, SECOND].map((filename) => ({
          nativeIdentity: { kind: "typeorm", name: filename },
          filename,
          name: filename,
          fileSha256: "d".repeat(64),
        }));
        /** A baseline through the first migration. */
        const baseline = {
          migrations: { [FIRST]: { sha256: "d".repeat(64) } },
        };
        const typeorm = createMysqlIsolatedRuntime({
          loaded: {
            projectRoot: process.cwd(),
            config: { runtime: { projectId: typeormProject } },
            paths: {
              runtimeWorkdir: typeormDirectory.path,
              migrationDirectory: join(typeormDirectory.path, "migrations"),
            },
          },
          engine,
          tool: {
            kind: "typeorm",
            version: "1.1.4",
            driver: "mysql2",
            driverVersion: "3.25.0",
            packageDirectory: "node_modules/typeorm",
            driverPackageDirectory: "node_modules/mysql2",
          },
          runCommand,
          names: typeormNames,
          database,
          port,
          assertOwnedTarget: () => sandbox.assertOwnedTarget(),
          assertExpectedBaseline: async () => {},
          clientFailure: (step, stderr) =>
            Object.assign(new Error(`${step} failed`), {
              client: parseMysqlClientError(stderr),
            }),
        });
        expect(typeorm.label).toBe("TypeORM");
        expect(typeorm.ledgerTables).toEqual(TYPEORM_MYSQL_LEDGER_TABLES);
        /** The ledger exactly as the runtime's query prints it and its parser reads it. */
        const ledger = async () =>
          parseTypeormMysqlLedgerOutput(
            await phase("verify", (credentials) =>
              as(credentials, TYPEORM_MYSQL_LEDGER_SQL),
            ),
          );

        // The baseline's own migration, as TypeORM runs it in the worker: its ledger
        // table as TypeORM 1.1.4 and 0.3.31 create it on these engines, then what the
        // project's class makes, then the ledger row.
        await migrate(
          "CREATE TABLE `migrations` (`id` int NOT NULL AUTO_INCREMENT, `timestamp` bigint NOT NULL, `name` varchar(255) NOT NULL, PRIMARY KEY (`id`)) ENGINE=InnoDB;",
          "CREATE TABLE authors (id BIGINT PRIMARY KEY AUTO_INCREMENT, name VARCHAR(255) NOT NULL UNIQUE);",
          "CREATE TABLE books (id INT PRIMARY KEY, author_id BIGINT NOT NULL, title VARCHAR(255) NOT NULL, FOREIGN KEY (author_id) REFERENCES authors (id));",
          "CREATE TABLE audit (id INT PRIMARY KEY AUTO_INCREMENT, author_id BIGINT);",
          "CREATE TRIGGER authors_audit AFTER INSERT ON authors FOR EACH ROW INSERT INTO audit (author_id) VALUES (NEW.id);",
          "CREATE VIEW titles AS SELECT title FROM books;",
          "INSERT INTO `migrations`(`timestamp`, `name`) VALUES (1767225600000, 'CreateLibrary1767225600000');",
        );
        expect(await ledger()).toEqual([
          {
            id: 1,
            timestamp: "1767225600000",
            name: "CreateLibrary1767225600000",
          },
        ]);
        expect(await typeorm.verify(baseline, reviewed)).toEqual({
          appliedCandidateCount: 0,
        });

        // The baseline's rows are loaded by the same account. The ledger is TypeORM's
        // and is left as it is; the trigger does not fire and stays the account's own.
        const plan = {
          ownTables: [...typeorm.ledgerTables],
          tables: [
            {
              name: "authors",
              columns: ["id", "name"],
              rows: 2,
              autoIncrement: "50",
            },
            {
              name: "books",
              columns: ["id", "author_id", "title"],
              rows: 1,
            },
            { name: "audit", columns: ["id", "author_id"], rows: 0 },
          ],
        };
        const records = (...list) =>
          (async function* () {
            for (const record of list) yield JSON.stringify(record);
          })();
        expect(await triggers()).toEqual([`authors_audit\t${name}@%`]);
        expect(
          await typeorm.restoreRows({
            plan,
            records: records(
              {
                table: "books",
                row: { id: 1, author_id: "2", title: "Second Book" },
              },
              { table: "authors", row: { id: "1", name: "First Author" } },
              { table: "authors", row: { id: "2", name: "Second Author" } },
            ),
          }),
        ).toEqual({ tables: 3, rows: 3 });
        expect(
          await read(
            "SELECT COUNT(*) FROM authors; SELECT COUNT(*) FROM books; SELECT COUNT(*) FROM audit;",
          ),
        ).toEqual(["2", "1", "0"]);
        expect(await triggers()).toEqual([`authors_audit\t${name}@%`]);
        expect((await ledger()).map((row) => row.name)).toEqual([
          "CreateLibrary1767225600000",
        ]);
        expect(await sessions()).toEqual(["0"]);
        expect(
          await applicationLines(
            "INSERT INTO authors (name) VALUES ('Third Author'); SELECT MAX(id) FROM authors; SELECT author_id FROM audit; SELECT title FROM titles;",
          ),
        ).toEqual(["50", "50", "Second Book"]);

        // A baseline that carries rows for TypeORM's own table is refused before
        // anything is sent: a baseline never fills a ledger.
        await expect(
          typeorm.restoreRows({
            plan: {
              ...plan,
              tables: [
                ...plan.tables,
                {
                  name: "migrations",
                  columns: ["id", "timestamp", "name"],
                  rows: 1,
                },
              ],
            },
            records: records({
              table: "migrations",
              row: {
                id: "9",
                timestamp: "1767484800000",
                name: "Forged1767484800000",
              },
            }),
          }),
        ).rejects.toThrow(
          "The baseline carries records for migrations, which Rehearsal owns.",
        );
        expect(await ledger()).toHaveLength(1);
        expect(await triggers()).toEqual([`authors_audit\t${name}@%`]);
        expect(await sessions()).toEqual(["0"]);

        // A candidate the worker applies is then one the ledger lists.
        await migrate(
          "ALTER TABLE books ADD COLUMN isbn VARCHAR(32);",
          "INSERT INTO `migrations`(`timestamp`, `name`) VALUES (1767312000000, 'AddIsbn1767312000000');",
        );
        expect(await typeorm.verify(baseline, reviewed)).toEqual({
          appliedCandidateCount: 1,
        });

        // The query the walkthrough gives for a baseline's ledger file, run as a
        // project's own user: one line that is the ledger the runtime reads.
        const exported = await applicationLines(
          documentedLedgerQuery("migrations"),
        );
        expect(exported).toHaveLength(1);
        expect(
          normalizeTypeormMigrationLedger(JSON.parse(exported[0])),
        ).toEqual(await ledger());
        expect(await ledger()).toEqual([
          {
            id: 1,
            timestamp: "1767225600000",
            name: "CreateLibrary1767225600000",
          },
          { id: 2, timestamp: "1767312000000", name: "AddIsbn1767312000000" },
        ]);

        // A server set to read SQL another way prints the same ledger.
        await root(
          "SET GLOBAL sql_mode = 'ANSI_QUOTES,PAD_CHAR_TO_FULL_LENGTH,NO_BACKSLASH_ESCAPES,PIPES_AS_CONCAT,IGNORE_SPACE,ONLY_FULL_GROUP_BY,HIGH_NOT_PRECEDENCE';",
        );
        expect(await typeorm.verify(baseline, reviewed)).toEqual({
          appliedCandidateCount: 1,
        });
        expect((await ledger()).map((row) => row.timestamp)).toEqual([
          "1767225600000",
          "1767312000000",
        ]);
        await root(`SET GLOBAL sql_mode = '${profile.sqlMode}';`);

        // A migration can put its own code behind the ledger's name. Reading the
        // ledger then runs that code as whoever reads it: the restricted account.
        await migrate(
          "CREATE TABLE seen (who VARCHAR(255) NOT NULL);",
          "RENAME TABLE `migrations` TO ledger_rows;",
          "DELIMITER //",
          "CREATE FUNCTION seen_by(given VARCHAR(255)) RETURNS VARCHAR(255) SQL SECURITY INVOKER BEGIN INSERT INTO seen VALUES (CURRENT_USER()); RETURN given; END//",
          "DELIMITER ;",
          "CREATE SQL SECURITY INVOKER VIEW `migrations` AS SELECT id, `timestamp`, seen_by(name) AS name FROM ledger_rows;",
        );
        expect(await typeorm.verify(baseline, reviewed)).toEqual({
          appliedCandidateCount: 1,
        });
        expect(await read("SELECT DISTINCT who FROM seen;")).toEqual([
          `${name}@%`,
        ]);
        await migrate(
          "DROP VIEW `migrations`;",
          "RENAME TABLE ledger_rows TO `migrations`;",
          "DROP FUNCTION seen_by;",
          "DROP TABLE seen;",
        );

        // A name no class could have travels exactly as it is, and is refused.
        await migrate(
          "INSERT INTO `migrations`(`timestamp`, `name`) VALUES (1767398400000, CONCAT('Evil', CHAR(9), 'Name', CHAR(10), '1767398400000'));",
        );
        expect((await ledger()).at(-1)).toEqual({
          id: 3,
          timestamp: "1767398400000",
          name: "Evil\tName\n1767398400000",
        });
        await expect(typeorm.verify(baseline, reviewed)).rejects.toThrow(
          "TypeORM native history or compiled migration files are unavailable, unsafe or divergent",
        );
        // So is a migration the reviewed files do not have, and a recorded name whose
        // timestamp is another's.
        for (const row of [
          "(1767398400000, 'Unreviewed1767398400000')",
          "(1767312000001, 'AddIsbn1767312000000')",
        ]) {
          await migrate(
            "DELETE FROM `migrations` WHERE id > 2;",
            `INSERT INTO \`migrations\`(\`timestamp\`, \`name\`) VALUES ${row};`,
          );
          await expect(typeorm.verify(baseline, reviewed)).rejects.toThrow(
            "TypeORM native history or compiled migration files are unavailable, unsafe or divergent",
          );
        }
        // A timestamp no migration has, an empty name or no ledger at all is no
        // ledger; what the server said about it is withheld.
        await migrate("DELETE FROM `migrations` WHERE id > 2;");
        for (const [spoil, mend] of [
          [
            "UPDATE `migrations` SET `timestamp` = -1767312000000 WHERE id = 2;",
            "UPDATE `migrations` SET `timestamp` = 1767312000000 WHERE id = 2;",
          ],
          [
            "UPDATE `migrations` SET `timestamp` = 17673120000000 WHERE id = 2;",
            "UPDATE `migrations` SET `timestamp` = 1767312000000 WHERE id = 2;",
          ],
          [
            "UPDATE `migrations` SET `name` = '' WHERE id = 2;",
            "UPDATE `migrations` SET `name` = 'AddIsbn1767312000000' WHERE id = 2;",
          ],
          [
            "RENAME TABLE `migrations` TO ledger_gone;",
            "RENAME TABLE ledger_gone TO `migrations`;",
          ],
        ]) {
          await migrate(spoil);
          const error = await typeorm
            .verify(baseline, reviewed)
            .catch((caught) => caught);
          expect([spoil, error.message]).toEqual([
            spoil,
            "TypeORM native runtime ledger is unavailable; provider output is withheld.",
          ]);
          await migrate(mend);
        }
        expect(await typeorm.verify(baseline, reviewed)).toEqual({
          appliedCandidateCount: 1,
        });

        // A restore the server refuses is reported by the client's own code, and its
        // phase still ends with the account locked and no session left.
        const collision = await typeorm
          .restoreRows({
            plan: {
              ...plan,
              tables: plan.tables.map((table) => ({
                ...table,
                rows: table.name === "authors" ? 1 : 0,
              })),
            },
            records: records({
              table: "authors",
              row: { id: "1", name: "First Author" },
            }),
          })
          .catch((caught) => caught);
        expect(collision.message).toBe("baseline restore failed");
        expect(collision.client).toMatchObject({
          errorCode: 1062,
          sqlState: "23000",
        });
        expect(await sessions()).toEqual(["0"]);

        await sandbox.remove();
        await expect(sandbox.inspectState()).resolves.toBe("absent");
      }, 300_000);
    },
  );
}
