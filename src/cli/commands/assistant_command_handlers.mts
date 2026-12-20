/** Opt-in commands that ask Claude about a failure or the pending migrations. */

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
import { readDatabaseError } from "../results/database_error.mjs";
import { readLatestRunResult } from "../results/run_result_storage.mjs";
import { topologyCandidateSummary } from "../runtime/runtime_commands.mjs";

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
  ];
