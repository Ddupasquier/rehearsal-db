/**
 * A migration file that was still running when its client time budget ended: the fixed
 * line a container target's manager prints, and what the CLI reads back from it. The
 * line names the phase, the engine and the budget, never the file's SQL. Stopping the
 * client does not prove the database stopped, so nothing here claims a rollback.
 */
export type MigrationTimeBudgetEngine = "PostgreSQL" | "MySQL" | "MariaDB";

export interface MigrationTimeBudgetStop {
  readonly kind: "baseline" | "candidate";
  readonly engine: MigrationTimeBudgetEngine;
  /** The budget the file ran past, in whole seconds. */
  readonly seconds: number;
}

const MAXIMUM_SECONDS = 86_400;

/** A budget in whole seconds, rounded up so a short one never reads as zero. */
export const migrationTimeBudgetSeconds = (budgetMilliseconds: number) => {
  const seconds = Math.ceil(budgetMilliseconds / 1000);
  if (
    !Number.isSafeInteger(seconds) ||
    seconds < 1 ||
    seconds > MAXIMUM_SECONDS
  )
    throw new Error("Invalid migration time budget.");
  return seconds;
};

export const renderMigrationTimeBudgetStop = ({
  kind,
  engine,
  budgetMilliseconds,
}: {
  kind: MigrationTimeBudgetStop["kind"];
  engine: MigrationTimeBudgetEngine;
  budgetMilliseconds: number;
}): string =>
  `The ${kind === "candidate" ? "confirmed candidate" : "baseline"} ${engine} migration ran past its ${migrationTimeBudgetSeconds(budgetMilliseconds)}-second budget and was stopped. SQL and provider output are withheld.`;

/** Parse only Rehearsal's fixed line, never another mention of a budget. */
export const readMigrationTimeBudgetStop = (
  output: string,
): MigrationTimeBudgetStop | undefined => {
  if (Buffer.byteLength(output) > 128 * 1024) return undefined;
  const match = output.match(
    /^(?:[\t ]*Error:[\t ]*)?The (confirmed candidate|baseline) (PostgreSQL|MySQL|MariaDB) migration ran past its ([1-9][0-9]{0,4})-second budget and was stopped\. SQL and provider output are withheld\.[\t ]*$/mu,
  );
  if (!match) return undefined;
  const seconds = Number(match[3]);
  if (seconds > MAXIMUM_SECONDS) return undefined;
  return {
    kind: match[1] === "baseline" ? "baseline" : "candidate",
    engine: match[2] as MigrationTimeBudgetEngine,
    seconds,
  };
};

/** What a failure's context says about the budget; closed, like the line it comes from. */
export interface MigrationTimeout {
  readonly schemaVersion: 1;
  readonly budgetSeconds: number;
}

export const parseMigrationTimeout = (value: unknown): MigrationTimeout => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid migration timeout.");
  const record = value as Record<string, unknown>;
  if (
    Object.keys(record).sort().join(",") !== "budgetSeconds,schemaVersion" ||
    record.schemaVersion !== 1 ||
    !Number.isSafeInteger(record.budgetSeconds) ||
    (record.budgetSeconds as number) < 1 ||
    (record.budgetSeconds as number) > MAXIMUM_SECONDS
  )
    throw new Error("Invalid migration timeout.");
  return { schemaVersion: 1, budgetSeconds: record.budgetSeconds as number };
};
