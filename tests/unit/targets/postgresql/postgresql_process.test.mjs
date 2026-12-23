import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  runOwnedPostgresqlMigration,
  runOwnedPostgresqlSql,
} from "../../../../dist/src/targets/postgresql/postgresql_process.mjs";
import { normalizeRehearsalError } from "../../../../dist/src/shared/diagnostics.mjs";
import { runOwnedSupabaseMigration } from "../../../../dist/src/targets/supabase/supabase_process.mjs";
import { readManagerMigrationFailure } from "../../../../dist/src/runtime/migrations/migration_failure.mjs";
import {
  readMigrationLocationFrame,
  readMigrationProviderErrorFrame,
} from "../../../../dist/src/runtime/migrations/migration_failure_location.mjs";
import { createUnitTemporaryDirectory } from "../../../helpers/unit_temporary_global.mjs";
import { dbmateUpScript } from "../../../../dist/src/runtime/migrations/formats/dbmate_format.mjs";
import { golangMigrateUpScript } from "../../../../dist/src/runtime/migrations/formats/golang_migrate_format.mjs";
import { flywayMigrationScript } from "../../../../dist/src/runtime/migrations/formats/flyway_format.mjs";

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
const inputForTest = async (sql, filename = "20261020000100_broken.sql") => {
  const root = await createUnitTemporaryDirectory("rehearsal-migration-input-");
  roots.push(root);
  const directory = join(root, "project migrations ü");
  await mkdir(directory);
  await writeFile(join(directory, filename), sql);
  return {
    root,
    directory,
    migration: {
      filename,
      version: "20261020000100",
      name: "broken",
      fileSha256: createHash("sha256").update(sql).digest("hex"),
    },
  };
};
const failedProcess = () =>
  vi.fn(async () => ({
    status: 3,
    signal: null,
    stdout: "PRIVATE_ROW_CANARY",
    stderr: "psql:<stdin>:99: ERROR: 42601\nPRIVATE_SQL_CANARY",
    stdoutByteCount: 18,
    stderrByteCount: 60,
  }));

describe("PostgreSQL migration failure boundary", () => {
  it.each([
    "select 1; select missing syntax;",
    "-- ; comment\nselect ';'; /* ; */ select broken;",
    "do $$ begin perform ';'; end $$;\r\nselect 'é🙂';\r\nselect broken;",
  ])(
    "attributes exact submitted bytes without claiming positions for %s",
    async (sql) => {
      const { root, directory, migration } = await inputForTest(sql);
      const runProcessImplementation = failedProcess();
      const failure = await runOwnedPostgresqlMigration({
        containerName: "synthetic-owned",
        database: "postgres",
        databaseUser: "postgres",
        repositoryRoot: root,
        migration,
        directory,
        migrationKind: "candidate",
        runProcessImplementation,
      }).catch((error) => error);
      const diagnostic = readManagerMigrationFailure(
        `Error: ${failure.message}`,
      );
      expect(diagnostic.source).toEqual({
        schemaVersion: 1,
        kind: "candidate",
        filename: migration.filename,
        sha256: migration.fileSha256,
        workspaceRelativePath: `project migrations ü/${migration.filename}`,
        line: null,
        column: null,
        evidence: "owned_execution_input",
      });
      expect(runProcessImplementation.mock.calls[0][0].input).toBe(sql);
      expect(failure.message).not.toContain(sql);
      expect(failure.message).not.toContain("PRIVATE_");
    },
  );

  it("refuses non-UTF-8 reviewed bytes without substituting input or starting a process", async () => {
    const bytes = Buffer.from([
      0x73, 0x65, 0x6c, 0x65, 0x63, 0x74, 0x20, 0xe9, 0x3b,
    ]);
    const { root, directory, migration } = await inputForTest(bytes);
    const runProcessImplementation = failedProcess();
    const failure = await runOwnedPostgresqlMigration({
      containerName: "synthetic-owned",
      database: "postgres",
      databaseUser: "postgres",
      repositoryRoot: root,
      migration,
      directory,
      migrationKind: "candidate",
      runProcessImplementation,
    }).catch((error) => error);
    expect(failure.message).toContain("not valid UTF-8");
    expect(failure.message).toContain("Save it as UTF-8");
    expect(failure.message).toContain("no migration SQL was started");
    expect(
      readManagerMigrationFailure(`Error: ${failure.message}`),
    ).toBeUndefined();
    expect(runProcessImplementation).not.toHaveBeenCalled();
  });

  it("refuses reviewed-byte drift before process creation and omits unsupported filename telemetry", async () => {
    const { root, directory, migration } = await inputForTest("select 1;");
    await writeFile(join(directory, migration.filename), "select 2;");
    const runProcessImplementation = failedProcess();
    await expect(
      runOwnedPostgresqlMigration({
        containerName: "synthetic-owned",
        database: "postgres",
        databaseUser: "postgres",
        repositoryRoot: root,
        migration,
        directory,
        migrationKind: "candidate",
        runProcessImplementation,
      }),
    ).rejects.toThrow("changed before execution");
    expect(runProcessImplementation).not.toHaveBeenCalled();
    const unsupported = await inputForTest(
      "select 1;",
      "20261020000100_Uppercase.sql",
    );
    const failure = await runOwnedPostgresqlMigration({
      containerName: "synthetic-owned",
      database: "postgres",
      databaseUser: "postgres",
      repositoryRoot: unsupported.root,
      migration: unsupported.migration,
      directory: unsupported.directory,
      migrationKind: "candidate",
      runProcessImplementation,
    }).catch((error) => error);
    expect(runProcessImplementation).toHaveBeenCalledOnce();
    expect(
      readManagerMigrationFailure(`Error: ${failure.message}`),
    ).not.toHaveProperty("source");
  });

  it("withholds private baseline paths while retaining the submitted file identity", async () => {
    const { root, directory, migration } = await inputForTest("select broken;");
    const failure = await runOwnedPostgresqlMigration({
      containerName: "synthetic-owned",
      database: "postgres",
      databaseUser: "postgres",
      repositoryRoot: root,
      migration,
      directory,
      migrationKind: "baseline",
      runProcessImplementation: failedProcess(),
    }).catch((error) => error);
    expect(
      readManagerMigrationFailure(`Error: ${failure.message}`).source,
    ).toMatchObject({
      kind: "baseline",
      filename: migration.filename,
      workspaceRelativePath: null,
      line: null,
      column: null,
    });
  });
  it("keeps the same safe candidate boundary for Supabase", async () => {
    let failure;
    try {
      await runOwnedSupabaseMigration({
        environment: {},
        repositoryRoot: process.cwd(),
        runtimeWorkdir: "synthetic-owned",
        runProcessImplementation: async () => ({
          status: 1,
          signal: null,
          stdout: "PRIVATE_SQL_CANARY",
          stderr: "PRIVATE_ROW_CANARY",
          stdoutByteCount: 18,
          stderrByteCount: 18,
        }),
      });
    } catch (error) {
      failure = error;
    }
    expect(normalizeRehearsalError(failure).category).toBe(
      "migration_candidate_failure",
    );
    expect(failure.message).not.toContain("PRIVATE_");
  });
  it.each([
    ["baseline", "baseline_invalid"],
    ["candidate", "migration_candidate_failure"],
  ])(
    "keeps %s phase identity without printing SQL/provider values",
    async (migrationKind, category) => {
      const runProcessImplementation = vi.fn(async () => ({
        status: 3,
        signal: null,
        stdout: "PRIVATE_ROW_CANARY",
        stderr: "ERROR: PRIVATE_SQL_CANARY",
        stdoutByteCount: 18,
        stderrByteCount: 25,
      }));
      let failure;
      try {
        await runOwnedPostgresqlSql({
          containerName: "synthetic-owned",
          database: "postgres",
          databaseUser: "postgres",
          repositoryRoot: process.cwd(),
          sql: "PRIVATE_SQL_CANARY",
          migrationKind,
          runProcessImplementation,
        });
      } catch (error) {
        failure = error;
      }
      expect(normalizeRehearsalError(failure).category).toBe(category);
      expect(failure.message).toContain("exit 3; stderr 25 bytes");
      expect(failure.message).not.toContain("PRIVATE_");
      expect(runProcessImplementation).toHaveBeenCalledOnce();
      expect(runProcessImplementation.mock.calls[0][0].input).toBe(
        "PRIVATE_SQL_CANARY",
      );
    },
  );

  it("names the reviewed file with psql's line and keeps provider text for --debug only", async () => {
    const { root, directory, migration } = await inputForTest("select broken;");
    const run = (providerErrorDetail, stderr) => {
      const runProcessImplementation = vi.fn(async () => ({
        status: 3,
        signal: null,
        stdout: "",
        stderr,
        stdoutByteCount: 0,
        stderrByteCount: Buffer.byteLength(stderr),
      }));
      return runOwnedPostgresqlMigration({
        containerName: "synthetic-owned",
        database: "postgres",
        databaseUser: "postgres",
        repositoryRoot: root,
        migration,
        directory,
        migrationKind: "candidate",
        providerErrorDetail,
        runProcessImplementation,
      }).catch((error) => ({
        message: `Error: ${error.message}`,
        args: runProcessImplementation.mock.calls[0][0].args,
      }));
    };
    const quiet = await run(false, "psql:<stdin>:7: ERROR:  42601");
    expect(readMigrationLocationFrame(quiet.message)).toEqual({
      schemaVersion: 1,
      filename: migration.filename,
      statement: null,
      line: 7,
    });
    expect(readMigrationProviderErrorFrame(quiet.message)).toBeUndefined();
    expect(quiet.args).toContain("VERBOSITY=sqlstate");
    expect(quiet.args).toContain("--file=-");

    const debug = await run(
      true,
      'psql:<stdin>:7: ERROR:  42601: syntax error at or near "selec"\nLINE 7: selec PRIVATE_SQL_CANARY;\n        ^',
    );
    expect(debug.args).toContain("VERBOSITY=verbose");
    expect(readManagerMigrationFailure(debug.message)?.sqlState).toBe("42601");
    expect(readMigrationLocationFrame(debug.message)).toMatchObject({
      line: 7,
    });
    expect(readMigrationProviderErrorFrame(debug.message)).toEqual({
      schemaVersion: 1,
      message: 'ERROR: 42601: syntax error at or near "selec"',
      token: "selec",
    });
    expect(debug.message).not.toContain("PRIVATE_");
  });

  it("names the Supabase file and statement, and the provider line only for --debug", async () => {
    const stderr = [
      "Applying migration 20261201000000_create_accounts.sql...",
      "Applying migration 20261208230000_account_data_deletion.sql...",
      'ERROR: syntax error at or near "SELEC" (SQLSTATE 42601)',
      "At statement: 0",
      "SELEC PRIVATE_SQL_CANARY;",
      "^",
    ].join("\n");
    const run = (providerErrorDetail) =>
      runOwnedSupabaseMigration({
        environment: {},
        repositoryRoot: process.cwd(),
        runtimeWorkdir: "synthetic-owned",
        filenames: [
          "20261201000000_create_accounts.sql",
          "20261208230000_account_data_deletion.sql",
        ],
        providerErrorDetail,
        runProcessImplementation: async () => ({
          status: 1,
          signal: null,
          stdout: "",
          stderr,
          stdoutByteCount: 0,
          stderrByteCount: Buffer.byteLength(stderr),
        }),
      }).catch((error) => `Error: ${error.message}`);
    const quiet = await run(false);
    expect(readManagerMigrationFailure(quiet)?.sqlState).toBe("42601");
    expect(readMigrationLocationFrame(quiet)).toEqual({
      schemaVersion: 1,
      filename: "20261208230000_account_data_deletion.sql",
      statement: 1,
      line: null,
    });
    expect(readMigrationProviderErrorFrame(quiet)).toBeUndefined();
    expect(quiet).not.toContain("PRIVATE_");
    expect(quiet).not.toContain("SELEC");
    expect(readMigrationProviderErrorFrame(await run(true))).toEqual({
      schemaVersion: 1,
      message: 'ERROR: syntax error at or near "SELEC" (SQLSTATE 42601)',
      token: "SELEC",
    });
  });
});

describe("dbmate migrations", () => {
  const dbmateFile =
    "-- migrate:up\ncreate table widgets (id int);\ninsert into widgets\n  values (null);\n-- migrate:down\ndrop table widgets;\n";
  const run = (input, runProcessImplementation, recordHistory = true) =>
    runOwnedPostgresqlMigration({
      containerName: "synthetic-owned",
      database: "postgres",
      databaseUser: "postgres",
      repositoryRoot: input.root,
      migration: input.migration,
      directory: input.directory,
      migrationKind: "candidate",
      migrationFormat: { kind: "dbmate", recordHistory },
      runProcessImplementation,
    });

  it("sends only the up blocks, with dbmate's history row, and names the file's own line", async () => {
    const input = await inputForTest(dbmateFile);
    const runProcessImplementation = vi.fn(async () => ({
      status: 3,
      signal: null,
      stdout: "",
      stderr: "psql:<stdin>:4: ERROR:  23502",
      stdoutByteCount: 0,
      stderrByteCount: 29,
    }));
    const failure = await run(input, runProcessImplementation).catch(
      (error) => error,
    );
    const sent = runProcessImplementation.mock.calls[0][0].input;
    expect(sent).toBe(
      dbmateUpScript({
        text: dbmateFile,
        version: input.migration.version,
        recordHistory: true,
      }),
    );
    expect(sent).not.toContain("drop table");
    expect(sent).toContain(
      `insert into schema_migrations (version) values ('${input.migration.version}');`,
    );
    expect(readMigrationLocationFrame(failure.message)).toEqual({
      schemaVersion: 1,
      filename: input.migration.filename,
      statement: null,
      line: 4,
    });
  });

  it("records no history for a draft", async () => {
    const input = await inputForTest(dbmateFile);
    const runProcessImplementation = vi.fn(async () => ({
      status: 0,
      signal: null,
      stdout: "",
      stderr: "",
      stdoutByteCount: 0,
      stderrByteCount: 0,
    }));
    await run(input, runProcessImplementation, false);
    expect(runProcessImplementation.mock.calls[0][0].input).not.toContain(
      "schema_migrations",
    );
  });

  it("refuses a file without a down block before starting a process", async () => {
    const input = await inputForTest(
      "-- migrate:up\ncreate table widgets (id int);\n",
    );
    const runProcessImplementation = failedProcess();
    const failure = await run(input, runProcessImplementation).catch(
      (error) => error,
    );
    expect(failure).toMatchObject({ code: "DBMATE_MIGRATION_UNREADABLE" });
    expect(failure.message).toContain(input.migration.filename);
    expect(runProcessImplementation).not.toHaveBeenCalled();
  });
});

describe("golang-migrate migrations", () => {
  const upFile =
    "create table widgets (id int not null);\n\ninsert into widgets\n  values (null);\n";
  const run = (input, runProcessImplementation, recordHistory = true) =>
    runOwnedPostgresqlMigration({
      containerName: "synthetic-owned",
      database: "postgres",
      databaseUser: "postgres",
      repositoryRoot: input.root,
      migration: input.migration,
      directory: input.directory,
      migrationKind: "candidate",
      migrationFormat: { kind: "golang-migrate", recordHistory },
      runProcessImplementation,
    });
  const ran = (stderr) =>
    vi.fn(async () => ({
      status: stderr ? 3 : 0,
      signal: null,
      stdout: "",
      stderr,
      stdoutByteCount: 0,
      stderrByteCount: Buffer.byteLength(stderr),
    }));

  it("sends the file as one query between golang-migrate's dirty and clean rows", async () => {
    const input = await inputForTest(upFile, "20261020000100_broken.up.sql");
    const runProcessImplementation = ran("");
    await run(input, runProcessImplementation);
    const call = runProcessImplementation.mock.calls[0][0];
    expect(call.input).toBe(
      golangMigrateUpScript({
        text: upFile,
        version: input.migration.version,
        recordHistory: true,
      }),
    );
    expect(call.input.split("\n")).toEqual([
      "begin; truncate schema_migrations; insert into schema_migrations (version, dirty) values (20261020000100, true); commit;",
      "select E'create table widgets (id int not null);\\n\\ninsert into widgets\\n  values (null);\\n' \\gexec",
      "begin; truncate schema_migrations; insert into schema_migrations (version, dirty) values (20261020000100, false); commit;",
      "",
    ]);
    // Verbose errors carry psql's LINE n:, counted within the file.
    expect(call.args).toContain("VERBOSITY=verbose");
  });

  it("names the file's line from psql's LINE n:, never the script line", async () => {
    const input = await inputForTest(upFile, "20261020000100_broken.up.sql");
    const failure = await run(
      input,
      ran(
        'psql:<stdin>:2: ERROR:  42601: syntax error at or near "PRIVATE_SQL_CANARY"\nLINE 3: PRIVATE_SQL_CANARY\n        ^\nLOCATION:  scanner_yyerror, scan.l:1244',
      ),
    ).catch((error) => error);
    expect(readMigrationLocationFrame(failure.message)).toEqual({
      schemaVersion: 1,
      filename: input.migration.filename,
      statement: null,
      line: 3,
    });
    expect(failure.message).not.toContain("PRIVATE_SQL_CANARY");
    expect(failure.message).toContain("Migration SQLSTATE: 42601.");
  });

  it("leaves the line unknown when the error has no position", async () => {
    const input = await inputForTest(upFile, "20261020000100_broken.up.sql");
    const failure = await run(
      input,
      ran(
        'psql:<stdin>:2: ERROR:  23502: null value in column "id"\nDETAIL:  PRIVATE_ROW_CANARY',
      ),
    ).catch((error) => error);
    expect(readMigrationLocationFrame(failure.message)).toMatchObject({
      filename: input.migration.filename,
      line: null,
    });
    expect(failure.message).not.toContain("PRIVATE_ROW_CANARY");
  });

  it("records no history for a draft", async () => {
    const input = await inputForTest(upFile, "20261020000100_broken.up.sql");
    const runProcessImplementation = ran("");
    await run(input, runProcessImplementation, false);
    expect(runProcessImplementation.mock.calls[0][0].input).toBe(
      "select E'create table widgets (id int not null);\\n\\ninsert into widgets\\n  values (null);\\n' \\gexec\n",
    );
  });
});

describe("Flyway migrations", () => {
  const file =
    "create table widgets (id int not null);\n\ninsert into widgets\n  values (null);\n";
  const filename = "V20261020000100__broken.sql";
  const run = (input, runProcessImplementation, recordHistory = true) =>
    runOwnedPostgresqlMigration({
      containerName: "synthetic-owned",
      database: "postgres",
      databaseUser: "postgres",
      repositoryRoot: input.root,
      migration: input.migration,
      directory: input.directory,
      migrationKind: "candidate",
      migrationFormat: { kind: "flyway", recordHistory },
      runProcessImplementation,
    });
  const ran = (stderr) =>
    vi.fn(async () => ({
      status: stderr ? 3 : 0,
      signal: null,
      stdout: "",
      stderr,
      stdoutByteCount: 0,
      stderrByteCount: Buffer.byteLength(stderr),
    }));

  it("sends each statement as its own query with Flyway's success row", async () => {
    const input = await inputForTest(file, filename);
    const runProcessImplementation = ran("");
    await run(input, runProcessImplementation);
    const call = runProcessImplementation.mock.calls[0][0];
    expect(call.input).toBe(
      flywayMigrationScript({
        text: file,
        version: input.migration.version,
        name: input.migration.name,
        filename,
        recordHistory: true,
      }).script,
    );
    expect(call.input.split("\n").slice(1, 4)).toEqual([
      "begin;",
      "select E'create table widgets (id int not null)' \\gexec",
      "select E'insert into widgets\\n  values (null)' \\gexec",
    ]);
    expect(call.args).toContain("VERBOSITY=verbose");
  });

  it("names the file line from the failed statement and psql's LINE n:", async () => {
    const input = await inputForTest(file, filename);
    const failure = await run(
      input,
      ran(
        'psql:<stdin>:4: ERROR:  42601: syntax error at or near "PRIVATE_SQL_CANARY"\nLINE 2:   PRIVATE_SQL_CANARY\n        ^\nLOCATION:  scanner_yyerror, scan.l:1244',
      ),
    ).catch((error) => error);
    expect(readMigrationLocationFrame(failure.message)).toEqual({
      schemaVersion: 1,
      filename,
      statement: null,
      line: 4,
    });
    expect(failure.message).not.toContain("PRIVATE_SQL_CANARY");
    expect(failure.message).toContain("Migration SQLSTATE: 42601.");
  });

  it("names the statement's first line when the error has no position", async () => {
    const input = await inputForTest(file, filename);
    const failure = await run(
      input,
      ran(
        'psql:<stdin>:4: ERROR:  23502: null value in column "id"\nDETAIL:  PRIVATE_ROW_CANARY',
      ),
    ).catch((error) => error);
    expect(readMigrationLocationFrame(failure.message)).toMatchObject({
      filename,
      line: 3,
    });
    expect(failure.message).not.toContain("PRIVATE_ROW_CANARY");
  });

  it("refuses a migration Flyway would refuse before starting psql", async () => {
    const input = await inputForTest(
      "create table a (id int);\ncreate index concurrently i on a (id);\n",
      filename,
    );
    const runProcessImplementation = ran("");
    await expect(run(input, runProcessImplementation)).rejects.toMatchObject({
      code: "FLYWAY_MIGRATION_UNREADABLE",
    });
    expect(runProcessImplementation).not.toHaveBeenCalled();
  });

  it("records no history for a draft", async () => {
    const input = await inputForTest(file, filename);
    const runProcessImplementation = ran("");
    await run(input, runProcessImplementation, false);
    expect(runProcessImplementation.mock.calls[0][0].input).toBe(
      "begin;\nselect E'create table widgets (id int not null)' \\gexec\nselect E'insert into widgets\\n  values (null)' \\gexec\ncommit;\n",
    );
  });
});
