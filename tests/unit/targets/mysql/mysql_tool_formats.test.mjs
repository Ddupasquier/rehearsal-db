import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { normalizeRehearsalConfig } from "../../../../dist/src/project/configuration/configuration_normalization.mjs";
import { mysqlBaselineShapeIsConsistent } from "../../../../dist/src/baseline/mysql_baseline_contract.mjs";
import { readMysqlMigrationInventory } from "../../../../dist/src/targets/mysql/mysql_migration_inventory.mjs";
import { readConfiguredMigrationSource } from "../../../../dist/src/runtime/migrations/native/native_migration_source.mjs";
import {
  MYSQL_HISTORY_TABLE_SQL,
  applyMysqlPlainSql,
} from "../../../../dist/src/targets/mysql/mysql_plain_sql.mjs";
import {
  mysqlBaselineHistoryFiles,
  mysqlRestorePlanFromPolicy,
  readMysqlBaselineMigrations,
} from "../../../../dist/src/targets/mysql/mysql_runtime.mjs";
import {
  MARIADB_ENGINE,
  MYSQL_ENGINE,
} from "../../../../dist/src/targets/mysql/mysql_server.mjs";
import {
  DRIZZLE_MYSQL_HISTORY_TABLE_SQL,
  PRISMA_MYSQL_HISTORY_TABLE_SQL,
  checkMysqlToolHistory,
  expectedMysqlToolHistory,
  mysqlToolHistoryInsertSql,
} from "../../../../dist/src/targets/mysql/mysql_tool_history.mjs";

const sha = (text) => createHash("sha256").update(text).digest("hex");
const directories = [];
const temporary = async () => {
  const path = await mkdtemp(join(tmpdir(), "rehearsal-mysql-formats-"));
  directories.push(path);
  return path;
};
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});
const url = (path) => pathToFileURL(`${path}/`);

const configFixture = (target, block) => ({
  schemaVersion: 1,
  project: { name: "mysql-formats" },
  runtime: { target, projectId: "mysql-formats", databasePort: 59436 },
  [target]: { migrationDirectory: "database/migrations", ...block },
  baseline: { sanitizationPolicy: "policy.json" },
  application: { startCommand: "node app.mjs", proofCommand: "node proof.mjs" },
});

describe("migrationFormat in the mysql and mariadb blocks", () => {
  it.each([
    ["mysql", "prisma"],
    ["mysql", "drizzle"],
    ["mariadb", "prisma"],
    ["mariadb", "drizzle"],
  ])("keeps %s %s", (target, kind) => {
    expect(
      normalizeRehearsalConfig(
        configFixture(target, { migrationFormat: { kind } }),
      ).mysql.migrationFormat,
    ).toEqual({ kind });
  });

  it("leaves plain SQL without a migrationFormat", () => {
    expect(
      normalizeRehearsalConfig(configFixture("mysql", {})).mysql,
    ).not.toHaveProperty("migrationFormat");
  });

  it.each([
    [{ kind: "dbmate" }, 'must be "prisma" or "drizzle"'],
    [{ kind: "flyway" }, "the formats Rehearsal reads for MySQL"],
    [{ kind: "d1" }, "SQLite only"],
    [{ kind: "prisma", recordHistory: true }, "Unknown"],
    ["prisma", "config.mysql.migrationFormat"],
  ])("refuses %o", (migrationFormat, message) => {
    expect(() =>
      normalizeRehearsalConfig(configFixture("mysql", { migrationFormat })),
    ).toThrow(message);
  });

  it("names MariaDB in its own refusal", () => {
    expect(() =>
      normalizeRehearsalConfig(
        configFixture("mariadb", { migrationFormat: { kind: "dbmate" } }),
      ),
    ).toThrow(/config\.mariadb\.migrationFormat\.kind .*for MariaDB/u);
  });
});

const prismaFolder = async (lock = 'provider = "mysql"\n') => {
  const directory = await temporary();
  if (lock !== null)
    await writeFile(join(directory, "migration_lock.toml"), lock);
  for (const [name, sql] of [
    ["20260101000000_init", "CREATE TABLE a (id INT);\n"],
    ["20260102000000_add_b", "CREATE TABLE b (id INT);\n"],
  ]) {
    await mkdir(join(directory, name));
    await writeFile(join(directory, name, "migration.sql"), sql);
  }
  return directory;
};

const drizzleFolder = async ({
  dialect = "mysql",
  entries = [
    { idx: 0, when: 1767225600000, tag: "0000_init", breakpoints: true },
    { idx: 1, when: 1767312000000, tag: "0001_add_b", breakpoints: true },
  ],
  files = {
    "0000_init.sql": "CREATE TABLE a (id INT);\n",
    "0001_add_b.sql":
      "CREATE TABLE b (id INT);\n--> statement-breakpoint\nCREATE INDEX b_id ON b (id);\n",
  },
} = {}) => {
  const directory = await temporary();
  await mkdir(join(directory, "meta"));
  await writeFile(
    join(directory, "meta", "_journal.json"),
    JSON.stringify({ version: "7", dialect, entries }),
  );
  for (const [name, text] of Object.entries(files))
    await writeFile(join(directory, name), text);
  return directory;
};

describe("MySQL migration inventory", () => {
  it("names Prisma folders after the folder and reads their migration.sql", async () => {
    const directory = await prismaFolder();
    expect(
      await readMysqlMigrationInventory(
        url(directory),
        { kind: "prisma" },
        MYSQL_ENGINE,
      ),
    ).toEqual([
      {
        version: "20260101000000",
        name: "init",
        filename: "20260101000000_init.sql",
        source: "20260101000000_init/migration.sql",
        fileSha256: sha("CREATE TABLE a (id INT);\n"),
      },
      {
        version: "20260102000000",
        name: "add_b",
        filename: "20260102000000_add_b.sql",
        source: "20260102000000_add_b/migration.sql",
        fileSha256: sha("CREATE TABLE b (id INT);\n"),
      },
    ]);
  });

  it("refuses a Prisma lock for another provider, naming the database", async () => {
    await expect(
      readMysqlMigrationInventory(
        url(await prismaFolder('provider = "postgresql"\n')),
        { kind: "prisma" },
        MARIADB_ENGINE,
      ),
    ).rejects.toThrow(
      /"postgresql" provider, so Prisma would refuse to apply it to MariaDB/u,
    );
  });

  it("refuses a Prisma folder without migration.sql", async () => {
    const directory = await prismaFolder();
    await mkdir(join(directory, "20260103000000_empty"));
    await expect(
      readMysqlMigrationInventory(
        url(directory),
        { kind: "prisma" },
        MYSQL_ENGINE,
      ),
    ).rejects.toThrow(/20260103000000_empty.* without migration\.sql/u);
  });

  it("refuses Prisma folders whose numbers don't sort as Prisma applies them", async () => {
    const directory = await prismaFolder(null);
    await mkdir(join(directory, "3_late"));
    await writeFile(join(directory, "3_late", "migration.sql"), "SELECT 1;\n");
    await expect(
      readMysqlMigrationInventory(
        url(directory),
        { kind: "prisma" },
        MYSQL_ENGINE,
      ),
    ).rejects.toThrow(/doesn't follow the folder before it/u);
  });

  it("lists Drizzle files in journal order with the journal's when as the version", async () => {
    const directory = await drizzleFolder();
    const entries = await readMysqlMigrationInventory(
      url(directory),
      { kind: "drizzle" },
      MYSQL_ENGINE,
    );
    expect(
      entries.map(({ version, name, filename }) => [version, name, filename]),
    ).toEqual([
      ["01767225600000", "0000_init", "0000_init.sql"],
      ["01767312000000", "0001_add_b", "0001_add_b.sql"],
    ]);
    expect(entries[0]).not.toHaveProperty("source");
  });

  it.each([
    [{ dialect: "postgresql" }, /needs the mysql dialect/u],
    [{ dialect: "singlestore" }, /needs the mysql dialect/u],
    [
      {
        entries: [
          { idx: 0, when: 1767225600000, tag: "zeta", breakpoints: true },
          { idx: 1, when: 1767312000000, tag: "alpha", breakpoints: true },
        ],
        files: { "zeta.sql": "SELECT 1;\n", "alpha.sql": "SELECT 2;\n" },
      },
      /don't sort by name in the order Drizzle applies them, from "zeta\.sql" on/u,
    ],
  ])("refuses a Drizzle folder %#", async (options, message) => {
    await expect(
      readMysqlMigrationInventory(
        url(await drizzleFolder(options)),
        { kind: "drizzle" },
        MYSQL_ENGINE,
      ),
    ).rejects.toThrow(message);
  });

  it("refuses a Drizzle file that isn't valid UTF-8", async () => {
    const directory = await drizzleFolder();
    await writeFile(
      join(directory, "0000_init.sql"),
      Buffer.from([0xc3, 0x28]),
    );
    await expect(
      readMysqlMigrationInventory(
        url(directory),
        { kind: "drizzle" },
        MYSQL_ENGINE,
      ),
    ).rejects.toThrow(/isn't valid UTF-8/u);
  });
});

describe("the configured migration source on MySQL and MariaDB", () => {
  const loadedFor = (target, kind, directory) => ({
    config: normalizeRehearsalConfig(
      configFixture(target, { migrationFormat: { kind } }),
    ),
    projectRoot: directory,
    paths: { migrationDirectory: directory },
  });

  it.each([
    ["mysql", "prisma"],
    ["mysql", "drizzle"],
    ["mariadb", "prisma"],
    ["mariadb", "drizzle"],
  ])(
    "reads %s %s files by their layout, as candidates and the plan do",
    async (target, kind) => {
      const directory =
        kind === "prisma" ? await prismaFolder() : await drizzleFolder();
      const source = await readConfiguredMigrationSource(
        loadedFor(target, kind, directory),
      );
      expect(source.binding).toBeNull();
      expect(source.entries).toEqual(
        await readMysqlMigrationInventory(
          url(directory),
          { kind },
          target === "mariadb" ? MARIADB_ENGINE : MYSQL_ENGINE,
        ),
      );
    },
  );

  it("refuses an optional SQL review instead of reading the files by name", async () => {
    const directory = await drizzleFolder();
    await expect(
      readConfiguredMigrationSource(
        loadedFor("mariadb", "drizzle", directory),
        async () => [],
      ),
    ).rejects.toThrow(/doesn't read Drizzle migrations on MariaDB/u);
  });
});

const receiptStore = () => {
  let current = null;
  return {
    current: () => current,
    store: {
      read: async () => current,
      write: async (name) => {
        current = name;
      },
      clear: async (name) => {
        if (current === name) current = null;
      },
    },
  };
};
const fixedClock = () => {
  let tick = Date.parse("2026-12-28T01:00:00.000Z");
  return () => new Date((tick += 5));
};

describe("applying tool-format files", () => {
  it("creates Prisma's table and writes its row with Rehearsal's in one transaction", async () => {
    const sent = [];
    const outcome = await applyMysqlPlainSql({
      files: [
        {
          filename: "20260101000000_init.sql",
          version: "20260101000000",
          sql: "CREATE TABLE a (id INT);\n",
          sha256: sha("CREATE TABLE a (id INT);\n"),
        },
      ],
      receipts: receiptStore().store,
      tool: "prisma",
      now: fixedClock(),
      run: async (sql) => {
        sent.push(sql);
        return { status: 0, stderr: "" };
      },
    });
    expect(outcome).toEqual({
      status: "applied",
      applied: ["20260101000000_init.sql"],
    });
    expect(sent.slice(0, 3)).toEqual([
      MYSQL_HISTORY_TABLE_SQL,
      PRISMA_MYSQL_HISTORY_TABLE_SQL,
      "CREATE TABLE a (id INT);\n",
    ]);
    expect(sent[3]).toMatch(
      new RegExp(
        `^START TRANSACTION;\\nINSERT INTO \`_rehearsal_mysql_history\` .*'20260101000000', '20260101000000_init\\.sql', '${sha("CREATE TABLE a (id INT);\n")}'\\);\\nINSERT INTO \`_prisma_migrations\` .* VALUES \\('[0-9a-f-]{36}', '${sha("CREATE TABLE a (id INT);\n")}', '2026-12-28 01:00:00\\.010', '20260101000000_init', NULL, NULL, '2026-12-28 01:00:00\\.005', 1\\);\\nCOMMIT;$`,
        "u",
      ),
    );
  });

  it("sends each Drizzle section on its own and records the journal's when", async () => {
    const text =
      "CREATE TABLE b (id INT);\n--> statement-breakpoint\nCREATE INDEX b_id ON b (id);\n";
    const sent = [];
    await applyMysqlPlainSql({
      files: [
        {
          filename: "0001_add_b.sql",
          version: "01767312000000",
          sql: text,
          sha256: sha(text),
        },
      ],
      receipts: receiptStore().store,
      tool: "drizzle",
      engine: MARIADB_ENGINE,
      run: async (sql) => {
        sent.push(sql);
        return { status: 0, stderr: "" };
      },
    });
    expect(sent[1]).toBe(DRIZZLE_MYSQL_HISTORY_TABLE_SQL);
    expect(sent.slice(2, 4)).toEqual([
      "CREATE TABLE b (id INT);\n",
      "\nCREATE INDEX b_id ON b (id);\n",
    ]);
    expect(sent[4]).toContain("INSERT INTO `_rehearsal_mariadb_history`");
    expect(sent[4]).toContain(
      `INSERT INTO \`__drizzle_migrations\` (\`hash\`, \`created_at\`) VALUES ('${sha(text)}', 1767312000000);`,
    );
  });

  it("reports a failed Drizzle section at its line in the file", async () => {
    const text =
      "CREATE TABLE b (id INT);\n--> statement-breakpoint\nCREATE INDEX b_id\n  ON missing (id);\n";
    const receipts = receiptStore();
    const outcome = await applyMysqlPlainSql({
      files: [
        {
          filename: "0001_add_b.sql",
          version: "01767312000000",
          sql: text,
          sha256: sha(text),
        },
      ],
      receipts: receipts.store,
      tool: "drizzle",
      run: async (sql) =>
        sql.includes("missing")
          ? {
              status: 1,
              stderr: "ERROR 1146 (42S02) at line 2: Table doesn't exist",
            }
          : { status: 0, stderr: "" },
    });
    // Line 2 of the section that starts on file line 2 is file line 3.
    expect(outcome).toMatchObject({
      status: "failed",
      filename: "0001_add_b.sql",
      error: { errorCode: 1146, sqlState: "42S02", line: 3 },
    });
    expect(receipts.current()).toBe("0001_add_b.sql");
  });

  it("refuses an empty Drizzle section before any SQL", async () => {
    const sent = [];
    const text = "CREATE TABLE b (id INT);\n--> statement-breakpoint\n\n";
    await expect(
      applyMysqlPlainSql({
        files: [
          {
            filename: "0001_add_b.sql",
            version: "01767312000000",
            sql: text,
            sha256: sha(text),
          },
        ],
        receipts: receiptStore().store,
        tool: "drizzle",
        run: async (sql) => {
          sent.push(sql);
          return { status: 0, stderr: "" };
        },
      }),
    ).rejects.toThrow(/empty section/u);
    expect(sent).toEqual([]);
  });
});

describe("migration names", () => {
  it("keeps the longest plain SQL name a MySQL folder allows", async () => {
    const filename = `20260101000000_${"a".repeat(200)}.sql`;
    const sent = [];
    expect(
      await applyMysqlPlainSql({
        files: [
          {
            filename,
            version: "20260101000000",
            sql: "SELECT 1;",
            sha256: "a".repeat(64),
          },
        ],
        receipts: receiptStore().store,
        run: async (sql) => {
          sent.push(sql);
          return { status: 0, stderr: "" };
        },
      }),
    ).toEqual({ status: "applied", applied: [filename] });
    expect(sent.at(-1)).toContain(`'${filename}'`);
  });
});

describe("tool history rows", () => {
  const files = [
    {
      filename: "20260101000000_init.sql",
      version: "20260101000000",
      sha256: "a".repeat(64),
    },
    {
      filename: "20260102000000_add_b.sql",
      version: "20260102000000",
      sha256: "b".repeat(64),
    },
  ];

  it("expects one finished, not rolled back row per applied Prisma folder", () => {
    expect(expectedMysqlToolHistory("prisma", files)).toEqual([
      `20260101000000_init\t${"a".repeat(64)}\t1\t1\t1`,
      `20260102000000_add_b\t${"b".repeat(64)}\t1\t1\t1`,
    ]);
    expect(() =>
      checkMysqlToolHistory({
        kind: "prisma",
        lines: expectedMysqlToolHistory("prisma", files),
        applied: files,
        engine: MYSQL_ENGINE,
      }),
    ).not.toThrow();
    expect(() =>
      checkMysqlToolHistory({
        kind: "prisma",
        lines: expectedMysqlToolHistory("prisma", files.slice(0, 1)),
        applied: files,
        engine: MYSQL_ENGINE,
      }),
    ).toThrow(
      /_prisma_migrations table doesn't list exactly the applied migrations/u,
    );
  });

  it("refuses a Drizzle history with another when", () => {
    const drizzle = [
      {
        filename: "0000_init.sql",
        version: "01767225600000",
        sha256: "c".repeat(64),
      },
    ];
    expect(() =>
      checkMysqlToolHistory({
        kind: "drizzle",
        lines: [`${"c".repeat(64)}\t1767225600001`],
        applied: drizzle,
        engine: MARIADB_ENGINE,
      }),
    ).toThrow(/MariaDB sandbox's __drizzle_migrations table/u);
  });

  it("refuses an invalid version or digest", () => {
    expect(() =>
      mysqlToolHistoryInsertSql({
        kind: "drizzle",
        file: { ...files[0], version: "1" },
        startedAt: new Date(),
        finishedAt: new Date(),
        engine: MYSQL_ENGINE,
      }),
    ).toThrow(/version or digest/u);
  });
});

describe("format 9 baselines with tool files", () => {
  const base = {
    formatVersion: 9,
    mysql: {
      engine: "mysql",
      version: "8.4",
      sqlMode: "",
      collation: "utf8mb4_0900_ai_ci",
    },
    storageAssets: {},
    files: {},
  };

  it.each([undefined, { kind: "prisma" }, { kind: "drizzle" }])(
    "accepts %o on a MySQL baseline",
    (migrationFormat) => {
      expect(mysqlBaselineShapeIsConsistent({ ...base, migrationFormat })).toBe(
        true,
      );
    },
  );

  it("refuses other formats on a MySQL baseline, and Prisma or Drizzle files elsewhere", () => {
    expect(
      mysqlBaselineShapeIsConsistent({
        ...base,
        migrationFormat: { kind: "dbmate" },
      }),
    ).toBe(false);
    expect(
      mysqlBaselineShapeIsConsistent({
        formatVersion: 1,
        migrationFormat: { kind: "prisma" },
      }),
    ).toBe(false);
    expect(
      mysqlBaselineShapeIsConsistent({
        formatVersion: 1,
        migrationFormat: { kind: "flyway" },
      }),
    ).toBe(true);
  });

  it("replays baseline files with the versions their history recorded", async () => {
    const directory = await temporary();
    await writeFile(join(directory, "0000_init.sql"), "SELECT 1;\n");
    await writeFile(join(directory, "0001_add_b.sql"), "SELECT 2;\n");
    const baseline = {
      migrations: {
        "0000_init.sql": { sha256: sha("SELECT 1;\n") },
        "0001_add_b.sql": { sha256: sha("SELECT 2;\n") },
      },
      sourceMigrationHistory: [
        { version: "01767225600000", name: "0000_init" },
        { version: "01767312000000", name: "0001_add_b" },
      ],
    };
    expect(
      (
        await readMysqlBaselineMigrations({
          migrationsDirectory: directory,
          baseline,
        })
      ).map(({ filename, version }) => [filename, version]),
    ).toEqual([
      ["0000_init.sql", "01767225600000"],
      ["0001_add_b.sql", "01767312000000"],
    ]);
    expect(
      mysqlBaselineHistoryFiles(baseline).map(({ version }) => version),
    ).toEqual(["01767225600000", "01767312000000"]);
    await expect(
      readMysqlBaselineMigrations({
        migrationsDirectory: directory,
        baseline: {
          ...baseline,
          sourceMigrationHistory: [
            { version: "01767225600000", name: "0000_init" },
            { version: "01767312000000", name: "0001_other" },
          ],
        },
      }),
    ).rejects.toThrow(/doesn't match its history entry/u);
  });

  it("never restores rows into the tool's history table", () => {
    expect(
      mysqlRestorePlanFromPolicy({
        policy: { tables: [] },
        baseline: { tableCounts: {} },
        engine: MYSQL_ENGINE,
        tool: "drizzle",
      }).ownTables,
    ).toEqual(["_rehearsal_mysql_history", "__drizzle_migrations"]);
  });
});
