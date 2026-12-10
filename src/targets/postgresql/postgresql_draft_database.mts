/**
 * The PostgreSQL `baseline draft` database: one throwaway container with no published
 * port and no named volume. It applies the project's migrations through the chosen
 * one, adds synthetic rows, reads them back as NDJSON records and is always removed.
 * It never connects to any other database.
 */
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { loadRehearsalConfig } from "../../project/configuration.mjs";
import {
  buildRuntimePrerequisiteSql,
  validateRuntimePolicy,
} from "../../runtime/lifecycle/policy.mjs";
import type { MigrationFileEntry } from "../../runtime/migrations/migration_history.mjs";
import { getOperationCancellationSignal } from "../../shared/cancellation.mjs";
import { RehearsalError } from "../../shared/diagnostics.mjs";
import { assertPostgresqlStartupResult } from "../port_start_failure.mjs";
import { ensureConfiguredContainerRuntime } from "../supabase/supabase_environment.mjs";
import {
  POSTGRESQL_DRAFT_ROWS_PER_TABLE,
  POSTGRESQL_DRAFT_SCHEMA_SQL,
  POSTGRESQL_DRAFT_SEEDED_ROW_LIMIT,
  buildPostgresqlDraftCountSql,
  buildPostgresqlDraftInsertSql,
  buildPostgresqlDraftRecordsSql,
  parsePostgresqlDraftSchema,
  tableKey,
  withSeededRows,
  type PostgresqlDraftSchemaTable,
} from "./postgresql_draft_rows.mjs";
import {
  postgresqlPsqlArguments,
  runOwnedPostgresqlMigration,
  runPostgresqlCommand,
} from "./postgresql_process.mjs";

type Loaded = Awaited<ReturnType<typeof loadRehearsalConfig>>;

export interface PostgresqlDraftTable {
  /** `table` in public, otherwise `schema.table`. */
  readonly name: string;
  readonly columns: readonly string[];
  readonly rowCount: number;
  /** The migrations inserted these rows; the draft adds none of its own. */
  readonly seeded: boolean;
  readonly rows: readonly (readonly (string | number | null)[])[];
}
export interface PostgresqlDraftDatabase {
  readonly schema: readonly PostgresqlDraftSchemaTable[];
  readonly tables: readonly PostgresqlDraftTable[];
  /** One NDJSON line per row, exactly as PostgreSQL rendered it. */
  readonly records: readonly string[];
  /** Tables left out because a policy can name only lowercase identifiers. */
  readonly skipped: readonly string[];
}

const identifier = /^[a-z][a-z0-9_]{0,62}$/u;
const PREVIEW_CHARACTERS = 80;

const previewCell = (value: unknown): string | number | null => {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return value;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > PREVIEW_CHARACTERS
    ? `${text.slice(0, PREVIEW_CHARACTERS - 1)}…`
    : text;
};

export const draftFailure = (
  code: string,
  message: string,
  suggestions: readonly string[],
) =>
  new RehearsalError({
    category: "configuration_invalid",
    code,
    message,
    refused: "Rehearsal wrote no file and removed the draft database.",
    suggestions: [...suggestions],
  });

export const draftPostgresqlDatabase = async ({
  loaded,
  migrations,
}: {
  loaded: Loaded;
  migrations: readonly MigrationFileEntry[];
}): Promise<PostgresqlDraftDatabase> => {
  const { config, paths, projectRoot } = loaded;
  const postgresql = config.postgresql!;
  const projectId = config.runtime.projectId;
  const signal = getOperationCancellationSignal();
  const docker = (
    args: readonly string[],
    options: Omit<
      Parameters<typeof runPostgresqlCommand>[2],
      "cwd" | "signal"
    > = {},
  ) =>
    runPostgresqlCommand("docker", args, {
      cwd: projectRoot,
      ...options,
      ...(signal ? { signal } : {}),
    });

  ensureConfiguredContainerRuntime({
    cwd: projectRoot,
    artifactDirectory: paths.artifactDirectory,
    projectId,
    policy: config.containerRuntime,
  });
  if (
    (
      await docker(["image", "inspect", postgresql.image], {
        allowFailure: true,
      })
    ).status !== 0
  )
    throw draftFailure(
      "BASELINE_DRAFT_IMAGE_UNAVAILABLE",
      `The configured local PostgreSQL image is unavailable: ${postgresql.image}.`,
      [
        `Pull it explicitly with docker pull ${postgresql.image}, review it, then run baseline draft again.`,
      ],
    );

  const containerName = `${projectId}-postgresql-draft-${randomBytes(4).toString("hex")}`;
  const psql = async (sql: string) =>
    (
      await docker(
        postgresqlPsqlArguments({
          containerName,
          database: postgresql.database,
          databaseUser: postgresql.user,
        }),
        { input: sql, purpose: "sql" },
      )
    ).stdout;
  try {
    assertPostgresqlStartupResult(
      await docker(
        [
          "run",
          "--detach",
          "--pull=never",
          "--name",
          containerName,
          "--label",
          `com.rehearsal-db.project=${projectId}`,
          "--label",
          "com.rehearsal-db.purpose=baseline-draft",
          "--env",
          `POSTGRES_PASSWORD=${randomBytes(24).toString("hex")}`,
          "--env",
          `POSTGRES_DB=${postgresql.database}`,
          "--env",
          `POSTGRES_USER=${postgresql.user}`,
          postgresql.image,
        ],
        { allowFailure: true, purpose: "startup" },
      ),
    );
    await waitUntilReady(docker, containerName, postgresql);

    if (paths.runtimePolicy)
      await psql(
        buildRuntimePrerequisiteSql(
          validateRuntimePolicy(
            JSON.parse(await readFile(paths.runtimePolicy, "utf8")),
          ),
        ),
      );
    for (const migration of migrations) {
      try {
        await runOwnedPostgresqlMigration({
          migration,
          directory: paths.migrationDirectory,
          migrationKind: "baseline",
          containerName,
          database: postgresql.database,
          databaseUser: postgresql.user,
          repositoryRoot: projectRoot,
        });
      } catch (error) {
        throw new RehearsalError({
          category: "migration_candidate_failure",
          code: "BASELINE_DRAFT_MIGRATION_FAILED",
          message: `Migration ${migration.filename} failed on a new, empty PostgreSQL database.`,
          expected:
            "every migration through --through runs on a new, empty database",
          actual: error instanceof Error ? error.message : "unknown failure",
          refused:
            "Rehearsal wrote no file and removed the draft database. SQL text and values are not shown.",
          suggestions: [
            `Fix ${migration.filename}, or choose an earlier --through. Then run baseline draft again.`,
          ],
        });
      }
    }

    return await draftTables({
      psql,
      schemaSql: POSTGRESQL_DRAFT_SCHEMA_SQL,
    });
  } finally {
    const removed = await docker(
      ["container", "rm", "--force", "--volumes", containerName],
      { allowFailure: true, purpose: "cleanup" },
    ).catch(() => undefined);
    if (removed?.status !== 0)
      console.warn(
        `Rehearsal could not confirm it removed the draft container ${containerName}. Check with docker ps --all --filter label=com.rehearsal-db.purpose=baseline-draft and remove it with docker rm --force --volumes ${containerName}.`,
      );
  }
};

/**
 * Describe the migrated tables, add synthetic rows and read every row back as an
 * NDJSON record. `psql` runs SQL on the draft database and returns its text output.
 */
export const draftTables = async ({
  psql,
  schemaSql,
}: {
  psql: (sql: string) => Promise<string>;
  schemaSql: string;
}): Promise<PostgresqlDraftDatabase> => {
  const described = parsePostgresqlDraftSchema((await psql(schemaSql)).trim());
  const all = described.length
    ? withSeededRows(
        described,
        (await psql(buildPostgresqlDraftCountSql(described))).trim(),
      )
    : described;
  const overfull = all.find(
    (table) => table.seededRows > POSTGRESQL_DRAFT_SEEDED_ROW_LIMIT,
  );
  if (overfull)
    throw draftFailure(
      "BASELINE_DRAFT_SEEDED_ROWS_LIMIT",
      `Your migrations insert more than ${POSTGRESQL_DRAFT_SEEDED_ROW_LIMIT.toLocaleString("en-US")} rows into ${tableKey(overfull)}, and the draft keeps every seeded row.`,
      [
        "Choose an earlier --through, or write the records for this baseline yourself.",
      ],
    );
  const named = (table: PostgresqlDraftSchemaTable) =>
    identifier.test(table.schema) &&
    identifier.test(table.name) &&
    table.columns.every((column) => identifier.test(column.name));
  const schema = all.filter(named);
  const skipped = all.filter((table) => !named(table)).map(tableKey);

  await psql(
    buildPostgresqlDraftInsertSql(schema, POSTGRESQL_DRAFT_ROWS_PER_TABLE),
  );
  const records = schema.length
    ? (await psql(buildPostgresqlDraftRecordsSql(schema)))
        .split("\n")
        .filter((line) => line.trim() !== "")
    : [];

  const byTable = new Map<string, Record<string, unknown>[]>();
  for (const line of records) {
    const record = JSON.parse(line) as {
      schema?: string;
      table: string;
      row: Record<string, unknown>;
    };
    const key = tableKey({
      schema: record.schema ?? "public",
      name: record.table,
    });
    byTable.set(key, [...(byTable.get(key) ?? []), record.row]);
  }
  return {
    schema,
    skipped,
    records,
    tables: schema.map((table) => {
      const rows = byTable.get(tableKey(table)) ?? [];
      const columns = table.columns
        .filter((column) => !column.generated)
        .map((column) => column.name);
      return {
        name: tableKey(table),
        columns,
        rowCount: rows.length,
        seeded: table.seededRows > 0,
        rows: rows
          .slice(0, POSTGRESQL_DRAFT_ROWS_PER_TABLE)
          .map((row) => columns.map((column) => previewCell(row[column]))),
      };
    }),
  };
};

/** The image's init restarts PostgreSQL once, so readiness needs three checks in a row. */
const waitUntilReady = async (
  docker: (
    args: readonly string[],
    options?: Omit<
      Parameters<typeof runPostgresqlCommand>[2],
      "cwd" | "signal"
    >,
  ) => ReturnType<typeof runPostgresqlCommand>,
  containerName: string,
  postgresql: { database: string; user: string },
) => {
  const until = Date.now() + 60_000;
  let ready = 0;
  while (Date.now() < until) {
    const probe = await docker(
      [
        "exec",
        containerName,
        "pg_isready",
        "--username",
        postgresql.user,
        "--dbname",
        postgresql.database,
      ],
      {
        allowFailure: true,
        timeoutMilliseconds: Math.min(5_000, Math.max(1, until - Date.now())),
      },
    );
    ready = probe.status === 0 ? ready + 1 : 0;
    if (ready === 3) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error("The draft PostgreSQL database did not become ready.");
};
