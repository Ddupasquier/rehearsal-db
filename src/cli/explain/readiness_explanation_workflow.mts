/** Preview-then-confirm flow for explaining what `rehearsal doctor` found. */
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
  buildReadinessExplanationRequest,
  type ReadinessCheck,
  type ReadinessFacts,
} from "./readiness_explanation.mjs";

export const DOCTOR_EXPLAIN_COMMAND = "rehearsal doctor explain";

export type ReadinessExplanationOutcome =
  | {
      readonly state: "unavailable";
      readonly reason: "ready";
      readonly message: string;
    }
  | {
      readonly state: "preview";
      readonly destination: string;
      readonly model: string;
      readonly apiKeyPresent: boolean;
      readonly digest: string;
      readonly failedCount: number;
      readonly instructions: string;
      readonly text: string;
      readonly confirm: string;
    }
  | {
      readonly state: "explained";
      readonly digest: string;
      readonly model: string;
      readonly answeredBy: string;
      readonly inputTokens: number | null;
      readonly outputTokens: number | null;
      readonly explanation: string;
    };

/**
 * Rename each environment to runtime-1, runtime-2 and so on, in configuration order,
 * in the checks' labels and in the list of environments, so no project name is sent.
 */
export const renameEnvironments = ({
  checks,
  environments,
}: {
  readonly checks: readonly (ReadinessCheck & { readonly id: string })[];
  readonly environments: readonly {
    readonly name: string;
    readonly database: string;
    readonly migrationTool: string;
  }[];
}): Pick<ReadinessFacts, "checks" | "environments"> => {
  const aliases = new Map<string, string>();
  const aliasFor = (name: string): string => {
    if (!aliases.has(name)) aliases.set(name, `runtime-${aliases.size + 1}`);
    return aliases.get(name)!;
  };
  const renamed = environments.map(({ name, database, migrationTool }) => ({
    alias: aliasFor(name),
    database,
    migrationTool,
  }));
  return {
    environments: renamed,
    checks: checks.map(({ id, label, ...check }) => {
      const separator = id.indexOf(":");
      if (separator === -1) return { label, ...check };
      const target = id.slice(0, separator);
      return {
        ...check,
        label: label.replace(`${target}:`, `${aliasFor(target)}:`),
      };
    }),
  };
};

export const explainReadiness = async ({
  facts,
  confirmation,
  environment = process.env,
  send,
}: {
  readonly facts: ReadinessFacts;
  readonly confirmation: string | undefined;
  readonly environment?: NodeJS.ProcessEnv;
  readonly send?: SendExplanationRequest;
}): Promise<ReadinessExplanationOutcome> => {
  let model: string;
  try {
    model = explanationModel(environment);
  } catch (error) {
    throw new RehearsalError({
      category: "configuration_invalid",
      code: "DOCTOR_EXPLANATION_MODEL_INVALID",
      message: (error as Error).message,
      refused: "Nothing was sent.",
      suggestions: ["Unset the variable to use the default model."],
    });
  }
  const request = buildReadinessExplanationRequest({ facts, model });
  if ("refusal" in request)
    return {
      state: "unavailable",
      reason: request.refusal,
      message:
        "rehearsal doctor reports no failed check, so there is nothing to explain.",
    };
  if (!confirmation)
    return {
      state: "preview",
      destination: ANTHROPIC_API_ORIGIN,
      model,
      apiKeyPresent: apiKeyFrom(environment).length > 0,
      digest: request.digest,
      failedCount: request.failedCount,
      instructions: request.system,
      text: request.text,
      confirm: `${DOCTOR_EXPLAIN_COMMAND} --confirm-explain=${request.digest}`,
    };
  const response = await sendConfirmedRequest({
    request,
    confirmation,
    environment,
    send,
    codePrefix: "DOCTOR_EXPLANATION",
    command: DOCTOR_EXPLAIN_COMMAND,
    subject: "Explain",
    unaffected: "rehearsal doctor and its findings are unaffected.",
  });
  return {
    state: "explained",
    digest: request.digest,
    model,
    answeredBy: response.model,
    inputTokens: response.inputTokens,
    outputTokens: response.outputTokens,
    explanation: response.text,
  };
};

export const renderReadinessExplanation = (
  outcome: ReadinessExplanationOutcome,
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
      }. These are suggestions to review; Rehearsal ran and changed nothing.`,
    ].join("\n");
  return [
    "Nothing has been sent. Rehearsal can ask Claude to explain these doctor findings by sending the text below, and only this text, to the Anthropic API with your own key.",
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
