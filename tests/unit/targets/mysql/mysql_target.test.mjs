import { describe, expect, it } from "vitest";
import {
  DEFAULT_MYSQL_SERVER_SETTINGS,
  MYSQL_IMAGE,
  mysqlClientArguments,
  mysqlEnvironmentFile,
  mysqlReadinessArguments,
  mysqlResourceNames,
  mysqlRunArguments,
  mysqlServerArguments,
} from "../../../../dist/src/targets/mysql/mysql_server.mjs";
import {
  MYSQL_HISTORY_TABLE_SQL,
  applyMysqlPlainSql,
  mysqlHistoryInsertSql,
  parseMysqlClientError,
} from "../../../../dist/src/targets/mysql/mysql_plain_sql.mjs";
import {
  MYSQL_COMMAND_BUDGETS,
  MysqlCommandBudgetError,
  MysqlTransportError,
} from "../../../../dist/src/targets/mysql/mysql_process.mjs";

const digest = "a".repeat(64);
const file = (filename, sql = "CREATE TABLE t (id INT);") => ({
  filename,
  // The inventory gives each file its version; plain SQL names start with it.
  version: /^([0-9]{14})_/u.exec(filename)?.[1] ?? "",
  sql,
  sha256: digest,
});
const receiptStore = (initial = null) => {
  const events = [];
  let current = initial;
  return {
    events,
    store: {
      read: async () => current,
      write: async (name) => {
        events.push(`write ${name}`);
        current = name;
      },
      clear: async (name) => {
        events.push(`clear ${name}`);
        if (current === name) current = null;
      },
    },
    current: () => current,
  };
};

describe("MySQL server settings", () => {
  it("pins MySQL 8.4 by digest and keeps the server inert", () => {
    expect(MYSQL_IMAGE).toMatch(/^mysql:8\.4@sha256:[a-f0-9]{64}$/u);
    const args = mysqlServerArguments();
    for (const flag of [
      "--event-scheduler=OFF",
      "--local-infile=0",
      "--secure-file-priv=NULL",
      "--disable-log-bin",
      "--performance-schema=OFF",
      "--skip-name-resolve",
      "--default-time-zone=+00:00",
      "--character-set-server=utf8mb4",
      "--collation-server=utf8mb4_0900_ai_ci",
      "--innodb-buffer-pool-size=128M",
    ])
      expect(args).toContain(flag);
    expect(args.at(-1)).toBe(
      `--sql-mode=${DEFAULT_MYSQL_SERVER_SETTINGS.sqlMode}`,
    );
  });

  it("accepts an empty sql_mode and refuses unknown or repeated modes", () => {
    const base = DEFAULT_MYSQL_SERVER_SETTINGS;
    expect(mysqlServerArguments({ ...base, sqlMode: "" }).at(-1)).toBe(
      "--sql-mode=",
    );
    expect(() =>
      mysqlServerArguments({ ...base, sqlMode: "STRICT_ALL_TABLES,NOPE" }),
    ).toThrow(/doesn't have/u);
    expect(() =>
      mysqlServerArguments({ ...base, sqlMode: "ANSI,ANSI" }),
    ).toThrow(/twice/u);
    expect(() =>
      mysqlServerArguments({ ...base, sqlMode: "ANSI --local-infile=1" }),
    ).toThrow();
  });

  it("refuses a non-utf8mb4 collation and an unbounded buffer pool", () => {
    const base = DEFAULT_MYSQL_SERVER_SETTINGS;
    expect(() =>
      mysqlServerArguments({ ...base, collation: "latin1_swedish_ci" }),
    ).toThrow(/utf8mb4/u);
    for (const bufferPoolMiB of [16, 4096, 128.5])
      expect(() => mysqlServerArguments({ ...base, bufferPoolMiB })).toThrow(
        /buffer pool/u,
      );
  });
});

describe("MySQL container", () => {
  it("names the project's container, volume and label", () => {
    expect(mysqlResourceNames("shop-1a2b")).toEqual({
      container: "shop-1a2b-mysql",
      volume: "shop-1a2b-mysql-data",
      label: "com.rehearsal-db.project=shop-1a2b",
    });
    for (const id of ["", "Shop", "-shop", "a/b", "a".repeat(53)])
      expect(() => mysqlResourceNames(id)).toThrow(/project id/u);
  });

  it("runs on loopback with an env file and never pulls", () => {
    const args = mysqlRunArguments({
      projectId: "shop",
      port: 54330,
      environmentFile: "/owned/mysql.env",
    });
    expect(args.slice(0, 3)).toEqual(["run", "--detach", "--pull=never"]);
    expect(args).toContain("127.0.0.1:54330:3306");
    expect(args[args.indexOf("--env-file") + 1]).toBe("/owned/mysql.env");
    expect(args[args.indexOf("--volume") + 1]).toBe(
      "shop-mysql-data:/var/lib/mysql",
    );
    expect(args).toContain(MYSQL_IMAGE);
    expect(args.join(" ")).not.toMatch(/PASSWORD/u);
  });

  it("refuses other images, unpinned tags and privileged ports", () => {
    const base = { projectId: "shop", port: 54330, environmentFile: "/e" };
    for (const image of [
      "mysql:8.4",
      "mysql:latest@sha256:" + digest,
      "mariadb:11.4@sha256:" + digest,
    ])
      expect(() => mysqlRunArguments({ ...base, image })).toThrow(/digest/u);
    expect(
      mysqlRunArguments({ ...base, image: `mysql:8.4.8@sha256:${digest}` }),
    ).toContain(`mysql:8.4.8@sha256:${digest}`);
    for (const port of [80, 70000, 5432.5])
      expect(() => mysqlRunArguments({ ...base, port })).toThrow(/port/u);
  });

  it("writes credentials only into the env file text", () => {
    const rootPassword = "R".repeat(32);
    const password = "p1".repeat(16);
    expect(
      mysqlEnvironmentFile({
        rootPassword,
        database: "app",
        user: "rehearsal",
        password,
      }),
    ).toBe(
      `MYSQL_ROOT_PASSWORD=${rootPassword}\nMYSQL_DATABASE=app\nMYSQL_USER=rehearsal\nMYSQL_PASSWORD=${password}\n`,
    );
    const good = { rootPassword, database: "app", user: "app", password };
    for (const bad of [
      { rootPassword: "short" },
      { password: `${password}\nMYSQL_ALLOW_EMPTY_PASSWORD=1` },
      { database: "app;drop" },
      { user: "root" },
    ])
      expect(() => mysqlEnvironmentFile({ ...good, ...bad })).toThrow();
  });

  it("runs the client and readiness check inside the container", () => {
    const client = mysqlClientArguments({
      container: "shop-mysql",
      database: "app",
    });
    expect(client.slice(0, 3)).toEqual(["exec", "--interactive", "shop-mysql"]);
    expect(client.at(-1)).toContain("--database=app");
    expect(client.at(-1)).toContain('MYSQL_PWD="$MYSQL_ROOT_PASSWORD"');
    expect(() =>
      mysqlClientArguments({ container: "shop", database: "app" }),
    ).toThrow(/container/u);
    expect(() =>
      mysqlClientArguments({ container: "shop-mysql", database: "a b" }),
    ).toThrow(/database/u);
    expect(mysqlReadinessArguments("shop-mysql").at(-1)).toContain(
      "mysqladmin --user=root --silent ping",
    );
  });
});

describe("MySQL plain SQL", () => {
  it("reads the client's error code, SQLSTATE and line", () => {
    expect(
      parseMysqlClientError(
        "mysql: [Warning] something\nERROR 1064 (42000) at line 3: You have an error in your SQL syntax near 'secret'",
      ),
    ).toEqual({ errorCode: 1064, sqlState: "42000", line: 3 });
    expect(parseMysqlClientError("ERROR 2002 (HY000): Can't connect")).toEqual({
      errorCode: 2002,
      sqlState: "HY000",
      line: null,
    });
    expect(parseMysqlClientError("Killed")).toEqual({
      errorCode: null,
      sqlState: null,
      line: null,
    });
  });

  it("records each file's version, name and digest", () => {
    expect(MYSQL_HISTORY_TABLE_SQL).toContain("`_rehearsal_mysql_history`");
    expect(mysqlHistoryInsertSql(file("20260101000000_create_users.sql"))).toBe(
      `INSERT INTO \`_rehearsal_mysql_history\` (\`version\`, \`filename\`, \`sha256\`) VALUES ('20260101000000', '20260101000000_create_users.sql', '${digest}');`,
    );
    expect(() => mysqlHistoryInsertSql(file("create.sql"))).toThrow();
    expect(() =>
      mysqlHistoryInsertSql({ ...file("20260101000000_a.sql"), sha256: "x" }),
    ).toThrow();
  });

  it("applies files in order, clearing each receipt after its history row", async () => {
    const receipts = receiptStore();
    const sent = [];
    const outcome = await applyMysqlPlainSql({
      files: [file("20260101000000_a.sql"), file("20260102000000_b.sql")],
      receipts: receipts.store,
      run: async (sql) => {
        sent.push(sql);
        return { status: 0, stderr: "" };
      },
    });
    expect(outcome).toEqual({
      status: "applied",
      applied: ["20260101000000_a.sql", "20260102000000_b.sql"],
    });
    expect(sent[0]).toBe(MYSQL_HISTORY_TABLE_SQL);
    expect(sent).toHaveLength(5);
    expect(receipts.events).toEqual([
      "write 20260101000000_a.sql",
      "clear 20260101000000_a.sql",
      "write 20260102000000_b.sql",
      "clear 20260102000000_b.sql",
    ]);
    expect(receipts.current()).toBeNull();
  });

  it("stops at a failed file and keeps its receipt", async () => {
    const receipts = receiptStore();
    const outcome = await applyMysqlPlainSql({
      files: [
        file("20260101000000_a.sql"),
        file("20260102000000_b.sql", "CREATE TABLE u (id INT); BROKEN;"),
        file("20260103000000_c.sql"),
      ],
      receipts: receipts.store,
      run: async (sql) =>
        sql.includes("BROKEN")
          ? { status: 1, stderr: "ERROR 1064 (42000) at line 1: near 'BROKEN'" }
          : { status: 0, stderr: "" },
    });
    expect(outcome).toEqual({
      status: "failed",
      applied: ["20260101000000_a.sql"],
      filename: "20260102000000_b.sql",
      error: { errorCode: 1064, sqlState: "42000", line: 1 },
      exit: 1,
      stderrBytes: Buffer.byteLength(
        "ERROR 1064 (42000) at line 1: near 'BROKEN'",
      ),
      providerError: {
        schemaVersion: 1,
        message: "ERROR 1064 (42000) at line 1: near 'BROKEN'",
        token: null,
      },
      partialStateRetained: true,
    });
    expect(receipts.current()).toBe("20260102000000_b.sql");
  });

  it("keeps the receipt when the history row can't be written", async () => {
    const receipts = receiptStore();
    const outcome = await applyMysqlPlainSql({
      files: [file("20260101000000_a.sql")],
      receipts: receipts.store,
      run: async (sql) =>
        sql.startsWith("INSERT INTO `_rehearsal_mysql_history`")
          ? { status: 1, stderr: "ERROR 1062 (23000) at line 1: Duplicate" }
          : { status: 0, stderr: "" },
    });
    expect(outcome.status).toBe("failed");
    expect(outcome.error.errorCode).toBe(1062);
    expect(receipts.current()).toBe("20260101000000_a.sql");
  });

  it("reports a file still running at its time budget as stopped and keeps its receipt", async () => {
    const receipts = receiptStore();
    const sent = [];
    const outcome = await applyMysqlPlainSql({
      files: [
        file("20260101000000_a.sql"),
        file("20260102000000_b.sql", "SELECT SLEEP(150);"),
        file("20260103000000_c.sql"),
      ],
      receipts: receipts.store,
      run: async (sql) => {
        sent.push(sql);
        if (sql.includes("SLEEP"))
          throw new MysqlCommandBudgetError(
            "migration",
            MYSQL_COMMAND_BUDGETS.migration,
          );
        return { status: 0, stderr: "" };
      },
    });
    expect(outcome).toEqual({
      status: "stopped",
      applied: ["20260101000000_a.sql"],
      filename: "20260102000000_b.sql",
      budgetMilliseconds: 120_000,
      partialStateRetained: true,
    });
    // Nothing after the stopped file is sent, and its receipt refuses the sandbox.
    expect(sent.at(-1)).toBe("SELECT SLEEP(150);");
    expect(receipts.current()).toBe("20260102000000_b.sql");
    await expect(
      applyMysqlPlainSql({
        files: [file("20260103000000_c.sql")],
        receipts: receipts.store,
        run: async () => ({ status: 0, stderr: "" }),
      }),
    ).rejects.toThrow(
      /partly applied migration, 20260102000000_b\.sql; reset/u,
    );
  });

  it("stops one Drizzle section at its budget and names the file", async () => {
    const receipts = receiptStore();
    const outcome = await applyMysqlPlainSql({
      files: [
        file(
          "20260101000000_a.sql",
          "CREATE TABLE t (id INT);\n--> statement-breakpoint\nSELECT SLEEP(150);",
        ),
      ],
      receipts: receipts.store,
      tool: "drizzle",
      run: async (sql) => {
        if (sql.includes("SLEEP"))
          throw new MysqlCommandBudgetError("migration", 120_000);
        return { status: 0, stderr: "" };
      },
    });
    expect(outcome).toMatchObject({
      status: "stopped",
      filename: "20260101000000_a.sql",
    });
    expect(receipts.current()).toBe("20260101000000_a.sql");
  });

  it("leaves a lost transport, and a history statement that ran out of time, as transport failures", async () => {
    const lost = new MysqlTransportError();
    const receipts = receiptStore();
    await expect(
      applyMysqlPlainSql({
        files: [file("20260101000000_a.sql")],
        receipts: receipts.store,
        run: async (sql) => {
          if (sql.startsWith("CREATE TABLE t")) throw lost;
          return { status: 0, stderr: "" };
        },
      }),
    ).rejects.toBe(lost);
    // The receipt still refuses the sandbox: nothing confirmed what the file did.
    expect(receipts.current()).toBe("20260101000000_a.sql");

    // The file's own SQL finished; only the engine can make these this slow.
    for (const slow of [
      "CREATE TABLE IF NOT EXISTS `_rehearsal_mysql_history`",
      "INSERT INTO `_rehearsal_mysql_history`",
    ]) {
      const budget = new MysqlCommandBudgetError("migration", 120_000);
      await expect(
        applyMysqlPlainSql({
          files: [file("20260101000000_a.sql")],
          receipts: receiptStore().store,
          run: async (sql) => {
            if (sql.startsWith(slow)) throw budget;
            return { status: 0, stderr: "" };
          },
        }),
      ).rejects.toBe(budget);
    }
  });

  it("refuses a dirty sandbox and badly ordered files before any SQL", async () => {
    const sent = [];
    const run = async (sql) => {
      sent.push(sql);
      return { status: 0, stderr: "" };
    };
    await expect(
      applyMysqlPlainSql({
        files: [file("20260102000000_b.sql")],
        receipts: receiptStore("20260101000000_a.sql").store,
        run,
      }),
    ).rejects.toThrow(
      /partly applied migration, 20260101000000_a\.sql; reset/u,
    );
    for (const files of [
      [file("20260102000000_b.sql"), file("20260101000000_a.sql")],
      [file("20260101000000_a.sql"), file("20260101000000_b.sql")],
      [file("create.sql")],
    ])
      await expect(
        applyMysqlPlainSql({ files, receipts: receiptStore().store, run }),
      ).rejects.toThrow(/named and ordered/u);
    expect(sent).toEqual([]);
  });
});
