/**
 * One Messages API request over Node's built-in fetch. Core adds no SDK dependency for
 * an optional feature, so this file owns the wire format and its error handling.
 */
export const ANTHROPIC_API_ORIGIN = "https://api.anthropic.com";
const ANTHROPIC_VERSION = "2026-10-21";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
const REQUEST_TIMEOUT_MS = 180_000;
const MAXIMUM_RESPONSE_BYTES = 2 * 1024 * 1024;

export interface ExplanationResponse {
  readonly text: string;
  /** The model that answered; a fallback model can differ from the one requested. */
  readonly model: string;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
}

export type ExplanationRequestFailure =
  | "authentication"
  | "rate-limited"
  | "declined"
  | "truncated"
  | "unreachable"
  | "rejected"
  | "unexpected-response";

export class ExplanationRequestError extends Error {
  readonly failure: ExplanationRequestFailure;
  readonly status: number | null;
  constructor(
    failure: ExplanationRequestFailure,
    message: string,
    status: number | null = null,
  ) {
    super(message);
    this.name = "ExplanationRequestError";
    this.failure = failure;
    this.status = status;
  }
}

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const count = (value: unknown): number | null =>
  Number.isSafeInteger(value) && (value as number) >= 0
    ? (value as number)
    : null;

const apiMessage = (body: unknown): string | null => {
  const message = record(record(body)?.error)?.message;
  return typeof message === "string" && message.length > 0
    ? message.slice(0, 300)
    : null;
};

export const requestExplanation = async ({
  apiKey,
  model,
  system,
  text,
  fetchImplementation = fetch,
}: {
  readonly apiKey: string;
  readonly model: string;
  readonly system: string;
  readonly text: string;
  readonly fetchImplementation?: typeof fetch;
}): Promise<ExplanationResponse> => {
  let response: Response;
  let raw: string;
  try {
    response = await fetchImplementation(
      `${ANTHROPIC_API_ORIGIN}/v1/messages`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": ANTHROPIC_VERSION,
          "anthropic-beta": FALLBACK_BETA,
        },
        body: JSON.stringify({
          model,
          max_tokens: 16000,
          output_config: { effort: "medium" },
          // If the model declines, the API reruns the request on its default fallback.
          fallbacks: "default",
          system,
          messages: [{ role: "user", content: text }],
        }),
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    raw = await response.text();
  } catch {
    throw new ExplanationRequestError(
      "unreachable",
      "The Anthropic API could not be reached or did not answer in time.",
    );
  }
  if (Buffer.byteLength(raw) > MAXIMUM_RESPONSE_BYTES)
    throw new ExplanationRequestError(
      "unexpected-response",
      "The Anthropic API returned more than Rehearsal reads for an explanation.",
      response.status,
    );
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    body = null;
  }
  if (!response.ok) {
    const detail = apiMessage(body);
    if (response.status === 401 || response.status === 403)
      throw new ExplanationRequestError(
        "authentication",
        "The Anthropic API did not accept ANTHROPIC_API_KEY.",
        response.status,
      );
    if (response.status === 429)
      throw new ExplanationRequestError(
        "rate-limited",
        "The Anthropic API is rate limiting this key. Try again shortly.",
        response.status,
      );
    throw new ExplanationRequestError(
      response.status >= 500 ? "unreachable" : "rejected",
      `The Anthropic API returned HTTP ${response.status}${detail ? `: ${detail}` : "."}`,
      response.status,
    );
  }
  const message = record(body);
  const content = Array.isArray(message?.content) ? message.content : null;
  if (!message || !content)
    throw new ExplanationRequestError(
      "unexpected-response",
      "The Anthropic API returned a response Rehearsal could not read.",
      response.status,
    );
  // Check why the model stopped before reading its text.
  if (message.stop_reason === "refusal")
    throw new ExplanationRequestError(
      "declined",
      "The model declined to answer this request.",
      response.status,
    );
  const answer = content
    .map((block) => record(block))
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block!.text as string)
    .join("\n")
    .trim();
  if (!answer)
    throw new ExplanationRequestError(
      "unexpected-response",
      "The Anthropic API returned no explanation text.",
      response.status,
    );
  if (message.stop_reason === "max_tokens")
    throw new ExplanationRequestError(
      "truncated",
      "The explanation was cut off before it finished.",
      response.status,
    );
  const usage = record(message.usage);
  return {
    text: answer,
    model: typeof message.model === "string" ? message.model : model,
    inputTokens: count(usage?.input_tokens),
    outputTokens: count(usage?.output_tokens),
  };
};
