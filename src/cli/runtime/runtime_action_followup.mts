/**
 * Read-only context for a runtime action's next step: the candidates still waiting after
 * a reset, and for `status` the candidates already applied to the current sandbox and
 * the file the last run stopped on.
 */
import type { RehearsalConfigPathOptions } from "../../project/configuration.mjs";
import type { RuntimeAction } from "./runtime_stack_runner.mjs";
import { readLatestRunResult } from "../results/run_result_storage.mjs";
import { failedMigrationLocation } from "../results/run_result.mjs";
import { topologyCandidateSummary } from "./runtime_planning.mjs";

export interface StatusFollowup {
  /** "file.sql", or "target: file.sql" when the project has several targets. */
  readonly applied: readonly string[];
  readonly failedMigration: Readonly<{
    /** "file.sql at line 3"; older results name only the file. */
    location: string;
    filename: string;
    /** The file's bytes differ from the ones the failed run applied. */
    changed: boolean;
  }> | null;
}

const inspectStatusFollowup = async (
  planOptions: RehearsalConfigPathOptions,
): Promise<StatusFollowup> => {
  const applied: { target: string; filename: string }[] = [];
  const current = new Map<string, string>();
  const summary = await topologyCandidateSummary(
    planOptions,
    (target, inspection) => {
      for (const { filename, sha256, status } of inspection.migrations) {
        current.set(`${target.name}\u0000${filename}`, sha256);
        if (status === "applied_to_current_runtime")
          applied.push({ target: target.name, filename });
      }
    },
  );
  const several = summary.targets.length > 1;
  const result = await readLatestRunResult(
    summary.topology.primary.paths.artifactDirectory,
  );
  const failed =
    result?.command === "run" && result.outcome === "failed"
      ? (result.failure?.migration ?? null)
      : null;
  const target =
    failed && "target" in failed ? failed.target : summary.targets[0]!.name;
  const sha256 = failed
    ? current.get(`${target}\u0000${failed.filename}`)
    : undefined;
  return {
    applied: applied.map(({ target: name, filename }) =>
      several ? `${name}: ${filename}` : filename,
    ),
    failedMigration: failed
      ? {
          location: failedMigrationLocation(failed),
          filename: failed.filename,
          changed: sha256 !== undefined && sha256 !== failed.sha256,
        }
      : null,
  };
};

export interface RuntimeActionFollowup {
  /** Candidate migrations waiting after a reset. */
  readonly waitingCandidates?: number;
  readonly status?: StatusFollowup;
}

export const readRuntimeActionFollowup = async (
  action: RuntimeAction,
  planOptions: RehearsalConfigPathOptions,
): Promise<RuntimeActionFollowup> =>
  action === "reset"
    ? {
        waitingCandidates: (await topologyCandidateSummary(planOptions))
          .candidateCount,
      }
    : action === "status"
      ? { status: await inspectStatusFollowup(planOptions) }
      : {};
