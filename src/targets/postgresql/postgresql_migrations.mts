import { createPrisma8PostgresqlMigrationRuntime } from "./postgresql_prisma8_migrations.mjs";
import {
  withKnexRestrictedRole,
  currentKnexSqlCredentials,
  currentKnexSqlSignal,
} from "../native/knex/knex_restricted_role.mjs";
import { runKnexRestrictedSql } from "../native/knex/knex_restricted_sql.mjs";
import type { KnexSqlPhase } from "../native/knex/knex_role_receipt.mjs";
import {
  runKnexAdminSql,
  confirmKnexContainer,
} from "../native/knex/knex_admin_sql.mjs";
import { inspectKnexWorkerEngine } from "../native/knex/knex_worker_engine.mjs";
import {
  isIsolatedMigrationTool,
  isolatedToolProfile,
} from "../../runtime/migrations/native/isolated_migration_tools.mjs";
import { deployIsolatedMigrations } from "../native/knex/knex_migration_process.mjs";
import { withKnexMigrationPhase } from "../native/knex/knex_migration_phase.mjs";
import {
  drizzleMigrationFiles,
  drizzleNativeEntries,
  isDrizzleMigrationFile,
  isIsolatedMigrationFile,
  isNativeMigrationFile,
  type AnyMigrationFileEntry,
} from "../../runtime/migrations/migration_identity.mjs";
import {
  readDrizzleMigrationInventory,
  verifyDrizzleMigrationLedger,
  normalizeDrizzleMigrationLedger,
} from "../../runtime/migrations/native/drizzle/drizzle_history.mjs";
import { inspectDrizzleToolchain } from "../../runtime/migrations/native/drizzle/drizzle_toolchain.mjs";
import { deployDrizzleMigrations } from "../native/drizzle_migration_process.mjs";
/** PostgreSQL migration ownership: existing SQL ledger or explicitly selected native producer. */
import { pathToFileURL } from "node:url";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { loadRehearsalConfig } from "../../project/configuration.mjs";
import type { BaselineManifest } from "../../baseline/artifact.mjs";
import {
  readMigrationFileInventory,
  type MigrationFileEntry,
} from "../../runtime/migrations/migration_history.mjs";
import {
  assertConfiguredCandidatesFinish,
  readConfiguredMigrationSource,
} from "../../runtime/migrations/native/native_migration_source.mjs";
import { parseNativeMigrationBinding } from "../../runtime/migrations/native/native_migration_contract.mjs";
import {
  normalizePrismaMigrationLedger,
  readPrismaMigrationInventory,
} from "../../runtime/migrations/native/prisma/prisma_history.mjs";
import {
  createCandidateMigrationReceipt,
  assertBaselineMigrationHistory,
} from "../../runtime/recovery/restore.mjs";
import {
  runOwnedPostgresqlMigration,
  PostgresqlTransportError,
} from "./postgresql_process.mjs";
import { deployPrismaMigrations } from "../native/prisma_migration_process.mjs";
import { DBMATE_HISTORY_TABLE_SQL } from "../../runtime/migrations/formats/dbmate_format.mjs";
import {
  GOLANG_MIGRATE_HISTORY_SQL,
  GOLANG_MIGRATE_HISTORY_TABLE_SQL,
  golangMigrateHistoryRow,
} from "../../runtime/migrations/formats/golang_migrate_format.mjs";
import {
  FLYWAY_HISTORY_SQL,
  FLYWAY_HISTORY_TABLE_SQL,
  flywayHistoryRows,
} from "../../runtime/migrations/formats/flyway_format.mjs";
import { migrationFileNaming } from "../../runtime/migrations/formats/migration_file_naming.mjs";
import { inspectPrismaToolchain } from "../../runtime/migrations/native/prisma/prisma_toolchain.mjs";

type Loaded = Awaited<ReturnType<typeof loadRehearsalConfig>>;
const quote = (x: string) => `'${x.replaceAll("'", "''")}'`;
/** dbmate's own history, in the table it reads from the current schema. */
const DBMATE_HISTORY_SQL =
  "select coalesce(string_agg(version, ',' order by version), '') from schema_migrations;";

export const createPostgresqlMigrationRuntime = ({
  loaded,
  runSql,
  assertOwnedTarget,
  assertExpectedBaseline,
  containerName,
  database,
  databaseUser,
}: {
  loaded: Loaded;
  runSql: (sql: string) => string | Promise<string>;
  assertOwnedTarget: () => string | Promise<string>;
  assertExpectedBaseline: (baseline: BaselineManifest) => Promise<void>;
  containerName: string;
  database: string;
  databaseUser: string;
}) => {
  const tool = loaded.config.postgresql?.migrationTool;
  const format = loaded.config.postgresql?.migrationFormat;
  const historyTableSql =
    format?.kind === "dbmate"
      ? DBMATE_HISTORY_TABLE_SQL
      : format?.kind === "golang-migrate"
        ? GOLANG_MIGRATE_HISTORY_TABLE_SQL
        : format?.kind === "flyway"
          ? FLYWAY_HISTORY_TABLE_SQL
          : null;
  const retainFailure = async (
    baseline: BaselineManifest,
    receipt: { candidateSha256: string; nativeMigrations?: unknown },
  ): Promise<void> => {
    await writeFile(
      join(loaded.paths.runtimeWorkdir, "native-migration-failure.json"),
      `${JSON.stringify({ schemaVersion: 1, state: "failed_or_interrupted", baselineGenerationId: baseline.generationId, candidateSha256: receipt.candidateSha256, migrationTool: receipt.nativeMigrations, recovery: "retained-volume-review-required" })}\n`,
      { mode: 0o600, flag: "wx" },
    );
  };
  if (tool?.kind === "prisma8")
    return {
      ...createPrisma8PostgresqlMigrationRuntime({
        loaded,
        runSql,
        assertOwnedTarget,
        assertExpectedBaseline,
      }),
      // Restricted phases are Knex-only; other tools run the work directly.
      withRestrictedPhase: async <T,>(
        _phase: KnexSqlPhase,
        work: () => Promise<T> | T,
        _generationId?: string,
      ): Promise<T> => work(),
      knexOwnedTarget: (): string => {
        throw new Error("Knex target ownership is unavailable for Prisma 8.");
      },
      retainFailure,
    };
  // Knex and TypeORM migrations are project code that runs only in the isolated worker.
  const isolated = isIsolatedMigrationTool(tool)
    ? { tool, profile: isolatedToolProfile(tool.kind) }
    : null;
  const isolatedLabel = isolated?.profile.label ?? "Knex";
  // Each isolated phase re-verifies the full owned binding asynchronously. Its
  // synchronous SQL then checks that exact container id is still running; an
  // id cannot be reused, and its image, mounts, ports and labels are fixed.
  let knexTargetId: string | undefined;
  const verifyKnexTarget = async () => {
    knexTargetId = undefined;
    knexTargetId = await assertOwnedTarget();
    return knexTargetId;
  };
  const knexOwnedTarget = (): string => {
    if (!knexTargetId)
      throw new Error(
        `${isolatedLabel} target ownership is unverified; no SQL was dispatched.`,
      );
    confirmKnexContainer({
      cwd: loaded.projectRoot,
      containerId: knexTargetId,
    });
    return knexTargetId;
  };
  const runKnexSql = (sql: string) =>
    runKnexAdminSql({
      cwd: loaded.projectRoot,
      containerId: knexOwnedTarget(),
      database,
      user: databaseUser,
      sql,
    });
  const withRestrictedPhase = async <T,>(
    phase: KnexSqlPhase,
    work: () => Promise<T> | T,
    generationId?: string,
  ): Promise<T> =>
    isolated
      ? withKnexRestrictedRole({
          projectId: loaded.config.runtime.projectId,
          database,
          runtimeWorkdir: loaded.paths.runtimeWorkdir,
          runSql: runKnexSql,
          assertOwnedTarget: knexOwnedTarget,
          verifyTarget: verifyKnexTarget,
          phase,
          ...(generationId ? { generationId } : {}),
          ...(phase === "application"
            ? {
                authenticateApplication: (
                  credentials: Parameters<
                    typeof runKnexRestrictedSql
                  >[0]["credentials"],
                ) => {
                  if (
                    runKnexRestrictedSql({
                      cwd: loaded.projectRoot,
                      credentials,
                      assertOwnedTarget: knexOwnedTarget,
                      sql: "select session_user;",
                    }).trim() !== credentials.user
                  )
                    throw new Error(
                      `Restricted ${isolatedLabel} application authentication could not be verified.`,
                    );
                },
              }
            : {}),
          work: async () => work(),
        })
      : work();
  const readIsolatedLedger = async () => {
    if (!isolated)
      throw new Error("The isolated migration ledger needs Knex or TypeORM.");
    await verifyKnexTarget();
    let rows: unknown;
    try {
      rows = isolated.profile.ledgerRows(
        runKnexRestrictedSql({
          cwd: loaded.projectRoot,
          credentials: currentKnexSqlCredentials(),
          assertOwnedTarget: knexOwnedTarget,
          sql: isolated.profile.ledgerSql,
        }),
      );
    } catch {
      throw new Error(
        `${isolatedLabel} native runtime ledger is unavailable; provider output is withheld.`,
      );
    }
    return isolated.profile.normalizeLedger(rows);
  };
  const readDrizzleLedger = async () => {
    await assertOwnedTarget();
    let rows: unknown;
    try {
      rows = JSON.parse(
        await runSql(
          `select coalesce(json_agg(history), '[]'::json)::text from (select id, hash, created_at from drizzle.__drizzle_migrations order by created_at, id limit 10001) history;`,
        ),
      );
    } catch (error) {
      if (error instanceof PostgresqlTransportError) throw error;
      throw new Error(
        "Native Drizzle runtime ledger output is invalid; provider output is withheld.",
      );
    }
    return normalizeDrizzleMigrationLedger(rows);
  };
  const readLedger = async () => {
    if (tool) {
      await assertOwnedTarget();
      const rows = JSON.parse(
        await runSql(`select coalesce(json_agg(history), '[]'::json)::text from (
select migration_name, checksum, finished_at::text, rolled_back_at::text
from public._prisma_migrations order by migration_name limit 10001
) history;`),
      );
      return normalizePrismaMigrationLedger(rows).map((row) => ({
        version: row.migration_name.slice(0, 14),
        name: row.migration_name.slice(15),
        fileSha256: row.checksum,
      }));
    }
    return (
      await runSql(`select version || E'\\t' || name || E'\\t' || file_sha256
from rehearsal_internal.schema_migrations order by version;`)
    )
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [version, name, fileSha256] = line.split("\t");
        return { version, name, fileSha256 };
      });
  };
  const verifyLedger = async ({
    currentFiles,
    baseline,
  }: {
    currentFiles: readonly AnyMigrationFileEntry[];
    baseline: BaselineManifest;
  }) => {
    if (isolated) {
      const entries = currentFiles.map((entry) => {
        if (
          !isIsolatedMigrationFile(entry) ||
          entry.nativeIdentity.kind !== isolated.tool.kind
        )
          throw new Error(`${isolatedLabel} native names are required.`);
        return entry;
      });
      const ledger = isolated.profile.verifyLedger({
        rows: await readIsolatedLedger(),
        entries,
      });
      const baselineCount = Object.keys(baseline.migrations).length;
      if (ledger.length < baselineCount)
        throw new Error(
          `${isolatedLabel} runtime ledger is missing its baseline prefix.`,
        );
      return { ledger, appliedCandidateCount: ledger.length - baselineCount };
    }
    if (tool?.kind === "drizzle") {
      const ledger = verifyDrizzleMigrationLedger({
        rows: await readDrizzleLedger(),
        entries: drizzleNativeEntries(currentFiles),
      });
      const baselineCount = Object.keys(baseline.migrations).length;
      if (ledger.length < baselineCount)
        throw new Error(
          "Drizzle runtime ledger is missing the baseline prefix.",
        );
      return { ledger, appliedCandidateCount: ledger.length - baselineCount };
    }
    const ledger = await readLedger();
    const baselineCount = Object.keys(baseline.migrations).length;
    if (ledger.length < baselineCount || ledger.length > currentFiles.length)
      throw new Error(
        "The PostgreSQL runtime migration ledger has an unexpected length.",
      );
    for (let i = 0; i < ledger.length; i++) {
      const applied = ledger[i]!,
        source = currentFiles[i]!;
      if (
        isNativeMigrationFile(source) ||
        applied.version !== source.version ||
        applied.name !== source.name ||
        applied.fileSha256 !== source.fileSha256
      )
        throw new Error(
          "The PostgreSQL runtime migration ledger differs from the reviewed native/SQL history.",
        );
    }
    // The loop above proved each row's version equals its reviewed file's.
    const versions = ledger.map((row) => row.version!);
    if (
      format?.kind === "dbmate" &&
      (await runSql(DBMATE_HISTORY_SQL)).trim() !== versions.join(",")
    )
      throw new Error(
        "dbmate's schema_migrations table differs from the migrations Rehearsal applied.",
      );
    if (
      format?.kind === "golang-migrate" &&
      (await runSql(GOLANG_MIGRATE_HISTORY_SQL)).trim() !==
        golangMigrateHistoryRow(versions)
    )
      throw new Error(
        "golang-migrate's schema_migrations row differs from the last migration Rehearsal applied.",
      );
    if (format?.kind === "flyway") {
      // Flyway validates each applied row's script and checksum against its file.
      const applied = await Promise.all(
        ledger.map(async (row, index) => {
          const { filename } = currentFiles[index]!;
          return {
            version: row.version!,
            filename,
            text: await readFile(
              join(loaded.paths.migrationDirectory, filename),
              "utf8",
            ),
          };
        }),
      );
      if (
        (await runSql(FLYWAY_HISTORY_SQL)).trim() !== flywayHistoryRows(applied)
      )
        throw new Error(
          "Flyway's flyway_schema_history table differs from the migrations Rehearsal applied.",
        );
    }
    return { ledger, appliedCandidateCount: ledger.length - baselineCount };
  };
  const plan = async (baseline: BaselineManifest) => {
    const source = await readConfiguredMigrationSource(loaded);
    const receipt = createCandidateMigrationReceipt({
      baselineManifest: baseline,
      currentFiles: source.entries,
      nativeMigrations: source.binding,
    });
    await assertConfiguredCandidatesFinish(loaded, receipt.candidates);
    return {
      currentFiles: source.entries,
      nativeMigrations: source.binding,
      ...receipt,
    };
  };
  const applySql = async (
    migration: MigrationFileEntry,
    directory: string,
    kind: "baseline" | "candidate",
  ) => {
    await runOwnedPostgresqlMigration({
      containerName,
      database,
      databaseUser,
      repositoryRoot: loaded.projectRoot,
      migration,
      directory,
      migrationKind: kind,
      ...(format
        ? { migrationFormat: { kind: format.kind, recordHistory: true } }
        : {}),
    });
    await runSql(`insert into rehearsal_internal.schema_migrations (version, name, file_sha256)
values (${quote(migration.version)}, ${quote(migration.name)}, ${quote(migration.fileSha256)});`);
  };
  return {
    withRestrictedPhase,
    assertOwnedTarget,
    knexOwnedTarget,
    plan,
    retainFailure,
    prepareMutation: async (
      baseline: BaselineManifest,
      confirm?: (receipt: Awaited<ReturnType<typeof plan>>) => void,
    ) => {
      const receipt = await plan(baseline);
      if (isolated)
        inspectKnexWorkerEngine({
          cwd: loaded.projectRoot,
          projectId: loaded.config.runtime.projectId,
          runtimeWorkdir: loaded.paths.runtimeWorkdir,
        });
      confirm?.(receipt);
      return receipt;
    },
    validateHistory: async (baseline: BaselineManifest) => {
      if (!tool) return;
      if (isolated) {
        const inventory = await isolated.profile.readInventory(
          pathToFileURL(`${loaded.paths.migrationDirectory}/`),
        );
        const producer = parseNativeMigrationBinding(baseline.nativeMigrations);
        if (producer.kind !== isolated.tool.kind)
          throw new Error(`${isolatedLabel} baseline is required.`);
        assertBaselineMigrationHistory({
          baselineManifest: baseline,
          currentFiles: inventory.entries,
          nativeMigrations: {
            ...producer,
            bundleSha256: inventory.bundleSha256,
            codeFiles: inventory.files,
          },
        });
        return;
      }
      if (tool.kind === "drizzle") {
        const inventory = await readDrizzleMigrationInventory(
          pathToFileURL(`${loaded.paths.migrationDirectory}/`),
        );
        assertBaselineMigrationHistory({
          baselineManifest: baseline,
          currentFiles: drizzleMigrationFiles(inventory.entries),
          nativeMigrations: parseNativeMigrationBinding({
            ...inventory.binding,
            driver: "pg",
            driverVersion: "8.23.1",
            toolchainSha256: "0".repeat(64),
          }),
        });
        return;
      }
      const inventory = await readPrismaMigrationInventory(
        pathToFileURL(`${loaded.paths.migrationDirectory}/`),
      );
      assertBaselineMigrationHistory({
        baselineManifest: baseline,
        currentFiles: inventory.entries,
        nativeMigrations: inventory.binding,
      });
    },
    readLedger: isolated
      ? readIsolatedLedger
      : tool?.kind === "drizzle"
        ? readDrizzleLedger
        : readLedger,
    verifyLedger,
    initialize: async () => {
      if (!tool)
        await runSql(`create schema if not exists rehearsal_internal;
create table if not exists rehearsal_internal.schema_migrations (
version text primary key, name text not null,
file_sha256 text not null check (file_sha256 ~ '^[a-f0-9]{64}$'),
applied_at timestamptz not null default now());${historyTableSql ? `\n${historyTableSql}` : ""}`);
    },
    restore: async (
      baseline: BaselineManifest,
      directory: string,
      databaseUrl: string,
      beforeReplay?: () => Promise<void>,
    ) => {
      if (isolated && currentKnexSqlSignal())
        throw new Error(
          `${isolatedLabel} reset schema restore requires an independent phase boundary; no preparation or replay was attempted.`,
        );
      if (isolated) {
        const producer = parseNativeMigrationBinding(baseline.nativeMigrations);
        if (producer.kind !== isolated.tool.kind)
          throw new Error(`${isolatedLabel} baseline binding is required.`);
        const toolchain = await isolated.profile.inspectToolchain({
          projectRoot: loaded.projectRoot,
          tool: isolated.tool,
        });
        const inventory = await isolated.profile.readInventory(
          pathToFileURL(`${directory}/`),
        );
        // The replay's failure is named once its worker role is cleaned up.
        await withKnexMigrationPhase("baseline", () =>
          withRestrictedPhase("worker", async () => {
            await beforeReplay?.();
            await deployIsolatedMigrations({
              projectRoot: loaded.projectRoot,
              tool: isolated.tool,
              directory,
              runtimeWorkdir: loaded.paths.runtimeWorkdir,
              projectId: loaded.config.runtime.projectId,
              entries: inventory.entries,
              binding: { ...producer, toolchainSha256: toolchain.sha256 },
              databaseUrl,
              runSql: runKnexSql,
              assertOwnedTarget: knexOwnedTarget,
              assertExpectedBaseline: () => assertExpectedBaseline(baseline),
            });
          }),
        );
        await withRestrictedPhase("verify", () =>
          verifyLedger({ currentFiles: inventory.entries, baseline }),
        );
      } else if (tool?.kind === "drizzle") {
        const producer = parseNativeMigrationBinding(baseline.nativeMigrations);
        if (producer.kind !== "drizzle")
          throw new Error("Drizzle baseline binding is required.");
        const toolchain = await inspectDrizzleToolchain({
          projectRoot: loaded.projectRoot,
          tool,
        });
        const inventory = await readDrizzleMigrationInventory(
          pathToFileURL(`${directory}/`),
        );
        await deployDrizzleMigrations({
          phase: "baseline",
          projectRoot: loaded.projectRoot,
          tool,
          directory,
          runtimeWorkdir: loaded.paths.runtimeWorkdir,
          entries: drizzleMigrationFiles(inventory.entries),
          binding: { ...producer, toolchainSha256: toolchain.sha256 },
          databaseUrl,
          assertOwnedTarget,
          assertExpectedBaseline: () => assertExpectedBaseline(baseline),
        });
        await verifyLedger({
          currentFiles: drizzleMigrationFiles(inventory.entries),
          baseline,
        });
      } else if (tool) {
        const producer = parseNativeMigrationBinding(baseline.nativeMigrations);
        const toolchain = await inspectPrismaToolchain({
          projectRoot: loaded.projectRoot,
          packageDirectory: tool.packageDirectory,
        });
        const binding = { ...producer, toolchainSha256: toolchain.sha256 };
        const inventory = await readPrismaMigrationInventory(
          pathToFileURL(`${directory}/`),
        );
        await deployPrismaMigrations({
          phase: "baseline",
          projectRoot: loaded.projectRoot,
          packageDirectory: tool.packageDirectory,
          directory,
          runtimeWorkdir: loaded.paths.runtimeWorkdir,
          entries: inventory.entries,
          binding,
          databaseUrl,
          assertOwnedTarget,
          assertExpectedBaseline: () => assertExpectedBaseline(baseline),
        });
        await verifyLedger({ currentFiles: inventory.entries, baseline });
      } else {
        for (const migration of await readMigrationFileInventory(
          pathToFileURL(`${directory}/`),
          { naming: migrationFileNaming(format) },
        ))
          await applySql(migration, directory, "baseline");
      }
    },
    apply: async (
      baseline: BaselineManifest,
      receipt: Awaited<ReturnType<typeof plan>>,
      databaseUrl: string,
    ) => {
      const before = await withRestrictedPhase("verify", () =>
        verifyLedger({
          currentFiles: receipt.currentFiles,
          baseline,
        }),
      );
      if (isolated) {
        const entries = receipt.currentFiles.map((entry) => {
          if (
            !isIsolatedMigrationFile(entry) ||
            entry.nativeIdentity.kind !== isolated.tool.kind
          )
            throw new Error(`${isolatedLabel} native names are required.`);
          return entry;
        });
        await verifyKnexTarget();
        // The deploy holds its own worker role here.
        await withKnexMigrationPhase("candidate", () =>
          deployIsolatedMigrations({
            projectRoot: loaded.projectRoot,
            tool: isolated.tool,
            directory: loaded.paths.migrationDirectory,
            runtimeWorkdir: loaded.paths.runtimeWorkdir,
            projectId: loaded.config.runtime.projectId,
            entries,
            binding: parseNativeMigrationBinding(receipt.nativeMigrations),
            databaseUrl,
            runSql: runKnexSql,
            assertOwnedTarget: knexOwnedTarget,
            assertExpectedBaseline: () => assertExpectedBaseline(baseline),
          }),
        );
      } else if (tool?.kind === "drizzle") {
        const entries = receipt.currentFiles.map((entry) => {
          if (!isDrizzleMigrationFile(entry))
            throw new Error("Native Drizzle identity missing.");
          return entry;
        });
        await deployDrizzleMigrations({
          phase: "candidate",
          projectRoot: loaded.projectRoot,
          tool,
          directory: loaded.paths.migrationDirectory,
          runtimeWorkdir: loaded.paths.runtimeWorkdir,
          entries,
          binding: parseNativeMigrationBinding(receipt.nativeMigrations),
          databaseUrl,
          assertOwnedTarget,
          assertExpectedBaseline: () => assertExpectedBaseline(baseline),
        });
      } else if (tool) {
        await deployPrismaMigrations({
          phase: "candidate",
          projectRoot: loaded.projectRoot,
          packageDirectory: tool.packageDirectory,
          directory: loaded.paths.migrationDirectory,
          runtimeWorkdir: loaded.paths.runtimeWorkdir,
          entries: receipt.currentFiles.map((entry) => {
            if (isNativeMigrationFile(entry))
              throw new Error("Prisma requires timestamped native entries.");
            return entry;
          }),
          binding: parseNativeMigrationBinding(receipt.nativeMigrations),
          databaseUrl,
          assertOwnedTarget,
          assertExpectedBaseline: () => assertExpectedBaseline(baseline),
        });
      } else {
        for (const migration of receipt.candidates.slice(
          before.appliedCandidateCount,
        ))
          if (isNativeMigrationFile(migration))
            throw new Error("SQL execution cannot consume Drizzle identities.");
          else
            await applySql(
              migration,
              loaded.paths.migrationDirectory,
              "candidate",
            );
      }
    },
  };
};
