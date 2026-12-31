/** Preview-then-confirm flow for drafting proof checks for the pending migrations. */
import { RehearsalError } from "../../shared/diagnostics.mjs";
import { ANTHROPIC_API_ORIGIN } from "./anthropic_messages.mjs";
import {
  EXPLANATION_API_KEY_VARIABLE,
  apiKeyFrom,
  sendConfirmedRequest,
  type SendExplanationRequest,
} from "./confirmed_request.mjs";
import { explanationModel } from "./failure_explanation.mjs";
import {
  MAXIMUM_REVIEWED_FILES,
  MAXIMUM_REVIEWED_SQL_BYTES,
  type ReviewRefusal,
} from "./migration_review.mjs";
import { readPendingMigrations } from "./migration_review_workflow.mjs";
import {
  buildProofDraftRequest,
  type ProofDraftEngine,
  type ProofDraftMigration,
} from "./proof_draft.mjs";

export const PROOF_DRAFT_COMMAND = "rehearsal candidates proofs";

const REFUSALS: Readonly<Record<ReviewRefusal, string>> = {
  "no-candidates": "There are no pending migrations to draft proof checks for.",
  "too-many-files": `There are more than ${MAXIMUM_REVIEWED_FILES} pending migrations, which is more than Rehearsal sends for one draft.`,
  "files-too-large": `The pending migrations are larger than ${MAXIMUM_REVIEWED_SQL_BYTES / 1024} KiB together, which is more than Rehearsal sends for one draft.`,
  "file-unreadable":
    "A pending migration is missing, is not a regular file in its migration folder, or changed while it was being read. Run rehearsal candidates, then try again.",
};

export type ProofDraftOutcome =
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
      readonly state: "drafted";
      readonly candidateSha256: string;
      readonly digest: string;
      readonly model: string;
      readonly answeredBy: string;
      readonly inputTokens: number | null;
      readonly outputTokens: number | null;
      readonly draft: string;
    };

const unavailable = (reason: ReviewRefusal): ProofDraftOutcome => ({
  state: "unavailable",
  reason,
  message: REFUSALS[reason],
});

export const draftCandidateProofs = async ({
  candidateSha256,
  candidates,
  migrationDirectoryFor,
  engineFor,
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
  readonly engineFor: (target: string) => ProofDraftEngine | null;
  readonly confirmation: string | undefined;
  readonly environment?: NodeJS.ProcessEnv;
  readonly send?: SendExplanationRequest;
}): Promise<ProofDraftOutcome> => {
  const read = await readPendingMigrations({
    candidates,
    migrationDirectoryFor,
  });
  if ("refusal" in read) return unavailable(read.refusal);
  const migrations: ProofDraftMigration[] = [];
  for (const migration of read.migrations) {
    const engine = engineFor(migration.target);
    // Every target with a migration folder has an engine; this guards a config
    // that changed between the two lookups.
    if (engine === null) return unavailable("file-unreadable");
    migrations.push({ ...migration, engine });
  }
  let model: string;
  try {
    model = explanationModel(environment);
  } catch (error) {
    throw new RehearsalError({
      category: "configuration_invalid",
      code: "PROOFS_MODEL_INVALID",
      message: (error as Error).message,
      refused: "Nothing was sent.",
      suggestions: ["Unset the variable to use the default model."],
    });
  }
  const request = buildProofDraftRequest({ migrations, model });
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
      confirm: `${PROOF_DRAFT_COMMAND} --confirm-proofs=${request.digest}`,
    };
  const response = await sendConfirmedRequest({
    request,
    confirmation,
    environment,
    send,
    codePrefix: "PROOFS",
    command: PROOF_DRAFT_COMMAND,
    subject: "Proof draft",
    unaffected: "The pending migrations and the configuration are unaffected.",
  });
  return {
    state: "drafted",
    candidateSha256,
    digest: request.digest,
    model,
    answeredBy: response.model,
    inputTokens: response.inputTokens,
    outputTokens: response.outputTokens,
    draft: response.text,
  };
};

export const renderProofDraft = (outcome: ProofDraftOutcome): string => {
  if (outcome.state === "unavailable") return outcome.message;
  if (outcome.state === "drafted")
    return [
      outcome.draft,
      "",
      `Drafted by ${outcome.answeredBy}${
        outcome.inputTokens !== null && outcome.outputTokens !== null
          ? ` (${outcome.inputTokens} input and ${outcome.outputTokens} output tokens, billed to your key)`
          : ""
      }. Review and edit each check before you add it to your proof command; Rehearsal added nothing to your configuration and ran nothing.`,
    ].join("\n");
  return [
    "Nothing has been sent. Rehearsal can ask Claude to draft proof checks for these pending migrations by sending the text below, and only this text, to the Anthropic API with your own key.",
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
