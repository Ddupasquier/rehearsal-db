import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ReportedRefusal,
  runMigrationStatements,
  statementLine,
} from "../../../../dist/src/targets/sqlite/sqlite_worker_refusals.mjs";
import { readSqliteWorkerRefusal } from "../../../../dist/src/targets/sqlite/sqlite_worker_process.mjs";
import {
  sqliteManagerFailure,
  sqliteSandboxRefusal,
} from "../../../../dist/src/cli/runtime/sqlite_failure.mjs";
import { executeSqliteRuntime } from "../../../../dist/src/targets/sqlite/sqlite_manager.mjs";
import { renderDoctor } from "../../../../dist/src/cli/runtime/runtime_readiness_rendering.mjs";
import { loadRehearsalConfig } from "../../../../dist/src/project/configuration.mjs";
import {
  createSqliteBaseline,
  sqliteCandidatePlan,
  unfinishedSqliteAttempts,
} from "../../../../dist/src/baseline/producers/sqlite_baseline.mjs";
import { serializeRehearsalError } from "../../../../dist/src/shared/diagnostics.mjs";
import { qualifiedSqlite as qualified } from "../../../helpers/qualified_sqlite_runtime.mjs";

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
const sha = (sql) => createHash("sha256").update(sql).digest("hex");
const refuseInput = () => {
  throw new Error("input refused");
};
const run = (sql, db = new DatabaseSync(":memory:")) => {
  runMigrationStatements(
    db,
    { filename: "001_change.sql", sql, sha256: sha(sql) },
    refuseInput,
  );
  return db;
};
const refusal = (sql, db) => {
  try {
    run(sql, db);
  } catch (error) {
    if (error instanceof ReportedRefusal) return error.report;
    throw error;
  }
  throw new Error("expected a refusal");
};

describe("SQLite migration statements", () => {
  it("runs every statement as sqlite3_exec does, including trigger bodies, strings and comments", () => {
    const db = run(`-- leading comment
CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT);
INSERT INTO notes(body) VALUES ('semi;colon'), ('it''s');
/* block; comment */ CREATE TABLE log(n INTEGER);
CREATE TRIGGER count_notes AFTER INSERT ON notes BEGIN
  INSERT INTO log VALUES (1); INSERT INTO log VALUES (2);
END;
INSERT INTO notes(body) VALUES ('third')
-- trailing comment without a final semicolon above`);
    expect(db.prepare("SELECT count(*) AS n FROM notes").get().n).toBe(3);
    expect(db.prepare("SELECT count(*) AS n FROM log").get().n).toBe(2);
  });

  it("runs statements longer than one prepare window and statements across its edge", () => {
    const long = "x".repeat(70 * 1024);
    const db = run(
      `CREATE TABLE blobs(body TEXT);\nINSERT INTO blobs VALUES ('${long};still text');\n${"INSERT INTO blobs VALUES ('short');\n".repeat(3000)}`,
    );
    expect(db.prepare("SELECT count(*) AS n FROM blobs").get().n).toBe(3001);
    expect(
      db.prepare("SELECT length(body) AS n FROM blobs WHERE rowid = 1").get().n,
    ).toBe(long.length + ";still text".length);
  });

  it("steps every row, so a failure on a later row is not skipped", () => {
    expect(
      refusal(
        "SELECT CASE WHEN v = 2 THEN abs(-9223372036854775808) END FROM (SELECT 1 AS v UNION ALL SELECT 2);",
      ),
    ).toMatchObject({ statement: 1, line: 1, reason: "other", errorCode: 1 });
  });

  it("reports the failing statement's position, SQLite code and a fixed reason", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(
      "CREATE TABLE loans(id INTEGER PRIMARY KEY, email TEXT UNIQUE); INSERT INTO loans VALUES (1, 'x');",
    );
    const cases = [
      [
        "ALTER TABLE loans ADD COLUMN flagged INTEGER;\n\n/* next */\nALTER TABLE missing ADD COLUMN x;",
        { statement: 2, line: 4, errorCode: 1, reason: "missing-table" },
      ],
      ["SELECT nope FROM loans;", { statement: 1, reason: "missing-column" }],
      ["CREATE TABLE loans(x);", { statement: 1, reason: "already-exists" }],
      ["SELEC 1;", { statement: 1, reason: "syntax" }],
      [
        "INSERT INTO loans(email) VALUES ('a'), ('a');",
        { statement: 1, errorCode: 2067, reason: "constraint" },
      ],
      [
        "ALTER TABLE loans ADD COLUMN required TEXT NOT NULL;",
        { statement: 1, reason: "alter-limitation" },
      ],
    ];
    for (const [sql, expected] of cases)
      expect(refusal(sql, db)).toMatchObject({
        sqliteWorkerFailure: "migration",
        filename: "001_change.sql",
        sha256: sha(sql),
        ...expected,
      });
  });

  it("names a broken foreign key for what it is only when the caller keeps foreign keys on", () => {
    const db = new DatabaseSync(":memory:");
    db.exec(
      "CREATE TABLE books(id INTEGER PRIMARY KEY); CREATE TABLE loans(id INTEGER PRIMARY KEY, book_id INTEGER NOT NULL REFERENCES books(id), slip TEXT UNIQUE); INSERT INTO books VALUES (1); INSERT INTO loans VALUES (1, 1, 'a');",
    );
    const enforced = (sql) => {
      try {
        runMigrationStatements(
          db,
          { filename: "001_change.sql", sql, sha256: sha(sql) },
          refuseInput,
          undefined,
          { foreignKeysEnforced: true },
        );
      } catch (error) {
        if (error instanceof ReportedRefusal) return error.report;
        throw error;
      }
      throw new Error("expected a refusal");
    };
    for (const sql of [
      "DROP TABLE books;",
      "DELETE FROM books;",
      "INSERT INTO loans VALUES (2, 9, 'b');",
    ]) {
      expect(enforced(sql), sql).toMatchObject({
        statement: 1,
        line: 1,
        errorCode: 787,
        reason: "foreign-key-enforced",
      });
      expect(refusal(sql, db), sql).toMatchObject({
        errorCode: 787,
        reason: "constraint",
      });
    }
    // Any other constraint keeps its own reason.
    expect(enforced("INSERT INTO loans VALUES (2, 1, 'a');")).toMatchObject({
      errorCode: 2067,
      reason: "constraint",
    });
    // ON DELETE RESTRICT reports a trigger's code with the foreign key message; a
    // trigger of the project's own that stops a statement is not a foreign key.
    db.exec(
      "CREATE TABLE notes(id INTEGER PRIMARY KEY, book_id INTEGER REFERENCES books(id) ON DELETE RESTRICT); CREATE TABLE shelves(id INTEGER PRIMARY KEY); INSERT INTO shelves VALUES (1); CREATE TRIGGER keep_shelves BEFORE DELETE ON shelves BEGIN SELECT RAISE(ABORT, 'shelves stay'); END; DELETE FROM loans; INSERT INTO notes VALUES (1, 1);",
    );
    expect(enforced("DROP TABLE books;")).toMatchObject({
      errorCode: 1811,
      reason: "foreign-key-enforced",
    });
    expect(enforced("DELETE FROM shelves;")).toMatchObject({
      errorCode: 1811,
      reason: "constraint",
    });
  });

  it("refuses text after a NUL instead of skipping it", () => {
    expect(() => run("CREATE TABLE a(x);\0CREATE TABLE b(x);")).toThrow(
      "input refused",
    );
  });

  it("counts lines to the statement's first token, past comments", () => {
    expect(statementLine("a;\n-- one\n/* two\n three */\n  SELECT 1;", 2)).toBe(
      5,
    );
    expect(statementLine("SELECT 1;", 0)).toBe(1);
  });
});

describe("worker refusal reports", () => {
  const migrate = {
    operation: "migrate",
    migrations: [{ filename: "002_add.sql", sql: "x", sha256: "a".repeat(64) }],
  };
  const report = {
    sqliteWorkerFailure: "migration",
    filename: "002_add.sql",
    sha256: "a".repeat(64),
    statement: 2,
    line: 5,
    errorCode: 1,
    reason: "missing-table",
  };
  const snapshot = {
    operation: "snapshot",
    policy: {
      tables: [
        {
          name: "accounts",
          columns: [{ name: "id" }, { name: "email" }],
        },
      ],
    },
  };
  const constraint = {
    sqliteWorkerFailure: "policy-constraint",
    table: "accounts",
    columns: ["email"],
    errorCode: 2067,
  };

  it("accepts only names, checksums and words that came from the job", () => {
    expect(readSqliteWorkerRefusal(migrate, JSON.stringify(report))).toEqual(
      report,
    );
    expect(
      readSqliteWorkerRefusal(snapshot, JSON.stringify(constraint)),
    ).toEqual(constraint);
    for (const forged of [
      { ...report, filename: "999_other.sql" },
      { ...report, sha256: "b".repeat(64) },
      { ...report, reason: "no such table: secret_value" },
      { ...report, statement: 0 },
      { ...report, message: "UNIQUE constraint failed" },
    ])
      expect(
        readSqliteWorkerRefusal(migrate, JSON.stringify(forged)),
      ).toBeUndefined();
    for (const forged of [
      { ...constraint, table: "other" },
      { ...constraint, columns: ["password"] },
      { ...constraint, errorCode: 1 },
    ])
      expect(
        readSqliteWorkerRefusal(snapshot, JSON.stringify(forged)),
      ).toBeUndefined();
    expect(readSqliteWorkerRefusal(snapshot, JSON.stringify(report))).toBe(
      undefined,
    );
    expect(readSqliteWorkerRefusal(migrate, "not json")).toBeUndefined();
  });
});

describe("SQLite manager failures in the CLI", () => {
  it("names the migration file, statement, line and SQLite code", () => {
    const error = sqliteManagerFailure(
      `SQLITE_MIGRATION_FAILED: file=20261208000000_broken.sql sha256=${"c".repeat(64)} statement=2 line=5 code=1 reason=missing-table`,
    );
    expect(error).toMatchObject({
      category: "migration_candidate_failure",
      code: "SQLITE_MIGRATION_FAILED",
      message:
        "Migration 20261208000000_broken.sql failed at statement 2 (line 5): it refers to a table that does not exist at that point.",
      actual:
        "statement 2 on line 5 of 20261208000000_broken.sql: SQLITE_ERROR",
      context: {
        migration: {
          filename: "20261208000000_broken.sql",
          sha256: "c".repeat(64),
          statement: 2,
          line: 5,
          resultCode: "SQLITE_ERROR",
          reason: "missing-table",
        },
      },
    });
    expect(
      sqliteManagerFailure(
        `SQLITE_MIGRATION_FAILED: file=a.sql sha256=${"c".repeat(64)} statement=1 line=1 code=2067 reason=constraint`,
      ).actual,
    ).toBe("statement 1 on line 1 of a.sql: SQLITE_CONSTRAINT_UNIQUE");
  });

  it("explains a foreign key that Drizzle's better-sqlite3 migrator keeps on", () => {
    const failure = (statement, line, reason) =>
      sqliteManagerFailure(
        `SQLITE_MIGRATION_FAILED: file=0001_rebuild.sql sha256=${"c".repeat(64)} statement=${statement} line=${line} code=787 reason=${reason}`,
      );
    const enforced = failure(4, 8, "foreign-key-enforced");
    expect(enforced).toMatchObject({
      category: "migration_candidate_failure",
      code: "SQLITE_MIGRATION_FAILED",
      message:
        "Migration 0001_rebuild.sql failed at statement 4 (line 8): it breaks a foreign key. Foreign keys stay on while Drizzle's better-sqlite3 migrator runs, and SQLite ignores the `PRAGMA foreign_keys=OFF` drizzle-kit writes because the migrations run in one transaction.",
      actual:
        "statement 4 on line 8 of 0001_rebuild.sql: SQLITE_CONSTRAINT_FOREIGNKEY",
      context: { migration: { reason: "foreign-key-enforced" } },
    });
    expect(enforced.suggestions).toEqual([
      "With foreign keys on, SQLite refuses to drop a table while rows in another table refer to its rows, which is how drizzle-kit rebuilds a table. Apply the migrations with foreign keys off instead: run `PRAGMA foreign_keys=OFF` before `migrate()` in your own code, or install `@libsql/client`, which `drizzle-kit migrate` then uses. Then remove `driver` from `sqlite.migrationFormat` so the rehearsal runs them the same way. Or change the migration so that no statement leaves a row referring to a missing one.",
      "Fix 0001_rebuild.sql. Then rehearse again with `npx @rehearsal-db/core run`; it restores the baseline first.",
    ]);
    const commit = failure(6, 10, "foreign-key-commit");
    expect(commit).toMatchObject({
      code: "SQLITE_MIGRATION_FAILED",
      message:
        "Migration 0001_rebuild.sql failed at statement 6 (line 10): after it, SQLite refused to commit the run because it had counted a broken deferred foreign key. Foreign keys stay on while Drizzle's better-sqlite3 migrator runs, and SQLite does not say which statement broke the key, so this is the last file of the run.",
      actual:
        "statement 6 on line 10 of 0001_rebuild.sql: SQLITE_CONSTRAINT_FOREIGNKEY",
      context: { migration: { reason: "foreign-key-commit" } },
    });
    expect(commit.suggestions[0]).toBe(
      "Look in this run's migrations for a statement that removes rows other rows refer to through a `DEFERRABLE INITIALLY DEFERRED` foreign key. Dropping the table they refer to counts, even when the migration renames a new table into its place before the commit. To rebuild such a table, apply the migrations with foreign keys off and remove `driver` from `sqlite.migrationFormat`.",
    );
  });

  it("falls back to the withheld message for anything it does not recognize", () => {
    for (const output of [
      `SQLITE_MIGRATION_FAILED: file=a.sql sha256=${"c".repeat(64)} statement=1 line=1 code=1 reason=secret`,
      "SQLITE_MIGRATION_FAILED: file=/abs/a.sql statement=1",
    ])
      expect(sqliteManagerFailure(output)).toMatchObject({
        code: "SQLITE_MIGRATION_FAILED",
        message:
          "The SQLite operation refused or failed; private details were withheld.",
      });
    expect(sqliteManagerFailure("unrelated output")).toBeUndefined();
  });

  it("rebuilds the missing-baseline guidance from the manager's fixed line", () => {
    const error = sqliteManagerFailure(
      "SQLITE_BASELINE_MISSING: SQLite operation refused or failed; private details withheld.",
      { sourceDatabase: "data/app.sqlite" },
    );
    expect(error).toMatchObject({
      category: "baseline_invalid",
      code: "SQLITE_BASELINE_MISSING",
      exitCode: 4,
      message: "No SQLite baseline exists yet.",
    });
    expect(error.suggestions[1]).toContain(
      "baseline create --records=data/app.sqlite --ledger=<ledger file>",
    );
  });

  it("tells the user how to recover a dirty sandbox", () => {
    expect(
      sqliteManagerFailure(
        "SQLITE_RUNTIME_DIRTY: SQLite operation refused or failed; private details withheld.",
      ).suggestions,
    ).toEqual([
      "Rehearse again with `npx @rehearsal-db/core run`, which restores the baseline first, or restore it alone with `npx @rehearsal-db/core reset`.",
    ]);
  });
  it("says a sandbox does not exist yet and how to create one", () => {
    const error = sqliteManagerFailure(
      "SQLITE_SANDBOX_MISSING: SQLite operation refused or failed; private details withheld.",
    );
    expect(error).toMatchObject({
      category: "runtime_dependency_failure",
      code: "SQLITE_SANDBOX_MISSING",
      message:
        "No SQLite sandbox exists yet. Rehearsal creates it from the baseline the first time you run or reset.",
      refused: "Nothing was changed.",
    });
    expect(error.suggestions.join(" ")).toContain(
      "`npx @rehearsal-db/core reset`",
    );
  });
  it("says an out-of-date sandbox is kept and how to rebuild it", () => {
    const error = sqliteManagerFailure(
      "SQLITE_SANDBOX_STALE: SQLite operation refused or failed; private details withheld.",
    );
    expect(error).toMatchObject({
      category: "migration_verification_failure",
      code: "SQLITE_SANDBOX_STALE",
      refused: "The sandbox and the source database were left as they are.",
    });
    expect(error.message).toContain(
      "earlier configuration, baseline or migration set",
    );
    expect(error.suggestions.join(" ")).toContain(
      "`npx @rehearsal-db/core run`",
    );
  });
  it("gives open the same sandbox refusals the manager gives start", () => {
    const fields = ({ category, code, message, refused, suggestions }) => ({
      category,
      code,
      message,
      refused,
      suggestions,
    });
    for (const code of [
      "SQLITE_SANDBOX_MISSING",
      "SQLITE_SANDBOX_STALE",
      "SQLITE_RUNTIME_DIRTY",
    ])
      expect(fields(sqliteSandboxRefusal(code))).toEqual(
        fields(
          sqliteManagerFailure(
            `${code}: SQLite operation refused or failed; private details withheld.`,
          ),
        ),
      );
    for (const code of [
      "SQLITE_OPERATION_FAILED",
      "SQLITE_OWNERSHIP_UNPROVEN",
      "SQLITE_BASELINE_MISSING",
      undefined,
    ])
      expect(sqliteSandboxRefusal(code)).toBeUndefined();
  });
});

const project = async ({ rows, policyColumns, schema }) => {
  const root = await mkdtemp(join(tmpdir(), "sqlite-refusals-"));
  roots.push(root);
  await mkdir(join(root, "migrations"));
  await writeFile(
    join(root, "rehearsal.config.mjs"),
    `export default {schemaVersion:1,project:{name:'sqlite-refusals'},sqlite:{sourceDatabase:'source.sqlite',migrationDirectory:'migrations'},baseline:{sanitizationPolicy:'privacy.json'},application:{startCommand:'node app.mjs',proofCommand:'node proof.mjs'},runtime:{target:'sqlite',projectId:'sqlite-refusals-rehearsal'}};`,
  );
  const db = new DatabaseSync(join(root, "source.sqlite"));
  db.exec(schema);
  db.exec(rows);
  db.close();
  await writeFile(
    join(root, "privacy.json"),
    JSON.stringify({
      policyVersion: 1,
      engine: "sqlite",
      tables: policyColumns,
    }),
  );
  await writeFile(join(root, "ledger.json"), "[]");
  return { root, loaded: await loadRehearsalConfig({ projectRoot: root }) };
};
const create = (loaded) =>
  createSqliteBaseline(loaded, {
    recordsPath: "source.sqlite",
    ledgerPath: "ledger.json",
  }).then(
    () => null,
    (error) => error,
  );
const generations = (root) => {
  const path = join(root, ".rehearsal/sqlite/generations");
  return existsSync(path) ? readdirSync(path) : [];
};

describe.skipIf(!qualified)("SQLite baseline refusals", () => {
  it("explains a missing baseline without paths and without creating files", async () => {
    const { root, loaded } = await project({
      schema: "CREATE TABLE items(id INTEGER PRIMARY KEY);",
      rows: "",
      policyColumns: [
        { name: "items", columns: [{ name: "id", action: "KEEP" }] },
      ],
    });
    let failure;
    try {
      sqliteCandidatePlan(loaded);
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({
      category: "baseline_invalid",
      code: "SQLITE_BASELINE_MISSING",
      message: "No SQLite baseline exists yet.",
    });
    expect(failure.suggestions[1]).toContain(
      "baseline create --records=source.sqlite --ledger=<ledger file>",
    );
    expect(JSON.stringify(serializeRehearsalError(failure))).not.toContain(
      root,
    );
    expect(existsSync(join(root, ".rehearsal"))).toBe(false);
  });

  it("keeps the missing-baseline code through the runtime manager used by status and verify", async () => {
    const { root, loaded } = await project({
      schema: "CREATE TABLE items(id INTEGER PRIMARY KEY);",
      rows: "",
      policyColumns: [
        { name: "items", columns: [{ name: "id", action: "KEEP" }] },
      ],
    });
    for (const action of ["status", "verify"])
      await expect(
        executeSqliteRuntime(loaded, {
          action,
          configPath: undefined,
          confirmation: undefined,
          structuredResult: true,
        }),
      ).rejects.toMatchObject({ code: "SQLITE_BASELINE_MISSING" });
    expect(existsSync(join(root, ".rehearsal"))).toBe(false);
  });

  it.each([
    {
      name: "a replaced UNIQUE column",
      schema:
        "CREATE TABLE accounts(id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE);",
      rows: "INSERT INTO accounts VALUES (1,'PRIVATE_A'),(2,'PRIVATE_B');",
      policy: [
        {
          name: "accounts",
          columns: [
            { name: "id", action: "KEEP" },
            { name: "email", action: "REPLACE", value: "user@example.test" },
          ],
        },
      ],
      expected: {
        table: "accounts",
        columns: ["email"],
        constraint: "UNIQUE",
      },
      actual: "accounts.email: REPLACE with one value",
    },
    {
      name: "a separate unique index",
      schema:
        "CREATE TABLE accounts(id INTEGER PRIMARY KEY, email TEXT); CREATE UNIQUE INDEX accounts_email ON accounts(email);",
      rows: "INSERT INTO accounts VALUES (1,'PRIVATE_A'),(2,'PRIVATE_B');",
      policy: [
        {
          name: "accounts",
          columns: [
            { name: "id", action: "KEEP" },
            { name: "email", action: "REPLACE", value: "user@example.test" },
          ],
        },
      ],
      expected: {
        table: "accounts",
        columns: ["email"],
        constraint: "UNIQUE",
      },
    },
    {
      name: "a null replacement for a NOT NULL column",
      schema:
        "CREATE TABLE accounts(id INTEGER PRIMARY KEY, email TEXT NOT NULL);",
      rows: "INSERT INTO accounts VALUES (1,'PRIVATE_A');",
      policy: [
        {
          name: "accounts",
          columns: [
            { name: "id", action: "KEEP" },
            { name: "email", action: "REPLACE", value: null },
          ],
        },
      ],
      expected: {
        table: "accounts",
        columns: ["email"],
        constraint: "NOT NULL",
      },
      actual: "accounts.email: REPLACE with null",
    },
    {
      name: "a replacement a CHECK constraint rejects",
      schema:
        "CREATE TABLE accounts(id INTEGER PRIMARY KEY, age INTEGER CHECK (age >= 0));",
      rows: "INSERT INTO accounts VALUES (1, 41);",
      policy: [
        {
          name: "accounts",
          columns: [
            { name: "id", action: "KEEP" },
            { name: "age", action: "REPLACE", value: -1 },
          ],
        },
      ],
      expected: { table: "accounts", columns: [], constraint: "CHECK" },
    },
    {
      name: "a replacement of the wrong type in a STRICT table",
      schema:
        "CREATE TABLE accounts(id INTEGER PRIMARY KEY, age INTEGER) STRICT;",
      rows: "INSERT INTO accounts VALUES (1, 41);",
      policy: [
        {
          name: "accounts",
          columns: [
            { name: "id", action: "KEEP" },
            { name: "age", action: "REPLACE", value: "unknown" },
          ],
        },
      ],
      expected: {
        table: "accounts",
        columns: ["age"],
        constraint: "column type",
      },
    },
  ])(
    "refuses $name with the table, column and constraint, and removes the attempt",
    async ({ schema, rows, policy, expected, actual }) => {
      const { root, loaded } = await project({
        schema,
        rows,
        policyColumns: policy,
      });
      const failure = await create(loaded);
      expect(failure).toMatchObject({
        category: "configuration_invalid",
        code: "SQLITE_POLICY_CONSTRAINT",
        context: expected,
        ...(actual ? { actual } : {}),
      });
      expect(failure.refused).toContain(
        "This attempt's private files were removed.",
      );
      expect(JSON.stringify(serializeRehearsalError(failure))).not.toMatch(
        /PRIVATE_|user@example\.test/u,
      );
      expect(generations(root)).toEqual([]);
      expect(unfinishedSqliteAttempts(loaded)).toEqual([]);
    },
  );

  it("names a replaced foreign key and its column", async () => {
    const { loaded } = await project({
      schema:
        "CREATE TABLE owners(id INTEGER PRIMARY KEY); CREATE TABLE pets(id INTEGER PRIMARY KEY, owner_id INTEGER REFERENCES owners(id));",
      rows: "INSERT INTO owners VALUES (1); INSERT INTO pets VALUES (1, 1);",
      policyColumns: [
        { name: "owners", columns: [{ name: "id", action: "KEEP" }] },
        {
          name: "pets",
          columns: [
            { name: "id", action: "KEEP" },
            { name: "owner_id", action: "REPLACE", value: 999 },
          ],
        },
      ],
    });
    const failure = await create(loaded);
    expect(failure).toMatchObject({
      code: "SQLITE_POLICY_CONSTRAINT",
      context: {
        table: "pets",
        columns: ["owner_id"],
        constraint: "FOREIGN KEY",
      },
    });
  });

  it("lists unfinished attempts for doctor and ignores the active baseline", async () => {
    const { root, loaded } = await project({
      schema: "CREATE TABLE items(id INTEGER PRIMARY KEY);",
      rows: "INSERT INTO items VALUES (1);",
      policyColumns: [
        { name: "items", columns: [{ name: "id", action: "KEEP" }] },
      ],
    });
    expect(await create(loaded)).toBeNull();
    expect(unfinishedSqliteAttempts(loaded)).toEqual([]);
    const leftover =
      "sqlite-1765250000000-0123abcd-0123-4567-89ab-0123456789ab";
    await mkdir(join(root, ".rehearsal/sqlite/generations", leftover));
    expect(unfinishedSqliteAttempts(loaded)).toEqual([
      `.rehearsal/sqlite/generations/${leftover}`,
    ]);
    const text = renderDoctor(
      {
        state: "READY",
        checks: [],
        baselineAttempts: {
          folders: [`.rehearsal/sqlite/generations/${leftover}`],
          detail: "1 unfinished SQLite baseline attempt is kept for review.",
          remediation: "Delete it when you no longer need it.",
        },
      },
      "normal",
    );
    expect(text).toContain(
      "! 1 unfinished SQLite baseline attempt is kept for review.\n  Try: Delete it when you no longer need it.",
    );
    expect(text).toContain("READY");
  });
});
