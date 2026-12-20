/**
 * The send step shared by every command that asks Claude something: nothing leaves the
 * machine unless the caller repeats the digest of the exact text its preview showed.
 */
import { RehearsalError } from "../../shared/diagnostics.mjs";
import {
  ExplanationRequestError,
  requestExplanation,
  type ExplanationResponse,
} from "./anthropic_messages.mjs";

export const EXPLANATION_API_KEY_VARIABLE = "ANTHROPIC_API_KEY";

export type SendExplanationRequest = (request: {
  apiKey: string;
  model: string;
  system: string;
  text: string;
}) => Promise<ExplanationResponse>;

export const apiKeyFrom = (environment: NodeJS.ProcessEnv): string =>
  environment[EXPLANATION_API_KEY_VARIABLE]?.trim() ?? "";

/** Send a reviewed request once, or refuse without sending. */
export const sendConfirmedRequest = async ({
  request,
  confirmation,
  environment,
  send = requestExplanation,
  codePrefix,
  command,
  subject,
  unaffected,
}: {
  readonly request: {
    readonly model: string;
    readonly system: string;
    readonly text: string;
    readonly digest: string;
  };
  readonly confirmation: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly send?: SendExplanationRequest | undefined;
  /** Prefix of the stable error codes, such as `EXPLANATION`. */
  readonly codePrefix: string;
  /** The preview command to run again, such as `rehearsal result explain`. */
  readonly command: string;
  /** "Explain" or "Review": names the confirmation in a mismatch. */
  readonly subject: string;
  /** What a declined or rejected request leaves untouched. */
  readonly unaffected: string;
}): Promise<ExplanationResponse> => {
  if (confirmation !== request.digest)
    throw new RehearsalError({
      category: "configuration_invalid",
      code: `${codePrefix}_CONFIRMATION_MISMATCH`,
      message: `${subject} confirmation does not match the exact text that would be sent. Expected ${request.digest}.`,
      refused: "Nothing was sent.",
      suggestions: [`Review ${command} again, then repeat its digest.`],
    });
  const apiKey = apiKeyFrom(environment);
  if (!apiKey)
    throw new RehearsalError({
      category: "configuration_invalid",
      code: `${codePrefix}_API_KEY_MISSING`,
      message: `${EXPLANATION_API_KEY_VARIABLE} is not set, so Rehearsal cannot send this request.`,
      refused: "Nothing was sent.",
      suggestions: [
        `Set ${EXPLANATION_API_KEY_VARIABLE} to your own Anthropic API key for this command, then run it again.`,
      ],
    });
  try {
    return await send({
      apiKey,
      model: request.model,
      system: request.system,
      text: request.text,
    });
  } catch (error) {
    if (!(error instanceof ExplanationRequestError)) throw error;
    throw new RehearsalError({
      category:
        error.failure === "authentication" || error.failure === "rejected"
          ? "configuration_invalid"
          : "runtime_dependency_failure",
      code: `${codePrefix}_${error.failure.toUpperCase().replaceAll("-", "_")}`,
      message: error.message,
      suggestions:
        error.failure === "authentication"
          ? [`Check the key in ${EXPLANATION_API_KEY_VARIABLE}.`]
          : error.failure === "declined" || error.failure === "rejected"
            ? [unaffected]
            : ["Try the same command again in a moment."],
    });
  }
};
