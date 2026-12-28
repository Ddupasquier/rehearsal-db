import {
  describeMigrationCutoff,
  isolatedCutoffLabel,
} from "../../runtime/migrations/migration_identity.mjs";
/** Project setup, baseline creation, privacy-key, and cleanup command handlers. */

import { relative } from "node:path";
import { createSyntheticBaselineFromFiles } from "../../baseline/builder.mjs";
import { inspectBaselineInputFiles } from "../../baseline/preparation.mjs";
import { createPrivacyKey } from "../../baseline/privacy_engine.mjs";
import { ensureArtifactDirectory } from "../../shared/artifact_directory.mjs";
import { formatCount } from "../../shared/human_output.mjs";
import { runRehearsalInit } from "./init_command.mjs";
import { loadPreparationContext } from "./source_commands.mjs";
import { renderCleanup } from "../presentation/cleanup_rendering.mjs";
import { renderBaselineDraft } from "../presentation/baseline_draft_rendering.mjs";
import { explainSqliteDraftFailure } from "../runtime/sqlite_failure.mjs";
import {
  renderBaselinePreparation,
  renderInit,
  renderSetup,
} from "../presentation/renderers.mjs";
import { exactCommands, renderedCommand } from "../command_contract.mjs";
import type { CommandDefinition } from "../command_contract.mjs";
import type { createProjectCommands } from "./project_commands.mjs";
import { loadRehearsalConfig } from "../../project/configuration.mjs";
import { RehearsalError } from "../../shared/diagnostics.mjs";
import {
  isMysqlFamilyTarget,
  runtimeTargetLabel,
} from "../../targets/target.mjs";

type ProjectCommands = ReturnType<typeof createProjectCommands>;

export const createProjectCommandHandlers = ({
  projectRoot,
  runSetup,
  runBaselinePreparation,
  runCleanup,
}: {
  projectRoot: string;
  runSetup: ProjectCommands["runSetup"];
  runBaselinePreparation: ProjectCommands["runBaselinePreparation"];
  runCleanup: ProjectCommands["runCleanup"];
}): readonly CommandDefinition[] => [
  exactCommands("setup", ["setup"], async ({ flags, planOptions, state }) => {
    const data = await runSetup({ flags, planOptions, session: state });
    return renderedCommand({
      data,
      render: () => renderSetup(data as Parameters<typeof renderSetup>[0]),
    });
  }),
  exactCommands("init", ["init"], async ({ flags }) => {
    const data = await runRehearsalInit({ projectRoot, flags });
    return renderedCommand({
      data,
      render: (result) =>
        renderInit(result as Parameters<typeof renderInit>[0]),
    });
  }),
  exactCommands(
    "baseline-prepare",
    ["baseline prepare"],
    async ({ flags, planOptions, state }) => {
      const data = await runBaselinePreparation({
        flags,
        planOptions,
        session: state,
      });
      return renderedCommand({
        data,
        render: (result) => renderBaselinePreparation(result, flags),
      });
    },
  ),
  exactCommands(
    "baseline-draft",
    ["baseline draft"],
    async ({ flags, planOptions }) => {
      if (!flags.throughMigration)
        throw new RehearsalError({
          category: "configuration_invalid",
          code: "BASELINE_DRAFT_THROUGH_REQUIRED",
          message:
            "baseline draft requires --through=<migration>, the last migration the baseline already includes.",
          refused: "Rehearsal did not run a migration or write a file.",
          suggestions: [
            "Pass the migration as its file name or 14-digit version, for example --through=20260101000000.",
          ],
        });
      const loaded = await loadRehearsalConfig(planOptions);
      if (isMysqlFamilyTarget(loaded.config.runtime.target))
        throw new RehearsalError({
          category: "configuration_invalid",
          code: "BASELINE_DRAFT_TARGET_UNSUPPORTED",
          message: `baseline draft doesn't support the ${runtimeTargetLabel(loaded.config.runtime.target)} target yet.`,
          refused: "Rehearsal did not start a database or write a file.",
          suggestions: [
            "Write the sample rows and the migration ledger yourself, then run rehearsal baseline create --records=<rows.ndjson> --ledger=<ledger.json>.",
          ],
        });
      if (loaded.config.runtime.target !== "sqlite") {
        const { draftPostgresqlBaseline } =
          await import("../../baseline/producers/postgresql_draft.mjs");
        const data = await draftPostgresqlBaseline(loaded, {
          through: flags.throughMigration,
          write: flags.write,
        });
        return renderedCommand({
          data,
          render: () => renderBaselineDraft(data),
        });
      }
      const { draftSqliteBaseline } =
        await import("../../baseline/producers/sqlite_draft.mjs");
      const data = await draftSqliteBaseline(loaded, {
        through: flags.throughMigration,
        write: flags.write,
      }).catch((error: unknown) => {
        throw explainSqliteDraftFailure(error);
      });
      return renderedCommand({
        data,
        render: () => renderBaselineDraft(data),
      });
    },
  ),
  exactCommands(
    "baseline-create",
    ["baseline create"],
    async ({ flags, planOptions }) => {
      if (!flags.recordsPath || !flags.ledgerPath) {
        throw new Error(
          "baseline create requires --records and --ledger input paths.",
        );
      }
      const loaded = await loadRehearsalConfig(planOptions);
      if (loaded.config.runtime.target === "sqlite") {
        const { createSqliteBaseline } =
          await import("../../baseline/producers/sqlite_baseline.mjs");
        const manifest = await createSqliteBaseline(loaded, {
          recordsPath: flags.recordsPath,
          ledgerPath: flags.ledgerPath,
        });
        const { databaseIdentity: _privateIdentity, ...data } = manifest;
        return renderedCommand({
          data,
          render: (value) =>
            `Activated private SQLite baseline ${value.generationId}: ${formatCount(value.rowCount, "row")}, ${formatCount(value.tableCount, "table")}. Review rehearsal candidates, then use the exact confirmation for reset or run.`,
        });
      }
      const baselineInput = {
        ...planOptions,
        recordsPath: flags.recordsPath,
        ledgerPath: flags.ledgerPath,
        ...(flags.assetsPath === undefined
          ? {}
          : { assetsPath: flags.assetsPath }),
      };
      await inspectBaselineInputFiles(baselineInput);
      const data = await createSyntheticBaselineFromFiles(baselineInput);
      return renderedCommand({
        data,
        render: (baseline) =>
          [
            `Activated synthetic baseline ${baseline.generationId}: ${formatCount(baseline.rowCount, "row")} across ${formatCount(baseline.tableCount, "table")}; ${formatCount(baseline.migrationCount, "migration")} through ${describeMigrationCutoff(baseline.migrationCutoff)}.`,
            ...("historicalFileChecksums" in baseline
              ? [
                  `${isolatedCutoffLabel(baseline.migrationCutoff)} historical applied-file checksums are unavailable; this baseline locks the reviewed current code, not proof of the bytes originally applied.`,
                ]
              : []),
            "",
            flags.guided
              ? "Next: choose Run a rehearsal when you are ready."
              : "Next: run rehearsal doctor to check readiness.",
          ].join("\n"),
      });
    },
  ),
  exactCommands(
    "privacy-key",
    ["privacy key"],
    async ({ flags, planOptions }) => {
      const { loaded } = await loadPreparationContext(planOptions);
      if (!loaded.paths.privacyKey) {
        throw new Error("No config.preparation.privacyKey is configured.");
      }
      const privacyKeyPath = loaded.paths.privacyKey;
      if (flags.write) ensureArtifactDirectory(loaded.paths.artifactDirectory);
      const data = flags.write
        ? {
            mode: "written" as const,
            path: relative(loaded.projectRoot, privacyKeyPath),
            ...(await createPrivacyKey(privacyKeyPath)),
          }
        : {
            mode: "preview" as const,
            path: relative(loaded.projectRoot, privacyKeyPath),
          };
      return renderedCommand({
        data,
        render: (result) =>
          result.mode === "preview"
            ? `PRIVACY KEY — PREVIEW\n\nWould create ${result.path} with owner-only permissions.\nNothing was written. Rerun with --write after reviewing the path.`
            : `Created owner-only privacy key at ${result.path}.\nFingerprint: ${result.fingerprint}\nThe key is excluded from source control and must not be shared.`,
      });
    },
  ),
  exactCommands(
    "cleanup",
    ["cleanup"],
    async ({ flags, planOptions, state }) => {
      const data = await runCleanup({ flags, planOptions, session: state });
      return renderedCommand({
        data,
        render: () =>
          renderCleanup(data as Parameters<typeof renderCleanup>[0]),
      });
    },
  ),
];
