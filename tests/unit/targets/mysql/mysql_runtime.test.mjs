import { createHash } from "node:crypto";
import { mkdtemp, rm, stat, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkMysqlHistory,
  createMysqlDirtyReceipts,
  mysqlApplicationEnvironment,
  mysqlMigrationFailureMessage,
  mysqlRestorePlanFromPolicy,
  readMysqlBaselineMigrations,
  readMysqlBaselineRecords,
  readMysqlCandidate,
} from "../../../../dist/src/targets/mysql/mysql_runtime.mjs";
import {
  classifyManagerFailure,
  managerMigrationFailure,
} from "../../../../dist/src/cli/runtime/manager_failure.mjs";
import { readManagerMigrationFailure } from "../../../../dist/src/runtime/migrations/migration_failure.mjs";
import { MARIADB_ENGINE } from "../../../../dist/src/targets/mysql/mysql_server.mjs";

const sha = (text) => createHash("sha256").update(text).digest("hex");
const directories = [];
const temporary = async () => {
  const path = await mkdtemp(join(tmpdir(), "rehearsal-mysql-runtime-"));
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

const column = (name, action = "KEEP", generated = "NEVER") => ({
  name,
  action,
  generated,
  identity: "NO",
  foreignKey: null,
});

describe("MySQL restore plan from a privacy policy", () => {
  const policy = {
    policyVersion: 1,
    migrationCutoff: "20260101000000",
    tables: [
      {
        name: "accounts",
        sourceRows: "STREAM AND SANITIZE",
        columns: [
          column("id"),
          column("email", "REPLACE"),
          column("secret", "EXCLUDE"),
          column("total", "KEEP", "ALWAYS"),
        ],
      },
      { name: "sessions", sourceRows: "EXCLUDE", columns: [column("id")] },
    ],
  };

  it("carries kept and replaced columns, the baseline's counts and excluded tables empty", () => {
    expect(
      mysqlRestorePlanFromPolicy({
        policy,
        baseline: { tableCounts: { accounts: 3 } },
      }),
    ).toEqual({
      ownTables: ["_rehearsal_mysql_history"],
      tables: [
        { name: "accounts", columns: ["id", "email"], rows: 3 },
        { name: "sessions", columns: [], rows: 0 },
      ],
    });
  });

  it("takes a tool's own ledger tables in place of Rehearsal's history table", () => {
    const ledgerTables = ["knex_migrations", "knex_migrations_lock"];
    const plan = mysqlRestorePlanFromPolicy({
      policy,
      baseline: { tableCounts: { accounts: 3 } },
      ledgerTables,
    });
    expect(plan.ownTables).toEqual(ledgerTables);
    expect(plan.tables.map(({ name }) => name)).toEqual([
      "accounts",
      "sessions",
    ]);
    // Rehearsal's own history table is not expected beside them on either engine.
    expect(
      mysqlRestorePlanFromPolicy({
        policy,
        baseline: { tableCounts: { accounts: 3 } },
        engine: MARIADB_ENGINE,
        ledgerTables,
      }).ownTables,
    ).toEqual(ledgerTables);
  });

  it("refuses a schema-qualified table and a table the baseline doesn't count", () => {
    expect(() =>
      mysqlRestorePlanFromPolicy({
        policy: {
          ...policy,
          tables: [{ ...policy.tables[0], schema: "billing" }],
        },
        baseline: { tableCounts: { accounts: 3 } },
      }),
    ).toThrow("names schema billing");
    expect(() =>
      mysqlRestorePlanFromPolicy({ policy, baseline: { tableCounts: {} } }),
    ).toThrow("doesn't count rows for accounts");
  });
});

describe("MySQL migration history", () => {
  const baselineFiles = [
    { filename: "20260101000000_a.sql", sha256: "1".repeat(64) },
  ];
  const candidates = [
    { filename: "20260102000000_b.sql", fileSha256: "2".repeat(64) },
    { filename: "20260103000000_c.sql", fileSha256: "3".repeat(64) },
  ];
  const line = (filename, digest) => `${filename}\t${digest}`;

  it("counts the applied prefix of the candidates", () => {
    const base = line("20260101000000_a.sql", "1".repeat(64));
    expect(
      checkMysqlHistory({ lines: [base], baselineFiles, candidates }),
    ).toBe(0);
    expect(
      checkMysqlHistory({
        lines: [base, line("20260102000000_b.sql", "2".repeat(64))],
        baselineFiles,
        candidates,
      }),
    ).toBe(1);
  });

  it.each([
    ["no baseline row", []],
    ["a changed digest", [line("20260101000000_a.sql", "9".repeat(64))]],
    [
      "a skipped candidate",
      [
        line("20260101000000_a.sql", "1".repeat(64)),
        line("20260103000000_c.sql", "3".repeat(64)),
      ],
    ],
    [
      "an unknown file",
      [
        line("20260101000000_a.sql", "1".repeat(64)),
        line("20260102000000_b.sql", "2".repeat(64)),
        line("20260103000000_c.sql", "3".repeat(64)),
        line("20260104000000_d.sql", "4".repeat(64)),
      ],
    ],
  ])("refuses %s", (_name, lines) => {
    expect(() =>
      checkMysqlHistory({ lines, baselineFiles, candidates }),
    ).toThrow("migration history differs");
  });
});

describe("MySQL dirty migration receipt", () => {
  it("writes an owner-only receipt, reads it back and clears it", async () => {
    const path = join(await temporary(), "dirty.json");
    const receipts = createMysqlDirtyReceipts(path);
    expect(await receipts.read()).toBeNull();
    await receipts.write("20260102000000_b.sql");
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await receipts.read()).toBe("20260102000000_b.sql");
    await receipts.clear("20260102000000_b.sql");
    expect(await receipts.read()).toBeNull();
  });

  it("treats an unreadable receipt as dirty, never as clean", async () => {
    const path = join(await temporary(), "dirty.json");
    await writeFile(path, "{not json");
    expect(await createMysqlDirtyReceipts(path).read()).toBe(
      "an unreadable receipt",
    );
  });
});

describe("MySQL baseline files", () => {
  it("reads migrations only when they match the manifest", async () => {
    const directory = await temporary();
    const migrations = join(directory, "migrations");
    await mkdir(migrations);
    await writeFile(join(migrations, "20260101000000_a.sql"), "SELECT 1;\n");
    const baseline = {
      migrations: { "20260101000000_a.sql": { sha256: sha("SELECT 1;\n") } },
    };
    expect(
      await readMysqlBaselineMigrations({
        migrationsDirectory: migrations,
        baseline,
      }),
    ).toEqual([
      {
        filename: "20260101000000_a.sql",
        version: "20260101000000",
        sql: "SELECT 1;\n",
        sha256: sha("SELECT 1;\n"),
      },
    ]);
    await writeFile(join(migrations, "20260101000000_a.sql"), "SELECT 2;\n");
    await expect(
      readMysqlBaselineMigrations({
        migrationsDirectory: migrations,
        baseline,
      }),
    ).rejects.toThrow("changed after the baseline was made");
    await writeFile(
      join(migrations, "20260102000000_extra.sql"),
      "SELECT 3;\n",
    );
    await expect(
      readMysqlBaselineMigrations({
        migrationsDirectory: migrations,
        baseline,
      }),
    ).rejects.toThrow("differ from its manifest");
  });

  it("refuses a candidate that changed after review", async () => {
    const directory = await temporary();
    await writeFile(join(directory, "20260102000000_b.sql"), "SELECT 2;\n");
    const entry = {
      version: "20260102000000",
      name: "b",
      filename: "20260102000000_b.sql",
      fileSha256: sha("SELECT 1;\n"),
    };
    await expect(readMysqlCandidate(directory, entry)).rejects.toThrow(
      "changed after it was reviewed",
    );
  });

  it("opens the records file only when iteration starts", async () => {
    const path = join(await temporary(), "records.ndjson");
    await writeFile(path, '{"table":"a","row":{}}\n{"table":"b","row":{}}\n');
    const records = readMysqlBaselineRecords(path);
    // A delay before the first read must not lose lines.
    await new Promise((done) => setTimeout(done, 50));
    const lines = [];
    for await (const line of records) lines.push(line);
    expect(lines).toEqual(['{"table":"a","row":{}}', '{"table":"b","row":{}}']);
  });
});

describe("MySQL application environment", () => {
  it("publishes a loopback mysql:// URL and the separate variables", () => {
    const password = "a1".repeat(24);
    expect(
      mysqlApplicationEnvironment({
        baselineGenerationId: "20260101T000000Z-aaaaaaaaaaaa",
        port: 59436,
        database: "app",
        user: "rehearsal",
        password,
      }),
    ).toEqual({
      REHEARSAL_RUNTIME_ENVIRONMENT: "rehearsal",
      REHEARSAL_BASELINE_ID: "20260101T000000Z-aaaaaaaaaaaa",
      DATABASE_URL: `mysql://rehearsal:${password}@127.0.0.1:59436/app`,
      MYSQL_HOST: "127.0.0.1",
      MYSQL_PORT: "59436",
      MYSQL_DATABASE: "app",
      MYSQL_USER: "rehearsal",
      MYSQL_PASSWORD: password,
    });
    expect(() =>
      mysqlApplicationEnvironment({
        baselineGenerationId: "x",
        port: 1,
        database: "app",
        user: "rehearsal",
        password: "p@ss",
      }),
    ).toThrow("password is invalid");
  });
});

describe("MySQL migration failures", () => {
  const failed = (sqlState, errorCode, line) => ({
    status: "failed",
    applied: [],
    filename: "20260101000200_partial_candidate.sql",
    error: { errorCode, sqlState, line },
    exit: 1,
    stderrBytes: 95,
    providerError: {
      schemaVersion: 1,
      message: `ERROR ${errorCode} (${sqlState}) at line ${line}: Table 'app.missing_table' doesn't exist`,
      token: null,
    },
    partialStateRetained: true,
  });

  it("reports a candidate in the form the CLI reads, naming the file and the partial state", () => {
    const output = `Error: ${mysqlMigrationFailureMessage(failed("42S02", 1146, 2), "candidate")}`;
    expect(
      classifyManagerFailure({
        action: "run",
        output,
        inferredCategory: "internal_failure",
      }),
    ).toBe("migration_candidate_failure");
    expect(readManagerMigrationFailure(output)).toMatchObject({
      provider: "mysql",
      classification: "schema",
      sqlState: "42S02",
      summary:
        "The migration references a table that is unavailable in this schema.",
    });
    const failure = managerMigrationFailure({
      output,
      action: "run",
      category: "migration_candidate_failure",
      target: "primary",
      candidates: [
        {
          filename: "20260101000200_partial_candidate.sql",
          sha256: "a".repeat(64),
        },
      ],
      debug: false,
    });
    expect(failure.message).toBe(
      "20260101000200_partial_candidate.sql failed at line 2 (migration 1 of 1 for primary). The migration references a table that is unavailable in this schema.",
    );
    expect(failure.context.failedMigration).toMatchObject({
      filename: "20260101000200_partial_candidate.sql",
      position: 1,
      count: 1,
      line: 2,
    });
    expect(output).toContain(
      "MySQL error 1146: MySQL keeps each statement that ran before the error, so the sandbox now holds part of 20260101000200_partial_candidate.sql.",
    );
    // Without the CLI's request the database's own line stays out of the output.
    expect(output).not.toContain("missing_table");
    expect(failure.suggestions[0]).toBe(
      "Fix 20260101000200_partial_candidate.sql at line 2, review the new candidate set with rehearsal candidates, then run rehearsal run again. MySQL kept the statements that ran before the error; the next run recreates the sandbox from the baseline.",
    );
  });

  it("tells migrate to reset first and keeps the database's line in the private frame", () => {
    vi.stubEnv("REHEARSAL_DEBUG_PROVIDER_ERRORS", "1");
    try {
      const output = mysqlMigrationFailureMessage(
        failed("42S02", 1146, 2),
        "candidate",
      );
      const failure = managerMigrationFailure({
        output,
        action: "migrate",
        category: "migration_candidate_failure",
        target: "primary",
        candidates: [],
        debug: true,
      });
      expect(failure.suggestions[0]).toBe(
        "Fix 20260101000200_partial_candidate.sql at line 2, then run rehearsal reset: MySQL kept the statements that ran before the error, and the sandbox refuses further migrations until it is recreated. Review the new candidate set with rehearsal candidates, then run rehearsal migrate again.",
      );
      expect(failure.debugLines).toEqual([
        "Provider error (shown for --debug): ERROR 1146 (42S02) at line 2: Table 'app.missing_table' doesn't exist",
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps MySQL's coarse SQLSTATEs honest and classifies a baseline replay failure", () => {
    expect(
      readManagerMigrationFailure(
        mysqlMigrationFailureMessage(failed("23000", 1062, 4), "candidate"),
      ),
    ).toMatchObject({ classification: "constraint", sqlState: "23000" });
    // 42000 is both a syntax error and denied access in MySQL.
    expect(
      readManagerMigrationFailure(
        mysqlMigrationFailureMessage(failed("42000", 1064, 1), "candidate"),
      ),
    ).toMatchObject({ classification: "unknown", sqlState: "42000" });
    const baseline = mysqlMigrationFailureMessage(
      failed(null, null, null),
      "baseline",
    );
    expect(
      classifyManagerFailure({
        action: "reset",
        output: baseline,
        inferredCategory: "internal_failure",
      }),
    ).toBe("baseline_invalid");
    expect(readManagerMigrationFailure(baseline)).toMatchObject({
      provider: "mysql",
      sqlState: null,
      evidence: "unavailable",
    });
    expect(baseline).toContain(
      "MySQL error unknown: the baseline can't be replayed, so the sandbox was removed.",
    );
  });
});
