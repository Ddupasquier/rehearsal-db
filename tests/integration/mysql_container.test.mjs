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
import { applyMysqlPlainSql } from "../../dist/src/targets/mysql/mysql_plain_sql.mjs";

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
});
