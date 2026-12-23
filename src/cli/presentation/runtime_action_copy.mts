/** Target-aware follow-up guidance; never changes runtime actions or result schemas. */
import type { RuntimeAction } from "../runtime/runtime_stack_runner.mjs";
import type { RuntimePersistenceOutcome } from "../../runtime/lifecycle/persistence.mjs";
import type { StatusFollowup } from "../runtime/runtime_action_followup.mjs";

/** After a reset, the candidate migrations still waiting point to run first. */
const resetNextAction = (
  hasApplicationLaunch: boolean,
  waitingCandidates: number | undefined,
) => {
  if (!waitingCandidates)
    return hasApplicationLaunch
      ? "Next: run rehearsal open or rehearsal verify."
      : "Next: run rehearsal verify or inspect the local database; no application launch is configured.";
  const waiting =
    waitingCandidates === 1
      ? "1 candidate migration is waiting; run rehearsal run to rehearse it"
      : `${waitingCandidates} candidate migrations are waiting; run rehearsal run to rehearse them`;
  return hasApplicationLaunch
    ? `Next: ${waiting}, or rehearsal open or rehearsal verify.`
    : `Next: ${waiting}, or rehearsal verify. No application launch is configured.`;
};

const list = (items: readonly string[]): string =>
  items.length < 3
    ? items.join(" and ")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

/** After a failed run, the next step leads back to the file it stopped on. */
const statusNextAction = (followup: StatusFollowup | undefined): string => {
  const failed = followup?.failedMigration;
  if (!failed) return "Next: run rehearsal verify, reset, stop, or discard.";
  return failed.changed
    ? `Next: the last run stopped on ${failed.filename}, which has changed since. Run rehearsal run to rehearse your change, or rehearsal verify, reset, stop, or discard.`
    : `Next: fix ${failed.location}, then run rehearsal run again. Or run rehearsal verify, reset, stop, or discard.`;
};

/** Candidates the sandbox already holds are not waiting, though run rehearses them again. */
const statusDetail = (followup: StatusFollowup | undefined): string | null =>
  followup?.applied.length
    ? `Already applied to the current sandbox: ${list(followup.applied)}. rehearsal run restores the baseline and rehearses ${followup.applied.length === 1 ? "it" : "them"} again.`
    : null;

export const runtimeActionCopy = ({
  action,
  sqlite,
  hasApplicationLaunch,
  runtimeState,
  waitingCandidates,
  status,
}: {
  action: RuntimeAction;
  sqlite: boolean;
  hasApplicationLaunch: boolean;
  runtimeState: RuntimePersistenceOutcome<unknown>["runtimeState"] | undefined;
  /** Candidate migrations waiting after a reset; undefined when unknown. */
  waitingCandidates?: number | undefined;
  /** What `status` adds; undefined for other actions or when it cannot be read. */
  status?: StatusFollowup | undefined;
}) => ({
  lifecycleState: sqlite
    ? `SQLite file ${runtimeState === "running" ? "enabled" : runtimeState === "stopped" ? "paused" : "removed"}`
    : `runtime ${runtimeState}`,
  nextAction: {
    run:
      runtimeState === "removed"
        ? "The disposable runtime and its data were removed; the immutable baseline remains. Run rehearsal run to create a fresh runtime."
        : runtimeState === "stopped"
          ? sqlite
            ? `The SQLite sandbox file was paused with local changes preserved. Run rehearsal start${hasApplicationLaunch ? " or rehearsal open" : ""} to enable it again.`
            : `The runtime was stopped with its database and Storage changes preserved. Run rehearsal start${hasApplicationLaunch ? " or rehearsal open" : ""} to resume.`
          : hasApplicationLaunch
            ? "Next: run rehearsal open for hands-on testing, then rehearsal verify."
            : sqlite
              ? "The rehearsal command is complete; the SQLite sandbox file remains enabled. Next: run rehearsal verify or inspect the sandbox file. No application launch is configured."
              : "The rehearsal command is complete; the database remains running. Next: run rehearsal verify or inspect the local database. This database-only project has no application to open.",
    start: hasApplicationLaunch
      ? "Next: run rehearsal open for hands-on testing or rehearsal status."
      : sqlite
        ? "The SQLite sandbox file is enabled. Next: run rehearsal status or rehearsal verify; no application launch is configured."
        : "The database is running. Next: run rehearsal status or rehearsal verify; no application launch is configured.",
    migrate: "Next: run rehearsal verify to prove the current runtime.",
    reset: resetNextAction(hasApplicationLaunch, waitingCandidates),
    status: [statusDetail(status), statusNextAction(status)]
      .filter(Boolean)
      .join("\n\n"),
    stop: sqlite
      ? "The SQLite sandbox file is paused. Pausing does not close other applications' connections. Run rehearsal start to enable it again."
      : "Next: run rehearsal start when you want to resume.",
    discard:
      "The disposable runtime was removed; the immutable baseline remains.",
    verify: sqlite
      ? "Next: continue testing, reset to the baseline, or pause the SQLite sandbox file with rehearsal stop."
      : "Next: continue testing, reset to the baseline, or stop the runtime.",
  }[action],
});
