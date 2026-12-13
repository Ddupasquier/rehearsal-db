/** The terminal confirmation shown before candidate migrations are applied. */

/** A migration after the baseline, with the status `candidates` reports for it. */
export interface ConfirmationMigration {
  readonly target: string;
  readonly filename: string;
  readonly status: string;
}

/**
 * The files a command applies, its counted heading, the lines that list them and the
 * question. `run` restores the baseline and then applies every file after it, so it
 * also lists files already applied to the current sandbox; other commands list only
 * the candidates.
 */
export const candidateConfirmationCopy = ({
  command,
  migrations,
  targetCount,
  candidateSha256,
}: {
  command: string;
  /** Every migration after the baseline, in the order they are applied. */
  migrations: readonly ConfirmationMigration[];
  targetCount: number;
  candidateSha256: string;
}) => {
  const applied = migrations.filter(
    ({ status }) =>
      status === "candidate" ||
      (command === "run" && status === "applied_to_current_runtime"),
  );
  const reapplied = applied.filter(
    ({ status }) => status === "applied_to_current_runtime",
  ).length;
  const count = applied.length;
  return {
    heading: `${count} candidate migration${count === 1 ? "" : "s"}`,
    lines: [
      ...applied.map((migration) =>
        targetCount > 1
          ? `  → ${migration.target}: ${migration.filename}`
          : `  → ${migration.filename}`,
      ),
      ...(reapplied
        ? [
            "",
            reapplied === count
              ? `${count === 1 ? "It is" : "They are"} already applied to the current sandbox; run restores the baseline and applies ${count === 1 ? "it" : "them"} again.`
              : `${reapplied} of them ${reapplied === 1 ? "is" : "are"} already applied to the current sandbox; run restores the baseline and applies ${reapplied === 1 ? "it" : "them"} again.`,
          ]
        : []),
      "",
      `Candidate set: ${candidateSha256.slice(0, 12)}`,
      "",
      `Rehearsal will apply only this exact set to ${targetCount === 1 ? "the disposable local runtime" : "the isolated local runtime stack"}.`,
    ],
    question: `Apply exactly ${count === 1 ? "this migration" : "these migrations"}?`,
  };
};
