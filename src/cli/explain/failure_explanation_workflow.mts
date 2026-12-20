/**
 * Preview-then-confirm flow for explaining the last failed run. Nothing leaves the
 * machine unless the caller repeats the digest of the exact text shown in the preview.
 */
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { RehearsalError } from "../../shared/diagnostics.mjs";
import type { RunResult } from "../results/run_result.mjs";
import {
  ANTHROPIC_API_ORIGIN,
  ExplanationRequestError,
  requestExplanation,
  type ExplanationResponse,
} from "./anthropic_messages.mjs";
import {
  MAXIMUM_EXPLAINED_SQL_BYTES,
  buildFailureExplanationRequest,
  explainableMigration,
  explanationModel,
  type ExplanationRefusal,
} from "./failure_explanation.mjs";

export const EXPLANATION_API_KEY_VARIABLE = "ANTHROPIC_API_KEY";
export const EXPLAIN_COMMAND = "rehearsal result explain";

const REFUSALS: Readonly<Record<ExplanationRefusal, string>> = {
  "no-result":
    "There is no saved result yet. Run rehearsal run, then ask again after a failure.",
  "not-failed":
    "The last saved result did not fail, so there is nothing to explain.",
  "no-failed-migration":
    "The last failure did not stop on a migration file Rehearsal can name, so there is no SQL to explain. This covers proof failures and migration tools that report no file.",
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
  send = requestExplanation,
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
  readonly send?: (request: {
    apiKey: string;
    model: string;
    system: string;
    text: string;
  }) => Promise<ExplanationResponse>;
}): Promise<FailureExplanationOutcome> => {
  const migration = explainableMigration(result);
  if ("refusal" in migration) return unavailable(migration.refusal);
  const migrationDirectory = migrationDirectoryFor(migration.target);
  if (migrationDirectory === null) return unavailable("file-missing");
  const sql = await readFailedMigrationSql({
    migrationDirectory,
    ...migration,
  });
  if (typeof sql !== "string") return unavailable(sql.refusal);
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
  const request = buildFailureExplanationRequest({
    result: result!,
    sql,
    model,
    databaseError: await databaseErrorFor(result!.resultId),
  });
  if ("refusal" in request) return unavailable(request.refusal);
  const apiKey = environment[EXPLANATION_API_KEY_VARIABLE]?.trim() ?? "";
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
  if (confirmation !== request.digest)
    throw new RehearsalError({
      category: "configuration_invalid",
      code: "EXPLANATION_CONFIRMATION_MISMATCH",
      message: `Explain confirmation does not match the exact text that would be sent. Expected ${request.digest}.`,
      refused: "Nothing was sent.",
      suggestions: [`Review ${EXPLAIN_COMMAND} again, then repeat its digest.`],
    });
  if (!apiKey)
    throw new RehearsalError({
      category: "configuration_invalid",
      code: "EXPLANATION_API_KEY_MISSING",
      message: `${EXPLANATION_API_KEY_VARIABLE} is not set, so Rehearsal cannot ask for an explanation.`,
      refused: "Nothing was sent.",
      suggestions: [
        `Set ${EXPLANATION_API_KEY_VARIABLE} to your own Anthropic API key for this command, then run it again.`,
      ],
    });
  try {
    const response = await send({
      apiKey,
      model,
      system: request.system,
      text: request.text,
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
  } catch (error) {
    if (!(error instanceof ExplanationRequestError)) throw error;
    throw new RehearsalError({
      category:
        error.failure === "authentication" || error.failure === "rejected"
          ? "configuration_invalid"
          : "runtime_dependency_failure",
      code: `EXPLANATION_${error.failure.toUpperCase().replaceAll("-", "_")}`,
      message: error.message,
      suggestions:
        error.failure === "authentication"
          ? [`Check the key in ${EXPLANATION_API_KEY_VARIABLE}.`]
          : error.failure === "declined" || error.failure === "rejected"
            ? ["The saved result from rehearsal result is unaffected."]
            : ["Try the same command again in a moment."],
    });
  }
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
