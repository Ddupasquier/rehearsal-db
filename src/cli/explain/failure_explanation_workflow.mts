/**
 * Preview-then-confirm flow for explaining the last failed run. Nothing leaves the
 * machine unless the caller repeats the digest of the exact text shown in the preview.
 */
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { RehearsalError } from "../../shared/diagnostics.mjs";
import type { RunResult } from "../results/run_result.mjs";
import { ANTHROPIC_API_ORIGIN } from "./anthropic_messages.mjs";
import {
  EXPLANATION_API_KEY_VARIABLE,
  apiKeyFrom,
  sendConfirmedRequest,
  type SendExplanationRequest,
} from "./confirmed_request.mjs";
import {
  MAXIMUM_EXPLAINED_SQL_BYTES,
  buildFailureExplanationRequest,
  buildStoppedRunExplanationRequest,
  explainableMigration,
  explanationModel,
  type ExplanationRefusal,
} from "./failure_explanation.mjs";

export const EXPLAIN_COMMAND = "rehearsal result explain";

const REFUSALS: Readonly<Record<ExplanationRefusal, string>> = {
  "no-result":
    "There is no saved result yet. Run rehearsal run, then ask again after a failure.",
  "not-failed":
    "The last saved result did not fail, so there is nothing to explain.",
  "no-failed-migration":
    "The last failure did not stop on a migration file Rehearsal can name, so there is no SQL to explain.",
  "file-missing":
    "The failed migration file is no longer in the migration folder as a regular file.",
  "file-changed":
    "The failed migration file has changed since the run. Run rehearsal run again so the explanation matches the file.",
  "file-too-large": `The failed migration file is larger than ${MAXIMUM_EXPLAINED_SQL_BYTES / 1024} KiB, which is more than Rehearsal sends for an explanation.`,
};

export type FailureExplanationOutcome =
  | {
      readonly state: "unavailable";
      readonly reason: ExplanationRefusal;
      readonly message: string;
    }
  | {
      readonly state: "preview";
      readonly resultId: string;
      readonly destination: string;
      readonly model: string;
      readonly apiKeyPresent: boolean;
      readonly digest: string;
      readonly includesDatabaseError: boolean;
      readonly instructions: string;
      readonly text: string;
      readonly confirm: string;
    }
  | {
      readonly state: "explained";
      readonly resultId: string;
      readonly digest: string;
      readonly model: string;
      readonly answeredBy: string;
      readonly inputTokens: number | null;
      readonly outputTokens: number | null;
      readonly explanation: string;
    };

/** The failed file's text, only while it is still the exact file the run stopped on. */
export const readFailedMigrationSql = async ({
  migrationDirectory,
  filename,
  sha256,
}: {
  readonly migrationDirectory: string;
  readonly filename: string;
  readonly sha256: string;
}): Promise<string | { readonly refusal: ExplanationRefusal }> => {
  if (basename(filename) !== filename || !/^[\w.-]+\.sql$/u.test(filename))
    return { refusal: "file-missing" };
  const path = join(migrationDirectory, filename);
  let bytes: Buffer;
  try {
    const entry = await lstat(path);
    if (!entry.isFile()) return { refusal: "file-missing" };
    if (entry.size > MAXIMUM_EXPLAINED_SQL_BYTES)
      return { refusal: "file-too-large" };
    bytes = await readFile(path);
  } catch {
    return { refusal: "file-missing" };
  }
  if (bytes.byteLength > MAXIMUM_EXPLAINED_SQL_BYTES)
    return { refusal: "file-too-large" };
  if (createHash("sha256").update(bytes).digest("hex") !== sha256)
    return { refusal: "file-changed" };
  return bytes.toString("utf8");
};

const unavailable = (
  reason: ExplanationRefusal,
): FailureExplanationOutcome => ({
  state: "unavailable",
  reason,
  message: REFUSALS[reason],
});

export const explainLatestFailure = async ({
  result,
  migrationDirectoryFor,
  databaseErrorFor = async () => null,
  confirmation,
  environment = process.env,
  send,
}: {
  readonly result: RunResult | null;
  /** The configured migration folder of a named target, or null when it is not configured. */
  readonly migrationDirectoryFor: (target: string) => string | null;
  /** The privately saved first error line for a result, or null when none was kept. */
  readonly databaseErrorFor?: (
    resultId: string,
  ) => Promise<{ message: string; token: string | null } | null>;
  readonly confirmation: string | undefined;
  readonly environment?: NodeJS.ProcessEnv;
  readonly send?: SendExplanationRequest;
}): Promise<FailureExplanationOutcome> => {
  const migration = explainableMigration(result);
  // A refusal, failed proof or application start names no file: explain its summary.
  const summaryOnly =
    "refusal" in migration && migration.refusal === "no-failed-migration";
  if ("refusal" in migration && !summaryOnly)
    return unavailable(migration.refusal);
  let sql: string | null = null;
  if (!("refusal" in migration)) {
    const migrationDirectory = migrationDirectoryFor(migration.target);
    if (migrationDirectory === null) return unavailable("file-missing");
    const read = await readFailedMigrationSql({
      migrationDirectory,
      ...migration,
    });
    if (typeof read !== "string") return unavailable(read.refusal);
    sql = read;
  }
  let model: string;
  try {
    model = explanationModel(environment);
  } catch (error) {
    throw new RehearsalError({
      category: "configuration_invalid",
      code: "EXPLANATION_MODEL_INVALID",
      message: (error as Error).message,
      refused: "Nothing was sent.",
      suggestions: ["Unset the variable to use the default model."],
    });
  }
  const request =
    sql === null
      ? buildStoppedRunExplanationRequest({ result: result!, model })
      : buildFailureExplanationRequest({
          result: result!,
          sql,
          model,
          databaseError: await databaseErrorFor(result!.resultId),
        });
  if ("refusal" in request) return unavailable(request.refusal);
  const apiKey = apiKeyFrom(environment);
  const confirm = `${EXPLAIN_COMMAND} --confirm-explain=${request.digest}`;
  if (!confirmation)
    return {
      state: "preview",
      resultId: result!.resultId,
      destination: ANTHROPIC_API_ORIGIN,
      model,
      apiKeyPresent: apiKey.length > 0,
      digest: request.digest,
      includesDatabaseError: request.includesDatabaseError,
      instructions: request.system,
      text: request.text,
      confirm,
    };
  const response = await sendConfirmedRequest({
    request,
    confirmation,
    environment,
    send,
    codePrefix: "EXPLANATION",
    command: EXPLAIN_COMMAND,
    subject: "Explain",
    unaffected: "The saved result from rehearsal result is unaffected.",
  });
  return {
    state: "explained",
    resultId: result!.resultId,
    digest: request.digest,
    model,
    answeredBy: response.model,
    inputTokens: response.inputTokens,
    outputTokens: response.outputTokens,
    explanation: response.text,
  };
};

export const renderFailureExplanation = (
  outcome: FailureExplanationOutcome,
): string => {
  if (outcome.state === "unavailable") return outcome.message;
  if (outcome.state === "explained")
    return [
      outcome.explanation,
      "",
      `Explained by ${outcome.answeredBy}${
        outcome.inputTokens !== null && outcome.outputTokens !== null
          ? ` (${outcome.inputTokens} input and ${outcome.outputTokens} output tokens, billed to your key)`
          : ""
      }. This is a suggestion to review; Rehearsal changed nothing.`,
    ].join("\n");
  return [
    "Nothing has been sent. Rehearsal can ask Claude to explain this failure by sending the text below, and only this text, to the Anthropic API with your own key.",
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
