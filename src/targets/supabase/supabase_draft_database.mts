/**
 * The Supabase `baseline draft` database: a throwaway local Supabase stack under its
 * own project ID. The Supabase CLI applies the project's migrations through the chosen
 * one, so the ledger holds exactly the statements the CLI recorded. The draft then adds
 * synthetic rows to the project's own tables, reads them back as NDJSON records and
 * always removes the stack. It never connects to a hosted or linked project.
 */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { applySupabaseAuthenticationProviders } from "../../identity/provider_configuration.mjs";
import type { loadRehearsalConfig } from "../../project/configuration.mjs";
import { runtimeDockerEnvironment } from "../../runtime/engines/local_docker_context.mjs";
import { readRehearsalServiceEnvironment } from "../../runtime/lifecycle/service_environment.mjs";
import {
  diagnoseMigrationFailure,
  renderMigrationFailureDiagnostic,
} from "../../runtime/migrations/migration_failure.mjs";
import type { MigrationFileEntry } from "../../runtime/migrations/migration_history.mjs";
import { ensureArtifactDirectory } from "../../shared/artifact_directory.mjs";
import {
  getOperationCancellationSignal,
  throwIfOperationCancelled,
} from "../../shared/cancellation.mjs";
import { RehearsalError } from "../../shared/diagnostics.mjs";
import { runOwnedProcess } from "../../shared/owned_process.mjs";
import { createCleanProcessEnvironment } from "../../shared/process_environment.mjs";
import {
  draftTables,
  type PostgresqlDraftDatabase,
} from "../postgresql/postgresql_draft_database.mjs";
import {
  SUPABASE_MANAGED_SCHEMAS,
  postgresqlDraftSchemaSql,
} from "../postgresql/postgresql_draft_rows.mjs";
import {
  postgresqlPsqlArguments,
  runPostgresqlCommand,
} from "../postgresql/postgresql_process.mjs";
import {
  ensureConfiguredContainerRuntime,
  removeLocalSupabaseProjectResources,
  runLocalCommand,
  startLocalSupabase,
} from "./supabase_environment.mjs";
import { recordRuntime } from "../../runtime/resources/runtime_record.mjs";

type Loaded = Awaited<ReturnType<typeof loadRehearsalConfig>>;

export interface SupabaseDraftLedgerEntry {
  readonly version: string;
  readonly name: string;
  /** The statements the Supabase CLI recorded for this migration. */
  readonly statements: readonly string[];
}
export interface SupabaseDraftDatabase extends PostgresqlDraftDatabase {
  readonly ledger: readonly SupabaseDraftLedgerEntry[];
}

const PROJECT_ID = /^[a-z0-9][a-z0-9-]{1,62}$/u;
const PROJECT_ID_LINE =
  /^(\s*project_id\s*=\s*)(["'])[a-z0-9][a-z0-9-]{1,62}\2(\s*(?:#.*)?)$/gmu;

/** The draft stack's own project ID, so it never shares containers with the runtime. */
export const supabaseDraftProjectId = (projectId: string) => {
  const id = `${projectId.slice(0, 57)}-draft`;
  if (!PROJECT_ID.test(id))
    throw new Error("The Supabase draft project ID is not a safe identifier.");
  return id;
};

/** The project's Rehearsal Supabase config with its project ID replaced. */
export const supabaseDraftConfig = (source: string, draftId: string) => {
  const matches = [...source.matchAll(PROJECT_ID_LINE)];
  if (matches.length !== 1)
    throw new RehearsalError({
      category: "configuration_invalid",
      code: "BASELINE_DRAFT_SUPABASE_CONFIG",
      message:
        "The Rehearsal Supabase config needs exactly one project_id line for a draft.",
      refused: "Rehearsal did not start a draft stack or write a file.",
      suggestions: [
        "Run rehearsal setup to review the generated Supabase config, then run baseline draft again.",
      ],
    });
  return source.replace(
    PROJECT_ID_LINE,
    (_line, prefix: string, quote: string, suffix: string) =>
      `${prefix}${quote}${draftId}${quote}${suffix}`,
  );
};

/** Parse `supabase_migrations.schema_migrations` as the draft ledger. */
export const parseSupabaseDraftLedger = (
  text: string,
): SupabaseDraftLedgerEntry[] => {
  const parsed = JSON.parse(text) as unknown;
  if (
    !Array.isArray(parsed) ||
    !parsed.every(
      (entry) =>
        typeof entry === "object" &&
        entry !== null &&
        typeof entry.version === "string" &&
        typeof entry.name === "string" &&
        Array.isArray(entry.statements) &&
        entry.statements.every(
          (statement: unknown) => typeof statement === "string",
        ),
    )
  )
    throw new Error(
      "The draft stack's migration history has an unexpected form.",
    );
  return parsed.map(({ version, name, statements }) => ({
    version,
    name,
    statements: [...statements],
  }));
};

const LEDGER_SQL = `select coalesce(json_agg(json_build_object(
  'version', version, 'name', name, 'statements', coalesce(statements, '{}')
) order by version), '[]'::json)::text
from supabase_migrations.schema_migrations;`;

/**
 * Three synthetic Auth users, so columns that reference auth.users(id) get values.
 * Restore creates an Auth user for each referenced ID, the same way it does for any
 * Supabase baseline. If this Auth version needs other columns, those columns stay empty.
 */
export const SUPABASE_DRAFT_AUTH_USERS_SQL = `do $rehearsal_draft$ begin
  insert into auth.users (instance_id, id, aud, role, email, confirmation_token,
    recovery_token, email_change_token_new, email_change, email_change_token_current,
    phone_change, phone_change_token, reauthentication_token, raw_app_meta_data,
    raw_user_meta_data, is_sso_user, is_anonymous, created_at, updated_at)
  select '00000000-0000-0000-0000-000000000000'::uuid,
    ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
    'authenticated', 'authenticated', 'user' || n || '@example.test',
    '', '', '', '', '', '', '', '',
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb,
    false, false, timestamptz '2026-01-01 00:00:00+00', timestamptz '2026-01-01 00:00:00+00'
  from generate_series(1, 3) n;
exception when others then null;
end $rehearsal_draft$;`;

export const draftSupabaseDatabase = async ({
  loaded,
  migrations,
}: {
  loaded: Loaded;
  migrations: readonly MigrationFileEntry[];
}): Promise<SupabaseDraftDatabase> => {
  const { config, paths, projectRoot } = loaded;
  const supabase = config.supabase!;
  const projectId = config.runtime.projectId;
  const draftId = supabaseDraftProjectId(projectId);
  const signal = getOperationCancellationSignal();
  const configSource = supabaseDraftConfig(
    applySupabaseAuthenticationProviders({
      source: await readFile(paths.rehearsalConfig!, "utf8"),
      authentication: supabase.authentication ?? null,
      apiPort:
        config.runtime.ports.api ??
        (() => {
          throw new Error("The Supabase runtime requires runtime.ports.api.");
        })(),
    }),
    draftId,
  );
  const environment = await readRehearsalServiceEnvironment({
    path: paths.serviceEnvironment,
    keys: supabase.serviceEnvironmentVariables,
    blockedKeys: config.safety.blockedEnvironmentVariables,
  });

  ensureConfiguredContainerRuntime({
    cwd: projectRoot,
    artifactDirectory: paths.artifactDirectory,
    projectId,
    policy: config.containerRuntime,
  });
  // The draft stack uses the runtime's ports, so the runtime must not be running.
  if (
    runLocalCommand(
      "docker",
      [
        "ps",
        "--filter",
        `label=com.supabase.cli.project=${projectId}`,
        "--format",
        "{{.ID}}",
      ],
      { capture: true, cwd: projectRoot },
    ).trim()
  )
    throw new RehearsalError({
      category: "configuration_invalid",
      code: "BASELINE_DRAFT_RUNTIME_RUNNING",
      message:
        "This project's Rehearsal runtime is running, and the draft stack needs its ports.",
      refused: "Rehearsal did not start a draft stack or write a file.",
      suggestions: ["Run rehearsal stop, then run baseline draft again."],
    });
  ensureArtifactDirectory(paths.artifactDirectory);
  const workdirPath = join(
    paths.artifactDirectory,
    `draft-${randomBytes(4).toString("hex")}`,
  );
  const workdir = relative(projectRoot, workdirPath);
  const migrationFolder = join(workdirPath, "supabase", "migrations");
  let attempted = false;
  try {
    await mkdir(migrationFolder, { recursive: true, mode: 0o700 });
    await writeFile(
      join(workdirPath, "supabase", "config.toml"),
      configSource,
      {
        mode: 0o600,
      },
    );
    await recordRuntime({
      target: "supabase",
      runtimeId: draftId,
      projectRoot,
      configPath: loaded.configPath,
    });
    attempted = true;
    startLocalSupabase({
      cwd: projectRoot,
      workdir,
      serviceProfile: supabase.serviceProfile ?? "application",
      environment,
      applyMigrations: false,
      containerRuntime: config.containerRuntime,
      projectId: draftId,
    });
    for (const migration of migrations)
      await writeFile(
        join(migrationFolder, migration.filename),
        await readFile(join(paths.migrationDirectory, migration.filename)),
        { mode: 0o600 },
      );
    await applyDraftMigrations({
      projectRoot,
      workdir,
      environment,
      through: migrations.at(-1)!.filename,
      ...(signal ? { signal } : {}),
    });

    const containerName = `supabase_db_${draftId}`;
    const psql = async (sql: string) =>
      (
        await runPostgresqlCommand(
          "docker",
          postgresqlPsqlArguments({
            containerName,
            database: "postgres",
            databaseUser: "postgres",
          }),
          {
            cwd: projectRoot,
            input: sql,
            purpose: "sql",
            ...(signal ? { signal } : {}),
          },
        )
      ).stdout;
    const ledger = parseSupabaseDraftLedger((await psql(LEDGER_SQL)).trim());
    await psql(SUPABASE_DRAFT_AUTH_USERS_SQL);
    const tables = await draftTables({
      psql,
      schemaSql: postgresqlDraftSchemaSql(SUPABASE_MANAGED_SCHEMAS),
    });
    return { ...tables, ledger };
  } finally {
    if (attempted)
      removeDraftStack({ projectRoot, workdir, draftId, environment });
    await rm(workdirPath, { recursive: true, force: true });
  }
};

/** `supabase migration up` on the draft stack; SQL and provider output are withheld. */
const applyDraftMigrations = async ({
  projectRoot,
  workdir,
  environment,
  through,
  signal,
}: {
  projectRoot: string;
  workdir: string;
  environment: Record<string, string>;
  through: string;
  signal?: AbortSignal;
}) => {
  const result = await runOwnedProcess({
    command: "supabase",
    args: ["migration", "up", "--local", "--workdir", workdir],
    cwd: projectRoot,
    env: createCleanProcessEnvironment({
      overrides: { ...environment, ...runtimeDockerEnvironment() },
    }),
    stdin: "ignore",
    ...(signal ? { signal } : {}),
  });
  throwIfOperationCancelled();
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new RehearsalError({
      category: "migration_candidate_failure",
      code: "BASELINE_DRAFT_MIGRATION_FAILED",
      message: `A migration through ${through} failed on a new, empty local Supabase stack.`,
      expected:
        "every migration through --through runs on a new, empty local Supabase stack",
      actual: renderMigrationFailureDiagnostic(
        diagnoseMigrationFailure({
          provider: "supabase",
          stderr: result.stderr,
        }),
      ),
      refused:
        "Rehearsal wrote no file and removed the draft stack. SQL text and values are not shown.",
      suggestions: [
        "Fix the failing migration, or choose an earlier --through. Then run baseline draft again.",
      ],
    });
};

/** Stop the draft stack without a backup; fall back to removing its labelled resources. */
const removeDraftStack = ({
  projectRoot,
  workdir,
  draftId,
  environment,
}: {
  projectRoot: string;
  workdir: string;
  draftId: string;
  environment: Record<string, string>;
}) => {
  try {
    runLocalCommand("supabase", ["stop", "--no-backup", "--workdir", workdir], {
      capture: true,
      cwd: projectRoot,
      environment,
    });
  } catch {
    // The labelled removal below proves what remains.
  }
  try {
    removeLocalSupabaseProjectResources({
      cwd: projectRoot,
      projectId: draftId,
    });
  } catch {
    console.warn(
      `Rehearsal could not confirm it removed the draft Supabase stack ${draftId}. Check with docker ps --all --filter label=com.supabase.cli.project=${draftId}, then remove its containers, volumes and network.`,
    );
  }
};
