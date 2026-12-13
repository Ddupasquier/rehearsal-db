/** PostgreSQL execution for the distinct Prisma 8 compiled app-space protocol. */
import { resolve, join } from "node:path";
import type { loadRehearsalConfig } from "../../project/configuration.mjs";
import type { BaselineManifest } from "../../baseline/artifact.mjs";
import {
  normalizePrisma8Ledger,
  verifyPrisma8Ledger,
} from "../../baseline/producers/prisma8_ledger.mjs";
import { readConfiguredPrisma8Source } from "../../runtime/migrations/native/prisma8_source.mjs";
import {
  isPrisma8MigrationFile,
  type AnyMigrationFileEntry,
} from "../../runtime/migrations/migration_identity.mjs";
import {
  type NativeMigrationBinding,
  parseNativeMigrationBinding,
} from "../../runtime/migrations/native/native_migration_contract.mjs";
import {
  assertBaselineMigrationHistory,
  createCandidateMigrationReceipt,
} from "../../runtime/recovery/restore.mjs";
import { deployPrisma8Migrations } from "../native/prisma8_migration_process.mjs";
import type { NativeMigrationPhase } from "../native/native_migration_process.mjs";
import { PostgresqlTransportError } from "./postgresql_process.mjs";
type Loaded = Awaited<ReturnType<typeof loadRehearsalConfig>>;
/** One JSON document holding the Prisma 8 marker and ledger rows, in ledger order. */
export const PRISMA8_LEDGER_SQL = `select json_build_object('marker', (select row_to_json(m) from (select space,core_hash,profile_hash,invariants,meta from prisma_contract.marker order by space limit 2) m), 'ledger', (select coalesce(json_agg(l), '[]'::json) from (select space,migration_name,migration_hash,origin_core_hash,destination_core_hash from prisma_contract.ledger order by id limit 10001) l))::text;`;
export const createPrisma8PostgresqlMigrationRuntime = ({
  loaded,
  runSql,
  assertOwnedTarget,
  assertExpectedBaseline,
}: {
  loaded: Loaded;
  runSql: (sql: string) => string | Promise<string>;
  assertOwnedTarget: () => string | Promise<string>;
  assertExpectedBaseline: (baseline: BaselineManifest) => Promise<void>;
}) => {
  const tool = loaded.config.postgresql?.migrationTool;
  if (tool?.kind !== "prisma8")
    throw new Error("Prisma 8 configuration is required.");
  const readLedger = async () => {
    await assertOwnedTarget();
    try {
      return normalizePrisma8Ledger(
        JSON.parse(await runSql(PRISMA8_LEDGER_SQL)),
      );
    } catch (error) {
      if (error instanceof PostgresqlTransportError) throw error;
      throw new Error(
        "Prisma 8 runtime marker or ledger is unavailable or malformed; provider output is withheld.",
      );
    }
  };
  const plan = async (baseline: BaselineManifest) => {
    const source = await readConfiguredPrisma8Source(loaded);
    return {
      currentFiles: source.entries,
      nativeMigrations: source.binding,
      ...createCandidateMigrationReceipt({
        baselineManifest: baseline,
        currentFiles: source.entries,
        nativeMigrations: source.binding,
      }),
    };
  };
  const verifyLedger = async ({
    currentFiles,
    baseline,
  }: {
    currentFiles: readonly AnyMigrationFileEntry[];
    baseline: BaselineManifest;
  }) => {
    const binding = parseNativeMigrationBinding(baseline.nativeMigrations);
    if (binding.kind !== "prisma8")
      throw new Error("Prisma 8 baseline binding is required.");
    const entries = currentFiles.map((entry) => {
      if (!isPrisma8MigrationFile(entry))
        throw new Error("Prisma 8 native graph identity is required.");
      return entry;
    });
    const result = verifyPrisma8Ledger({
      value: await readLedger(),
      entries,
      profileHash: binding.profileHash,
    });
    const count = Object.keys(baseline.migrations).length;
    if (result.ledger.length < count)
      throw new Error(
        "Prisma 8 runtime ledger is missing the baseline prefix.",
      );
    return {
      ledger: result.ledger,
      appliedCandidateCount: result.ledger.length - count,
    };
  };
  const deploy = async (
    phase: NativeMigrationPhase,
    baseline: BaselineManifest,
    directory: string,
    contractFile: string,
    databaseUrl: string,
    source: Awaited<ReturnType<typeof readConfiguredPrisma8Source>>,
  ) =>
    deployPrisma8Migrations({
      phase,
      projectRoot: loaded.projectRoot,
      tool,
      directory,
      contractFile,
      runtimeWorkdir: loaded.paths.runtimeWorkdir,
      entries: source.entries,
      binding: source.binding,
      databaseUrl,
      assertOwnedTarget,
      assertExpectedBaseline: () => assertExpectedBaseline(baseline),
    });
  return {
    plan,
    prepareMutation: async (
      baseline: BaselineManifest,
      confirm?: (receipt: Awaited<ReturnType<typeof plan>>) => void,
    ) => {
      const receipt = await plan(baseline);
      confirm?.(receipt);
      return receipt;
    },
    readLedger,
    verifyLedger,
    initialize: async () => {},
    validateHistory: async (baseline: BaselineManifest) => {
      const source = await readConfiguredPrisma8Source(loaded);
      assertBaselineMigrationHistory({
        baselineManifest: baseline,
        currentFiles: source.entries,
        nativeMigrations: source.binding,
      });
    },
    restore: async (
      baseline: BaselineManifest,
      directory: string,
      databaseUrl: string,
    ) => {
      const contractFile = join(directory, "contract.json");
      const source = await readConfiguredPrisma8Source(loaded, {
        directory,
        contractFile,
      });
      assertBaselineMigrationHistory({
        baselineManifest: baseline,
        currentFiles: source.entries,
        nativeMigrations: source.binding,
      });
      await deploy(
        "baseline",
        baseline,
        directory,
        contractFile,
        databaseUrl,
        source,
      );
      const checked = await verifyLedger({
        baseline,
        currentFiles: source.entries,
      });
      if (checked.ledger.length !== source.entries.length)
        throw new Error(
          "Prisma 8 baseline replay did not reach the reviewed graph head.",
        );
    },
    apply: async (
      baseline: BaselineManifest,
      receipt: {
        readonly currentFiles: readonly AnyMigrationFileEntry[];
        readonly nativeMigrations: NativeMigrationBinding | null;
        readonly candidateSha256: string;
      },
      databaseUrl: string,
    ) => {
      await verifyLedger({ baseline, currentFiles: receipt.currentFiles });
      const source = await readConfiguredPrisma8Source(loaded);
      if (
        JSON.stringify(source.entries) !==
          JSON.stringify(receipt.currentFiles) ||
        JSON.stringify(source.binding) !==
          JSON.stringify(receipt.nativeMigrations)
      )
        throw new Error("Prisma 8 source changed after migration approval.");
      await deploy(
        "candidate",
        baseline,
        loaded.paths.migrationDirectory,
        resolve(loaded.projectRoot, tool.contractFile),
        databaseUrl,
        source,
      );
      const checked = await verifyLedger({
        baseline,
        currentFiles: source.entries,
      });
      if (checked.ledger.length !== source.entries.length)
        throw new Error(
          "Prisma 8 candidate replay did not reach the reviewed graph head.",
        );
    },
  };
};
