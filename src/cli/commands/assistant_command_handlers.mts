/** Opt-in commands that ask Claude about a failure, doctor findings or the pending migrations, or for draft proof checks. */

import { inspectDetectedProject } from "../../project/discovery/project_detection.mjs";
import { collectRehearsalSupportReport } from "../../project/support_report.mjs";
import { loadRuntimeTopology } from "../../runtime/lifecycle/topology.mjs";
import { exactCommands, renderedCommand } from "../command_contract.mjs";
import type { CommandDefinition } from "../command_contract.mjs";
import {
  explainLatestFailure,
  renderFailureExplanation,
} from "../explain/failure_explanation_workflow.mjs";
import {
  renderMigrationReview,
  reviewCandidateMigrations,
} from "../explain/migration_review_workflow.mjs";
import {
  draftCandidateProofs,
  renderProofDraft,
} from "../explain/proof_draft_workflow.mjs";
import {
  explainReadiness,
  renameEnvironments,
  renderReadinessExplanation,
} from "../explain/readiness_explanation_workflow.mjs";
import { readDatabaseError } from "../results/database_error.mjs";
import { readLatestRunResult } from "../results/run_result_storage.mjs";
import { topologyCandidateSummary } from "../runtime/runtime_commands.mjs";
import { runRuntimeStackDoctor } from "../runtime/runtime_planning.mjs";

type PlanOptions = Parameters<typeof runRuntimeStackDoctor>[0];

/** What doctor found, with the detected tools; environments are renamed before use. */
const readinessFacts = async (planOptions: PlanOptions) => {
  const doctor = await runRuntimeStackDoctor(planOptions);
  // The support report's own system and tool-version probes, on this doctor run.
  const { rehearsalVersion, system, tools } =
    await collectRehearsalSupportReport(planOptions, {
      runDoctor: async () => doctor,
    });
  const packageManager = await inspectDetectedProject({
    projectRoot: planOptions.projectRoot ?? process.cwd(),
  }).then(
    (detected) => detected.packageManager,
    () => null,
  );
  const environments = await loadRuntimeTopology(planOptions).then(
    (topology) =>
      topology.targets.map(({ name, config }) => ({
        name,
        database: config.runtime.target,
        migrationTool:
          config.postgresql?.migrationTool?.kind ??
          config.mysql?.migrationTool?.kind ??
          (config.postgresql?.migrationFormat
            ? `${config.postgresql.migrationFormat.kind === "flyway" ? "Flyway" : config.postgresql.migrationFormat.kind} SQL files`
            : config.sqlite?.migrationFormat
              ? `${({ dbmate: "dbmate", flyway: "Flyway", d1: "D1", drizzle: "Drizzle", prisma: "Prisma Migrate" } as const)[config.sqlite.migrationFormat.kind]} SQL files`
              : "SQL files"),
      })),
    () => [],
  );
  return {
    rehearsalVersion,
    system,
    tools,
    packageManager,
    state: doctor.state,
    ...renameEnvironments({
      checks: doctor.checks.map((check) => ({
        id: check.id,
        label: check.label,
        status: check.status,
        ...(typeof check.detail === "string" ? { detail: check.detail } : {}),
        ...(typeof check.remediation === "string"
          ? { remediation: check.remediation }
          : {}),
      })),
      environments,
    }),
  };
};

export const createAssistantCommandHandlers =
  (): readonly CommandDefinition[] => [
    exactCommands(
      "run-result-explanation",
      ["result explain"],
      async ({ planOptions, flags }) => {
        const topology = await loadRuntimeTopology(planOptions);
        const artifactDirectory = topology.primary.paths.artifactDirectory;
        const data = await explainLatestFailure({
          result: await readLatestRunResult(artifactDirectory),
          databaseErrorFor: (resultId) =>
            readDatabaseError(artifactDirectory, resultId),
          migrationDirectoryFor: (name) =>
            topology.targets.find((target) => target.name === name)?.paths
              .migrationDirectory ?? null,
          confirmation: flags.explainConfirmation,
        });
        return renderedCommand({
          data,
          render: () => renderFailureExplanation(data),
        });
      },
    ),
    exactCommands(
      "doctor-explanation",
      ["doctor explain"],
      async ({ planOptions, flags }) => {
        const data = await explainReadiness({
          facts: await readinessFacts(planOptions),
          confirmation: flags.explainConfirmation,
        });
        return renderedCommand({
          data,
          render: () => renderReadinessExplanation(data),
        });
      },
    ),
    exactCommands(
      "candidates-review",
      ["candidates review"],
      async ({ planOptions, flags }) => {
        const summary = await topologyCandidateSummary(planOptions);
        const data = await reviewCandidateMigrations({
          candidateSha256: summary.candidateSha256,
          candidates: summary.candidates,
          migrationDirectoryFor: (name) =>
            summary.topology.targets.find((target) => target.name === name)
              ?.paths.migrationDirectory ?? null,
          confirmation: flags.reviewConfirmation,
        });
        return renderedCommand({
          data,
          render: () => renderMigrationReview(data),
        });
      },
    ),
    exactCommands(
      "candidates-proofs",
      ["candidates proofs"],
      async ({ planOptions, flags }) => {
        const summary = await topologyCandidateSummary(planOptions);
        const targetNamed = (name: string) =>
          summary.topology.targets.find((target) => target.name === name);
        const data = await draftCandidateProofs({
          candidateSha256: summary.candidateSha256,
          candidates: summary.candidates,
          migrationDirectoryFor: (name) =>
            targetNamed(name)?.paths.migrationDirectory ?? null,
          engineFor: (name) => targetNamed(name)?.config.runtime.target ?? null,
          confirmation: flags.proofsConfirmation,
        });
        return renderedCommand({
          data,
          render: () => renderProofDraft(data),
        });
      },
    ),
  ];
