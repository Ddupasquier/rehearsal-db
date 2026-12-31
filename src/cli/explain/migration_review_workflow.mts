/** Preview-then-confirm flow for reviewing the pending migrations before they run. */
import { RehearsalError } from "../../shared/diagnostics.mjs";
import { ANTHROPIC_API_ORIGIN } from "./anthropic_messages.mjs";
import {
  EXPLANATION_API_KEY_VARIABLE,
  apiKeyFrom,
  sendConfirmedRequest,
  type SendExplanationRequest,
} from "./confirmed_request.mjs";
import { explanationModel } from "./failure_explanation.mjs";
import { readFailedMigrationSql } from "./failure_explanation_workflow.mjs";
import {
  MAXIMUM_REVIEWED_FILES,
  MAXIMUM_REVIEWED_SQL_BYTES,
  buildMigrationReviewRequest,
  type ReviewRefusal,
  type ReviewedMigration,
} from "./migration_review.mjs";

export const REVIEW_COMMAND = "rehearsal candidates review";

const REFUSALS: Readonly<Record<ReviewRefusal, string>> = {
  "no-candidates": "There are no pending migrations to review.",
  "too-many-files": `There are more than ${MAXIMUM_REVIEWED_FILES} pending migrations, which is more than Rehearsal sends for one review.`,
  "files-too-large": `The pending migrations are larger than ${MAXIMUM_REVIEWED_SQL_BYTES / 1024} KiB together, which is more than Rehearsal sends for one review.`,
  "file-unreadable":
    "A pending migration is missing, is not a regular file in its migration folder, or changed while it was being read. Run rehearsal candidates, then try again.",
};

export type MigrationReviewOutcome =
  | {
      readonly state: "unavailable";
      readonly reason: ReviewRefusal;
      readonly message: string;
    }
  | {
      readonly state: "preview";
      readonly candidateSha256: string;
      readonly destination: string;
      readonly model: string;
      readonly apiKeyPresent: boolean;
      readonly digest: string;
      readonly fileCount: number;
      readonly instructions: string;
      readonly text: string;
      readonly confirm: string;
    }
  | {
      readonly state: "reviewed";
      readonly candidateSha256: string;
      readonly digest: string;
      readonly model: string;
      readonly answeredBy: string;
      readonly inputTokens: number | null;
      readonly outputTokens: number | null;
      readonly review: string;
    };

const unavailable = (reason: ReviewRefusal): MigrationReviewOutcome => ({
  state: "unavailable",
  reason,
  message: REFUSALS[reason],
});

/** Reads every pending file, refusing one that is no longer the file `candidates` hashed. */
export const readPendingMigrations = async ({
  candidates,
  migrationDirectoryFor,
}: {
  readonly candidates: readonly {
    readonly target: string;
    readonly filename: string;
    readonly sha256: string;
  }[];
  readonly migrationDirectoryFor: (target: string) => string | null;
}): Promise<
  | { readonly migrations: readonly ReviewedMigration[] }
  | { readonly refusal: ReviewRefusal }
> => {
  if (candidates.length === 0) return { refusal: "no-candidates" };
  if (candidates.length > MAXIMUM_REVIEWED_FILES)
    return { refusal: "too-many-files" };
  const migrations: ReviewedMigration[] = [];
  let bytes = 0;
  for (const { target, filename, sha256 } of candidates) {
    const migrationDirectory = migrationDirectoryFor(target);
    if (migrationDirectory === null) return { refusal: "file-unreadable" };
    // Each file must still be the exact one the candidate inspection hashed.
    const sql = await readFailedMigrationSql({
      migrationDirectory,
      filename,
      sha256,
    });
    if (typeof sql !== "string")
      return {
        refusal:
          sql.refusal === "file-too-large"
            ? "files-too-large"
            : "file-unreadable",
      };
    bytes += Buffer.byteLength(sql);
    if (bytes > MAXIMUM_REVIEWED_SQL_BYTES)
      return { refusal: "files-too-large" };
    migrations.push({ target, filename, sql });
  }
  return { migrations };
};

export const reviewCandidateMigrations = async ({
  candidateSha256,
  candidates,
  migrationDirectoryFor,
  confirmation,
  environment = process.env,
  send,
}: {
  /** The digest `rehearsal candidates` reports for this exact pending set. */
  readonly candidateSha256: string;
  readonly candidates: readonly {
    readonly target: string;
    readonly filename: string;
    readonly sha256: string;
  }[];
  readonly migrationDirectoryFor: (target: string) => string | null;
  readonly confirmation: string | undefined;
  readonly environment?: NodeJS.ProcessEnv;
  readonly send?: SendExplanationRequest;
}): Promise<MigrationReviewOutcome> => {
  const read = await readPendingMigrations({
    candidates,
    migrationDirectoryFor,
  });
  if ("refusal" in read) return unavailable(read.refusal);
  const { migrations } = read;
  let model: string;
  try {
    model = explanationModel(environment);
  } catch (error) {
    throw new RehearsalError({
      category: "configuration_invalid",
      code: "REVIEW_MODEL_INVALID",
      message: (error as Error).message,
      refused: "Nothing was sent.",
      suggestions: ["Unset the variable to use the default model."],
    });
  }
  const request = buildMigrationReviewRequest({ migrations, model });
  if ("refusal" in request) return unavailable(request.refusal);
  if (!confirmation)
    return {
      state: "preview",
      candidateSha256,
      destination: ANTHROPIC_API_ORIGIN,
      model,
      apiKeyPresent: apiKeyFrom(environment).length > 0,
      digest: request.digest,
      fileCount: request.fileCount,
      instructions: request.system,
      text: request.text,
      confirm: `${REVIEW_COMMAND} --confirm-review=${request.digest}`,
    };
  const response = await sendConfirmedRequest({
    request,
    confirmation,
    environment,
    send,
    codePrefix: "REVIEW",
    command: REVIEW_COMMAND,
    subject: "Review",
    unaffected: "The pending migrations are unaffected.",
  });
  return {
    state: "reviewed",
    candidateSha256,
    digest: request.digest,
    model,
    answeredBy: response.model,
    inputTokens: response.inputTokens,
    outputTokens: response.outputTokens,
    review: response.text,
  };
};

export const renderMigrationReview = (
  outcome: MigrationReviewOutcome,
): string => {
  if (outcome.state === "unavailable") return outcome.message;
  if (outcome.state === "reviewed")
    return [
      outcome.review,
      "",
      `Reviewed by ${outcome.answeredBy}${
        outcome.inputTokens !== null && outcome.outputTokens !== null
          ? ` (${outcome.inputTokens} input and ${outcome.outputTokens} output tokens, billed to your key)`
          : ""
      }. These are suggestions to check against your real schema and table sizes; Rehearsal changed and blocked nothing.`,
    ].join("\n");
  return [
    "Nothing has been sent. Rehearsal can ask Claude to review these pending migrations for production risks by sending the text below, and only this text, to the Anthropic API with your own key.",
    "",
    `Destination: ${outcome.destination}/v1/messages`,
    `Model: ${outcome.model}`,
    `Key: ${EXPLANATION_API_KEY_VARIABLE} is ${outcome.apiKeyPresent ? "set" : "not set"}`,
    "",
    "--- instructions sent with the request ---",
    outcome.instructions,
    "--- text sent ---",
    outcome.text,
    "--- end ---",
    "",
    outcome.apiKeyPresent
      ? `To send exactly this: ${outcome.confirm}`
      : `To enable this, set ${EXPLANATION_API_KEY_VARIABLE} to your own Anthropic API key, then run: ${outcome.confirm}`,
  ].join("\n");
};
