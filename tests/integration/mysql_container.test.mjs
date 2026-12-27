// Runs a real, disposable MySQL 8.4 container. Opt in with
// REHEARSAL_MYSQL_CONTAINER_TEST=1 after pulling the pinned image; the test never pulls.
import { afterAll, describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MYSQL_IMAGE,
  mysqlClientArguments,
  mysqlEnvironmentFile,
  mysqlResourceNames,
  mysqlRunArguments,
} from "../../dist/src/targets/mysql/mysql_server.mjs";
import {
  applyMysqlPlainSql,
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
  decodeMysqlRow,
  mysqlForeignKeyViolationsSql,
  mysqlForeignKeysSql,
  mysqlInsertStatements,
  mysqlSelectRowsSql,
  mysqlTablesSql,
  parseMysqlForeignKeys,
  parseMysqlTables,
} from "../../dist/src/targets/mysql/mysql_rows.mjs";

const enabled = process.env.REHEARSAL_MYSQL_CONTAINER_TEST === "1";
const projectId = `rehearsal-mysql-test-${randomBytes(4).toString("hex")}`;
const names = mysqlResourceNames(projectId);
const database = "app";
const created = { container: false, volume: false, directory: "" };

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

const run = (sql) =>
  new Promise((resolve, reject) => {
    const child = spawn(
      "docker",
      mysqlClientArguments({ container: names.container, database }),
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
  throw new Error("MySQL did not start in time.");
};

afterAll(() => {
  if (created.container)
    spawnSync("docker", ["rm", "--force", "--volumes", names.container]);
  if (created.volume) spawnSync("docker", ["volume", "rm", names.volume]);
  if (created.directory)
    fs.rmSync(created.directory, { recursive: true, force: true });
}, 60_000);

describe.skipIf(!enabled)("MySQL 8.4 container", () => {
  it("starts inert and keeps a failed file's earlier DDL", async () => {
    docker(["image", "inspect", MYSQL_IMAGE]);
    created.directory = fs.mkdtempSync(join(tmpdir(), "rehearsal-mysql-"));
    const environmentFile = join(created.directory, "mysql.env");
    fs.writeFileSync(
      environmentFile,
      mysqlEnvironmentFile({
        rootPassword: randomBytes(24).toString("hex"),
        database,
        user: "rehearsal",
        password: randomBytes(24).toString("hex"),
      }),
      { mode: 0o600 },
    );
    docker(["volume", "create", "--label", names.label, names.volume]);
    created.volume = true;
    const port = await freePort();
    docker(mysqlRunArguments({ projectId, port, environmentFile }));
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
      bufferPool,
      sqlMode,
    ] = settings.split("|");
    expect(version).toMatch(/^8\.4\.[0-9]+$/u);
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
      bufferPool,
    }).toEqual({
      eventScheduler: "OFF",
      localInfile: "0",
      secureFilePriv: "NULL",
      logBin: "0",
      performanceSchema: "0",
      timeZone: "+00:00",
      characterSet: "utf8mb4",
      collation: "utf8mb4_0900_ai_ci",
      skipNameResolve: "1",
      bufferPool: String(128 * 1024 * 1024),
    });
    expect(sqlMode).toBe(
      "ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION",
    );

    let receipt = null;
    const receipts = {
      read: async () => receipt,
      write: async (name) => void (receipt = name),
      clear: async (name) => void (receipt = receipt === name ? null : receipt),
    };
    const digest = "b".repeat(64);
    const outcome = await applyMysqlPlainSql({
      receipts,
      run,
      files: [
        {
          filename: "20260101000000_create_users.sql",
          sql: "CREATE TABLE users (id BIGINT PRIMARY KEY AUTO_INCREMENT, email VARCHAR(255) NOT NULL UNIQUE);\nINSERT INTO users (email) VALUES ('a@example.test');\n",
          sha256: digest,
        },
        {
          filename: "20260102000000_orders.sql",
          sql: "CREATE TABLE orders (id BIGINT PRIMARY KEY, user_id BIGINT NOT NULL, FOREIGN KEY (user_id) REFERENCES users (id));\nALTER TABLE users ADD COLUMN nickname VARCHAR(40);\nALTER TABLE users ADD COLUMN broken NOT_A_TYPE;\n",
          sha256: digest,
        },
      ],
    });
    expect(outcome).toMatchObject({
      status: "failed",
      applied: ["20260101000000_create_users.sql"],
      filename: "20260102000000_orders.sql",
      error: { errorCode: 1064, sqlState: "42000", line: 3 },
      partialStateRetained: true,
    });
    expect(receipt).toBe("20260102000000_orders.sql");
    expect(
      await query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'app' ORDER BY table_name;",
      ),
    ).toEqual(["_rehearsal_mysql_history", "orders", "users"]);
    expect(
      await query(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'users' ORDER BY ordinal_position;",
      ),
    ).toEqual(["id", "email", "nickname"]);
    expect(
      await query("SELECT filename FROM `_rehearsal_mysql_history`;"),
    ).toEqual(["20260101000000_create_users.sql"]);
    await expect(
      applyMysqlPlainSql({ receipts, run, files: [] }),
    ).rejects.toThrow(/partly applied/u);
    const load = await run("SELECT 1 INTO OUTFILE '/tmp/out.txt';");
    expect(load.status).not.toBe(0);
    expect(load.stderr).toMatch(/ERROR 1290 \(HY000\)/u);
  }, 240_000);

  it("round-trips every carried type exactly and finds broken foreign keys", async () => {
    expect(created.container).toBe(true);
    await query(
      "CREATE TABLE kinds (id BIGINT UNSIGNED PRIMARY KEY, amount DECIMAL(30,10), ratio DOUBLE, small FLOAT, born DATE, at DATETIME(6), seen TIMESTAMP(3) NULL, span TIME, yr YEAR, raw VARBINARY(16), flags BIT(10), doc JSON, note TEXT, mood ENUM('ok','bad'), tags SET('a','b','c'), active TINYINT(1), halved BIGINT UNSIGNED AS (id DIV 2) STORED);",
    );
    const tables = parseMysqlTables(
      await query(`${mysqlTablesSql(database)};`),
    );
    const kinds = tables.find((table) => table.name === "kinds");
    expect(kinds.primaryKey).toEqual(["id"]);
    expect(kinds.columns.find((c) => c.name === "halved").generated).toBe(true);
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
      },
      { id: 1 },
    ];
    for (const statement of mysqlInsertStatements({
      table: kinds,
      rows: records,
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
    }))
      await query(`${statement};`);
    expect(await read()).toEqual(expected);

    await query(
      "CREATE TABLE parents (id INT PRIMARY KEY); CREATE TABLE children (id INT PRIMARY KEY, parent_id INT, FOREIGN KEY (parent_id) REFERENCES parents (id));",
    );
    await query(
      "SET FOREIGN_KEY_CHECKS = 0; INSERT INTO parents VALUES (1); INSERT INTO children VALUES (1, 1), (2, NULL), (3, 5);",
    );
    const [keysText] = await query(`${mysqlForeignKeysSql(database)};`);
    const keys = parseMysqlForeignKeys(keysText);
    const children = keys.find((key) => key.table === "children");
    expect(children).toMatchObject({
      columns: ["parent_id"],
      referencedTable: "parents",
      referencedColumns: ["id"],
    });
    expect(await query(`${mysqlForeignKeyViolationsSql(children)};`)).toEqual([
      "1",
    ]);
    const orders = keys.find((key) => key.table === "orders");
    expect(await query(`${mysqlForeignKeyViolationsSql(orders)};`)).toEqual([
      "0",
    ]);
  }, 120_000);
});

const lifecycleProject = `rehearsal-mysql-life-${randomBytes(4).toString("hex")}`;
const lifecycleNames = mysqlResourceNames(lifecycleProject);
const lifecycleDirectory = { path: "" };

afterAll(() => {
  spawnSync("docker", ["rm", "--force", "--volumes", lifecycleNames.container]);
  spawnSync("docker", ["volume", "rm", lifecycleNames.volume]);
  if (lifecycleDirectory.path)
    fs.rmSync(lifecycleDirectory.path, { recursive: true, force: true });
}, 60_000);

describe.skipIf(!enabled)("MySQL 8.4 sandbox lifecycle", () => {
  it("starts, survives stop and resume, refuses a second start and removes only its own resources", async () => {
    lifecycleDirectory.path = fs.mkdtempSync(
      join(tmpdir(), "rehearsal-mysql-life-"),
    );
    const runCommand = (command, args, options = {}) =>
      runMysqlCommand(command, args, { cwd: process.cwd(), ...options });
    const sandbox = createMysqlContainer({
      runCommand,
      projectId: lifecycleProject,
      runtimeWorkdir: lifecycleDirectory.path,
      port: await freePort(),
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
    await expect(sandbox.start(credentials)).rejects.toThrow("already exists");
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
});

const restoreProject = `rehearsal-mysql-restore-${randomBytes(4).toString("hex")}`;
const restoreNames = mysqlResourceNames(restoreProject);
const restoreDirectory = { path: "" };

afterAll(() => {
  spawnSync("docker", ["rm", "--force", "--volumes", restoreNames.container]);
  spawnSync("docker", ["volume", "rm", restoreNames.volume]);
  if (restoreDirectory.path)
    fs.rmSync(restoreDirectory.path, { recursive: true, force: true });
}, 60_000);

describe.skipIf(!enabled)("MySQL 8.4 baseline restore", () => {
  it("loads records with triggers off and foreign keys checked afterwards, restores counters and refuses collisions and broken keys", async () => {
    restoreDirectory.path = fs.mkdtempSync(
      join(tmpdir(), "rehearsal-mysql-restore-"),
    );
    const runCommand = (command, args, options = {}) =>
      runMysqlCommand(command, args, { cwd: process.cwd(), ...options });
    const sandbox = createMysqlContainer({
      runCommand,
      projectId: restoreProject,
      runtimeWorkdir: restoreDirectory.path,
      port: await freePort(),
    });
    await sandbox.start(
      generateMysqlCredentials({ database: "app", user: "rehearsal" }),
    );
    const client = (database) => {
      const args = mysqlClientArguments({
        container: restoreNames.container,
        database,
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
    const fresh = async (database) => {
      await root.query(`CREATE DATABASE ${database};`);
      const db = client(database);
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
    const beforeTriggers = await good.query(`${mysqlTriggersSql("restored")};`);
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
      }),
    ).resolves.toEqual({ tables: 3, rows: 3 });
    expect(await good.query("SELECT COUNT(*) FROM audit;")).toEqual(["0"]);
    expect(await good.query(`${mysqlTriggersSql("restored")};`)).toEqual(
      beforeTriggers,
    );
    expect(JSON.parse(beforeTriggers[0])[0].sqlMode).toBe("STRICT_ALL_TABLES");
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
      }),
    ).rejects.toThrow("break foreign key");

    await sandbox.remove();
    await expect(sandbox.inspectState()).resolves.toBe("absent");
  }, 300_000);
});
