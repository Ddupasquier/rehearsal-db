/** Launch ordinary application commands against verified local runtime files. */

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import type { EventEmitter } from "node:events";
import { readFile, stat } from "node:fs/promises";
import { parseEnv } from "node:util";
import { performance } from "node:perf_hooks";
import { StringDecoder } from "node:string_decoder";
import { RehearsalError } from "../shared/diagnostics.mjs";
import { parseApplicationCommand } from "../shared/application_command.mjs";
import {
  createCleanProcessEnvironment,
  isLoopbackUrl,
} from "../shared/process_environment.mjs";
import { assertApplicationPortAvailable } from "./port_preflight.mjs";
import { waitForApplicationIdle } from "./activity_monitor.mjs";
import type { ApplicationActivity } from "./activity_contract.mjs";
import { stopOwnedPosixProcessGroup } from "./process_group.mjs";
import {
  acquireTerminalInput,
  type TerminalInput,
  type TerminalInputLease,
} from "../shared/terminal_input.mjs";
import {
  createOperationCancelledError,
  throwIfOperationCancelled,
} from "../shared/cancellation.mjs";

const ENV_KEY = /^[A-Z][A-Z0-9_]*$/u;
/** Database URLs a sandbox writes; each must still name a loopback host. */
const DATABASE_URL_PROTOCOLS = ["postgres:", "postgresql:", "mysql:"];
const SESSION_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGTSTP"] as const;
type SessionSignal = (typeof SESSION_SIGNALS)[number];

export type ApplicationSessionSignal = SessionSignal;

export interface ApplicationReadiness {
  readonly url: string;
  readonly expectedStatus?: number;
  readonly timeoutSeconds?: number;
}

export interface ApplicationSession {
  readonly pid: number | undefined;
  readonly ready: Readonly<{ url: string; status: number }>;
  readonly stop: () => Promise<void>;
  readonly wait: () => Promise<ChildExit>;
  readonly diagnostics: () => ApplicationDiagnostics;
}

/** Observed raw bytes per stream, saturated at Number.MAX_SAFE_INTEGER; no text retained. */
export interface ApplicationDiagnostics {
  readonly stdoutBytes: number;
  readonly stderrBytes: number;
}

/** A failed startup's output for private storage; never printed or serialized. */
export interface ApplicationStartupOutput {
  readonly command: string;
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutByteCount: number;
  readonly stderrByteCount: number;
}

/** Saves startup output privately; `location` is shown, `notSaved` says why not. */
export type SaveApplicationStartupOutput = (
  output: ApplicationStartupOutput,
) => Promise<Readonly<{ location: string | null; notSaved: string | null }>>;

/** Characters kept from the end of each startup stream for a failure report. */
export const STARTUP_OUTPUT_TAIL_CHARACTERS = 64 * 1024;

const createOutputTail = () => {
  const decoder = new StringDecoder("utf8");
  let text = "";
  return {
    push: (chunk: Buffer | string) => {
      text += typeof chunk === "string" ? chunk : decoder.write(chunk);
      if (text.length > STARTUP_OUTPUT_TAIL_CHARACTERS * 2)
        text = text.slice(-STARTUP_OUTPUT_TAIL_CHARACTERS);
    },
    text: () => (text + decoder.end()).slice(-STARTUP_OUTPUT_TAIL_CHARACTERS),
  };
};

interface ReadinessObservation {
  readonly url: string;
  readonly expectedStatus: number;
  readonly timeoutSeconds: number;
  readonly elapsedMilliseconds: number;
  readonly lastStatus: number | null;
  readonly lastError: string | null;
}

/** Internal signal from the readiness loop; startup turns it into a reported failure. */
class ApplicationNotReady extends Error {
  constructor(
    readonly reason: "timeout" | "exited",
    readonly observation: ReadinessObservation,
  ) {
    super(
      reason === "exited"
        ? "The application exited before becoming ready."
        : "Application readiness timed out.",
    );
  }
}

/** A connection failure's safe code, without host or message text. */
const readinessErrorCode = (error: unknown): string => {
  const cause =
    error !== null && typeof error === "object" && "cause" in error
      ? (error as { cause?: unknown }).cause
      : undefined;
  const code =
    cause !== null && typeof cause === "object" && "code" in cause
      ? String((cause as { code?: unknown }).code)
      : "";
  if (/^[A-Z][A-Z0-9_]{1,40}$/u.test(code)) return code;
  if (error instanceof Error && error.name === "TimeoutError")
    return "no response within 2 s";
  return "request failed";
};

const seconds = (milliseconds: number): string =>
  `${(Math.max(0, milliseconds) / 1_000).toFixed(1)} s`;

interface ChildExit {
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
}

interface EnvironmentInput {
  readonly files: Readonly<Record<string, string>> & {
    readonly primary: string;
  };
  readonly mappings: Readonly<Record<string, string>>;
}

interface HttpJsonAssertion {
  readonly path: readonly string[];
  readonly equals?: unknown;
  readonly notEquals?: unknown;
  readonly minimumItems?: number;
}

export interface HttpProofCheck {
  readonly name: string;
  readonly kind: "positive" | "negative";
  readonly url: string;
  readonly method?: string;
  readonly expectedStatus: number;
  readonly timeoutMs?: number;
  readonly json?: HttpJsonAssertion | null;
}

type SignalTarget = Pick<EventEmitter, "prependListener" | "removeListener">;

const readOwnedEnvironment = async (
  path: string,
): Promise<Record<string, string>> => {
  const details = await stat(path);
  if (!details.isFile() || (details.mode & 0o077) !== 0) {
    throw new Error(
      "Runtime environment file must be an owner-only regular file.",
    );
  }
  const parsed = parseEnv(await readFile(path, "utf8"));
  return Object.fromEntries(
    Object.entries(parsed).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
};

const assertLocalValue = (key: string, value: string): void => {
  if (/(_URL|_URI|_ENDPOINT)$/u.test(key)) {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      throw new Error(`Mapped runtime variable ${key} is not a URL.`);
    }
    const database = DATABASE_URL_PROTOCOLS.includes(parsed.protocol);
    if (!isLoopbackUrl(value) && !database) {
      throw new Error(`Mapped runtime variable ${key} is not local.`);
    }
    if (
      database &&
      !["127.0.0.1", "::1", "localhost"].includes(parsed.hostname)
    ) {
      throw new Error(`Mapped runtime variable ${key} is not local.`);
    }
  }
};

export const buildApplicationEnvironment = async ({
  files,
  mappings,
}: EnvironmentInput): Promise<Record<string, string>> => {
  if (!files?.primary)
    throw new Error("Primary runtime environment file is required.");
  const environments: Record<string, Record<string, string>> = {};
  for (const [name, path] of Object.entries(files)) {
    environments[name] = await readOwnedEnvironment(path);
  }
  if (!mappings || typeof mappings !== "object" || Array.isArray(mappings)) {
    throw new Error("Application environment mappings must be an object.");
  }
  const result: Record<string, string> = {};
  for (const [destination, reference] of Object.entries(mappings)) {
    if (!ENV_KEY.test(destination) || typeof reference !== "string") {
      throw new Error("Application environment mapping is invalid.");
    }
    const separator = reference.indexOf(":");
    if (separator < 1)
      throw new Error(
        `Application mapping ${destination} has an invalid reference.`,
      );
    const target = reference.slice(0, separator);
    const source = reference.slice(separator + 1);
    const sourceValue = environments[target]?.[source];
    if (!ENV_KEY.test(source) || !sourceValue) {
      throw new Error(
        `Application mapping ${destination} references a missing runtime value.`,
      );
    }
    assertLocalValue(source, sourceValue);
    result[destination] = sourceValue;
  }
  return result;
};

const childHasExited = (child: ChildProcess): boolean =>
  child.exitCode !== null || child.signalCode !== null;

const waitForChildExit = (child: ChildProcess): Promise<ChildExit> => {
  if (childHasExited(child)) {
    return Promise.resolve({
      status: child.exitCode,
      signal: child.signalCode,
    });
  }
  return new Promise<ChildExit>((resolve) => {
    child.once("exit", (status, signal) => resolve({ status, signal }));
  });
};

export const summarizeProjectCommandFailure = ({
  error,
  status,
  signal,
  stdout = "",
  stderr = "",
  stdoutByteCount,
  stderrByteCount,
  outputLocation,
}: {
  error?: NodeJS.ErrnoException;
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout?: string;
  stderr?: string;
  stdoutByteCount?: number;
  stderrByteCount?: number;
  /** Where the masked output was saved privately; omitted means it was withheld. */
  outputLocation?: string;
}): string => {
  const stdoutBytes = stdoutByteCount ?? Buffer.byteLength(String(stdout));
  const stderrBytes = stderrByteCount ?? Buffer.byteLength(String(stderr));
  if (error) {
    const code = /^[A-Z0-9_]+$/u.test(error.code ?? "")
      ? ` (${error.code})`
      : "";
    return `command could not start${code}; output withheld`;
  }
  const outcome = signal
    ? `signal ${signal}`
    : `exit ${Number.isInteger(status) ? status : "unknown"}`;
  return `${outcome}; stdout ${stdoutBytes} bytes; stderr ${stderrBytes} bytes; ${
    outputLocation === undefined
      ? "output withheld"
      : `output saved privately in ${outputLocation}`
  }`;
};

const waitForReadiness = async ({
  readiness,
  fetchImplementation,
  child,
}: {
  readiness: ApplicationReadiness;
  fetchImplementation: typeof fetch;
  child: ChildProcess;
}): Promise<Readonly<{ url: string; status: number }>> => {
  if (!readiness || !isLoopbackUrl(readiness.url)) {
    throw new Error("Application readiness must use a loopback URL.");
  }
  const expected = readiness.expectedStatus ?? 200;
  const timeoutSeconds = readiness.timeoutSeconds ?? 30;
  const started = performance.now();
  const deadline = Date.now() + timeoutSeconds * 1_000;
  let lastStatus: number | null = null;
  let lastError: string | null = null;
  const observation = (): ReadinessObservation => ({
    url: readiness.url,
    expectedStatus: expected,
    timeoutSeconds,
    elapsedMilliseconds: Math.round(performance.now() - started),
    lastStatus,
    lastError,
  });
  while (Date.now() < deadline) {
    if (childHasExited(child))
      throw new ApplicationNotReady("exited", observation());
    try {
      const response = await fetchImplementation(readiness.url, {
        redirect: "manual",
        signal: AbortSignal.timeout(2_000),
      });
      lastStatus = response.status;
      lastError = null;
      if (response.status === expected)
        return { url: readiness.url, status: response.status };
    } catch (error) {
      // A bounded retry is expected while the local process starts.
      lastError = readinessErrorCode(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new ApplicationNotReady("timeout", observation());
};

/** Turn a readiness failure into an application failure with its evidence. */
const reportApplicationNotReady = async ({
  failure,
  command,
  child,
  stdout,
  stderr,
  stdoutByteCount,
  stderrByteCount,
  saveStartupOutput,
}: {
  failure: ApplicationNotReady;
  command: string;
  child: ChildProcess;
  stdout: string;
  stderr: string;
  stdoutByteCount: number;
  stderrByteCount: number;
  saveStartupOutput: SaveApplicationStartupOutput | undefined;
}): Promise<RehearsalError> => {
  const { observation } = failure;
  const saved = saveStartupOutput
    ? await saveStartupOutput({
        command,
        status: child.exitCode,
        signal: child.signalCode,
        stdout,
        stderr,
        stdoutByteCount,
        stderrByteCount,
      }).catch(() => ({ location: null, notSaved: "it could not be saved" }))
    : null;
  const output = `stdout ${stdoutByteCount} bytes; stderr ${stderrByteCount} bytes; ${
    saved?.location
      ? `output saved privately in ${saved.location}`
      : "output withheld"
  }`;
  const outputSuggestion = saved?.location
    ? [
        `Read the application's output in ${saved.location}; connection strings, tokens and keys are masked.`,
      ]
    : saved?.notSaved
      ? [`The application's output was not saved (${saved.notSaved}).`]
      : [];
  const context = {
    command,
    readiness: { ...observation, outputFile: saved?.location ?? null },
  };
  if (failure.reason === "exited")
    return new RehearsalError({
      category: "application_proof_failure",
      code: "APPLICATION_EXITED_BEFORE_READY",
      message: "The application exited before becoming ready.",
      expected: `${command} keeps running and ${observation.url} returns HTTP ${observation.expectedStatus}`,
      actual: `${
        child.signalCode
          ? `signal ${child.signalCode}`
          : `exit ${Number.isInteger(child.exitCode) ? child.exitCode : "unknown"}`
      } after ${seconds(observation.elapsedMilliseconds)}; ${output}`,
      context,
      refused: "Rehearsal did not run the project proofs.",
      suggestions: [
        ...outputSuggestion,
        `Fix the start command (${command}) so it keeps running and serves ${observation.url}, then rehearse again.`,
      ],
    });
  const last =
    observation.lastStatus !== null
      ? `last response HTTP ${observation.lastStatus}`
      : observation.lastError !== null
        ? `no connection (${observation.lastError})`
        : "no response";
  return new RehearsalError({
    category: "application_proof_failure",
    code: "APPLICATION_READINESS_TIMEOUT",
    message: `The application did not become ready within ${observation.timeoutSeconds} s.`,
    expected: `${observation.url} returns HTTP ${observation.expectedStatus} within ${observation.timeoutSeconds} s`,
    actual: `${last} after ${seconds(observation.elapsedMilliseconds)}; ${output}`,
    context,
    refused:
      "Rehearsal stopped the application it started and did not run the project proofs.",
    suggestions: [
      ...outputSuggestion,
      `If the application needs longer to start, raise application.readiness.timeoutSeconds (now ${observation.timeoutSeconds}).`,
      `Check that ${command} serves ${observation.url} with HTTP ${observation.expectedStatus} once it is ready.`,
    ],
  });
};

const stopOwnedChild = async (child: ChildProcess): Promise<void> => {
  if (child.pid === undefined) return;
  if (process.platform !== "win32") {
    await stopOwnedPosixProcessGroup({ pid: child.pid });
    return;
  }
  if (childHasExited(child)) return;
  const groupExists = (): boolean => {
    return !childHasExited(child);
  };
  const kill = (signal: NodeJS.Signals): void => {
    try {
      child.kill(signal);
    } catch (error) {
      if (
        typeof error !== "object" ||
        error === null ||
        !("code" in error) ||
        error.code !== "ESRCH"
      )
        throw error;
    }
  };
  kill("SIGTERM");
  const deadline = performance.now() + 5_000;
  while (groupExists() && performance.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 25));
  if (groupExists()) {
    kill("SIGKILL");
    const forceDeadline = performance.now() + 1_000;
    while (groupExists() && performance.now() < forceDeadline)
      await new Promise((resolve) => setTimeout(resolve, 25));
    if (groupExists())
      throw new Error(
        "Owned application process group did not stop within its shutdown bound. No unrelated process was targeted.",
      );
  }
};

export const startApplicationSession = async ({
  command,
  cwd,
  files,
  mappings,
  readiness,
  inheritedEnvironment = process.env,
  spawnImplementation = spawn,
  fetchImplementation = fetch,
  signalTarget = process,
  input = process.stdin,
  portPreflight = (value) =>
    assertApplicationPortAvailable({ url: value?.url }),
  saveStartupOutput,
}: EnvironmentInput & {
  /** Keeps a failed startup's output privately; omitted means it is withheld. */
  saveStartupOutput?: SaveApplicationStartupOutput;
  command: string;
  cwd: string;
  readiness: ApplicationReadiness;
  inheritedEnvironment?: NodeJS.ProcessEnv;
  spawnImplementation?: typeof spawn;
  fetchImplementation?: typeof fetch;
  signalTarget?: SignalTarget;
  input?: TerminalInput | null;
  portPreflight?: (readiness: ApplicationReadiness) => Promise<void>;
}): Promise<ApplicationSession> => {
  const mapped = await buildApplicationEnvironment({ files, mappings });
  const [program, ...args] = parseApplicationCommand(command);
  await portPreflight(readiness);
  const child = spawnImplementation(program, args, {
    cwd,
    env: createCleanProcessEnvironment({
      inheritedEnvironment,
      overrides: mapped,
    }),
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stopping: Promise<void> | undefined;
  const stopApplication = (): Promise<void> => {
    if (!stopping) {
      stopping = stopOwnedChild(child);
      // Preserve the result for the caller without an unhandled background rejection.
      void stopping.catch(() => undefined);
    }
    return stopping;
  };
  // Retire the owned group immediately, not via an old PID when a later proof finishes.
  child.once("exit", () => {
    void stopApplication();
  });
  let stdoutBytes = 0;
  let stderrBytes = 0;
  // Only the startup tails are kept, for a private failure file; nothing is printed.
  let stdoutTail: ReturnType<typeof createOutputTail> | null =
    createOutputTail();
  let stderrTail: ReturnType<typeof createOutputTail> | null =
    createOutputTail();
  child.stdout?.on("data", (chunk: Buffer | string) => {
    stdoutBytes = Math.min(
      Number.MAX_SAFE_INTEGER,
      stdoutBytes + Buffer.byteLength(chunk),
    );
    stdoutTail?.push(chunk);
  });
  child.stderr?.on("data", (chunk: Buffer | string) => {
    stderrBytes = Math.min(
      Number.MAX_SAFE_INTEGER,
      stderrBytes + Buffer.byteLength(chunk),
    );
    stderrTail?.push(chunk);
  });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  let interruptStartup: (signal: SessionSignal) => void = () => undefined;
  const interruption = new Promise<never>((_, reject) => {
    interruptStartup = (signal: SessionSignal) =>
      reject(createOperationCancelledError(signal));
  });
  let releaseInput: TerminalInputLease | null = null;
  const startupHandlers = new Map(
    SESSION_SIGNALS.map((signal) => [
      signal,
      () => {
        if (!releaseInput || releaseInput.isCurrentOwner())
          interruptStartup(signal);
      },
    ]),
  );
  for (const [signal, handler] of startupHandlers) {
    signalTarget.prependListener(signal, handler);
  }
  try {
    releaseInput = acquireTerminalInput(input, interruptStartup);
    throwIfOperationCancelled();
    const ready = await Promise.race([
      waitForReadiness({
        readiness,
        fetchImplementation,
        child,
      }),
      interruption,
    ]);
    stdoutTail = null;
    stderrTail = null;
    return Object.freeze({
      pid: child.pid,
      ready,
      stop: stopApplication,
      wait: () => waitForChildExit(child),
      diagnostics: () => ({
        stdoutBytes,
        stderrBytes,
      }),
    });
  } catch (caught) {
    let error = caught;
    try {
      await stopApplication();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Application startup failed and its owned process could not be stopped.",
      );
    }
    if (error instanceof ApplicationNotReady) {
      // Let the stopped process flush its last output; a held pipe waits at most 1 s.
      const streamsEnded =
        (child.stdout?.readableEnded ?? true) &&
        (child.stderr?.readableEnded ?? true);
      if (!streamsEnded)
        await Promise.race([
          new Promise((resolve) => child.once("close", resolve)),
          new Promise((resolve) => setTimeout(resolve, 1_000).unref()),
        ]);
      error = await reportApplicationNotReady({
        failure: error,
        command,
        child,
        stdout: stdoutTail?.text() ?? "",
        stderr: stderrTail?.text() ?? "",
        stdoutByteCount: stdoutBytes,
        stderrByteCount: stderrBytes,
        saveStartupOutput,
      });
    }
    throw error;
  } finally {
    for (const [signal, handler] of startupHandlers) {
      signalTarget.removeListener(signal, handler);
    }
    releaseInput?.();
  }
};

/**
 * Keep a ready application session attached until the user interrupts it.
 * The child process group is always stopped before this function returns.
 */
export const holdApplicationSession = async ({
  session,
  signalTarget = process,
  input = process.stdin,
  onReady = () => undefined,
  activity = null,
  idleTimeoutSeconds = null,
  idleMonitorImplementation = waitForApplicationIdle,
  onActivityAvailability = () => undefined,
}: {
  session: ApplicationSession;
  signalTarget?: SignalTarget;
  input?: TerminalInput | null;
  onReady?: (ready: ApplicationSession["ready"]) => void;
  activity?: ApplicationActivity | null;
  idleTimeoutSeconds?: number | null;
  idleMonitorImplementation?: typeof waitForApplicationIdle;
  onActivityAvailability?: (available: boolean) => void;
}): Promise<
  Readonly<{
    reason: "interrupted" | "idle-timeout";
    signal: SessionSignal | null;
    diagnostics: ApplicationDiagnostics;
  }>
> => {
  if (
    !session ||
    typeof session.wait !== "function" ||
    typeof session.stop !== "function"
  ) {
    throw new Error("A started application session is required.");
  }
  type Interruption = { kind: "interrupted"; signal: SessionSignal };
  let finishInterruption: (result: Interruption) => void = () => undefined;
  const interruption = new Promise<Interruption>((resolve) => {
    finishInterruption = resolve;
  });
  let releaseInput: TerminalInputLease | null = null;
  const handlers = new Map(
    SESSION_SIGNALS.map((signal) => [
      signal,
      () => {
        if (!releaseInput || releaseInput.isCurrentOwner())
          finishInterruption({ kind: "interrupted", signal });
      },
    ]),
  );
  for (const [signal, handler] of handlers) {
    signalTarget.prependListener(signal, handler);
  }
  const activityController = new AbortController();
  let operationFailed = false;
  let operationError: unknown;
  try {
    releaseInput = acquireTerminalInput(input, (signal) =>
      finishInterruption({ kind: "interrupted", signal }),
    );
    throwIfOperationCancelled();
    if (
      idleTimeoutSeconds !== null &&
      (!activity ||
        !Number.isSafeInteger(idleTimeoutSeconds) ||
        idleTimeoutSeconds < 30 ||
        idleTimeoutSeconds > 86400)
    )
      throw new Error(
        "Foreground idle shutdown requires an explicit activity route and a timeout from 30 to 86400 seconds.",
      );
    onReady(session.ready);
    const outcome:
      | Interruption
      | ({ kind: "exited" } & ChildExit)
      | { kind: "idle-timeout" } = await Promise.race([
      interruption,
      session.wait().then((exit) => ({ kind: "exited" as const, ...exit })),
      ...(idleTimeoutSeconds !== null && activity
        ? [
            idleMonitorImplementation({
              url: activity.url,
              readinessUrl: session.ready.url,
              timeoutSeconds: idleTimeoutSeconds,
              signal: activityController.signal,
              onAvailability: onActivityAvailability,
            }).then(() => ({ kind: "idle-timeout" as const })),
          ]
        : []),
    ]);
    if (outcome.kind === "exited") {
      const diagnostics = session.diagnostics?.() ?? {};
      throw new Error(
        `Application exited before the sandbox was closed (${summarizeProjectCommandFailure(
          {
            status: outcome.status,
            signal: outcome.signal,
            stdoutByteCount: diagnostics.stdoutBytes ?? 0,
            stderrByteCount: diagnostics.stderrBytes ?? 0,
          },
        )}).`,
      );
    }
    return Object.freeze({
      reason: outcome.kind === "idle-timeout" ? "idle-timeout" : "interrupted",
      signal: outcome.kind === "idle-timeout" ? null : outcome.signal,
      diagnostics: session.diagnostics?.() ?? {
        stdoutBytes: 0,
        stderrBytes: 0,
      },
    });
  } catch (error) {
    operationFailed = true;
    operationError = error;
    throw error;
  } finally {
    activityController.abort();
    try {
      // npm can forward the terminal's SIGINT after the CLI receives it.
      // Keep our handlers installed until the owned process group is fully
      // stopped so a duplicate signal cannot terminate Rehearsal mid-cleanup.
      try {
        await session.stop();
      } catch (cleanupError) {
        if (operationFailed)
          throw new AggregateError(
            [operationError, cleanupError],
            "Application session failed and its owned process could not be stopped.",
          );
        throw cleanupError;
      }
    } finally {
      for (const [signal, handler] of handlers) {
        signalTarget.removeListener(signal, handler);
      }
      releaseInput?.();
    }
  }
};

const valueAtPath = (value: unknown, path: readonly string[]): unknown => {
  let current: unknown = value;
  for (const segment of path) {
    if (
      current === null ||
      typeof current !== "object" ||
      !Object.hasOwn(current, segment)
    ) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
};

export const runHttpProofs = async ({
  checks,
  fetchImplementation = fetch,
}: {
  checks: readonly HttpProofCheck[];
  fetchImplementation?: typeof fetch;
}): Promise<
  readonly Readonly<{
    name: string;
    kind: "positive" | "negative";
    status: number;
  }>[]
> => {
  if (!Array.isArray(checks) || checks.length < 2) {
    throw new Error(
      "HTTP proof requires explicit positive and negative checks.",
    );
  }
  if (
    !checks.some((check) => check.kind === "positive") ||
    !checks.some((check) => check.kind === "negative")
  ) {
    throw new Error(
      "HTTP proof requires at least one positive and one negative check.",
    );
  }
  const results: Array<{
    name: string;
    kind: "positive" | "negative";
    status: number;
  }> = [];
  for (const check of checks) {
    if (!isLoopbackUrl(check.url))
      throw new Error(`HTTP proof ${check.name} is not local.`);
    const response = await fetchImplementation(check.url, {
      method: check.method ?? "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(check.timeoutMs ?? 5_000),
    });
    if (response.status !== check.expectedStatus) {
      throw new Error(
        `HTTP proof ${check.name} expected status ${check.expectedStatus} but received ${response.status}.`,
      );
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 1024 * 1024)
      throw new Error(`HTTP proof ${check.name} returned too much data.`);
    if (check.json) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(bytes.toString("utf8"));
      } catch {
        throw new Error(`HTTP proof ${check.name} did not return JSON.`);
      }
      const actual = valueAtPath(parsed, check.json.path);
      if (
        Object.hasOwn(check.json, "equals") &&
        !Object.is(actual, check.json.equals)
      ) {
        throw new Error(
          `HTTP proof ${check.name} did not return its required value.`,
        );
      }
      if (
        Object.hasOwn(check.json, "notEquals") &&
        Object.is(actual, check.json.notEquals)
      ) {
        throw new Error(`HTTP proof ${check.name} returned a forbidden value.`);
      }
      if (
        check.json.minimumItems !== undefined &&
        (!Array.isArray(actual) || actual.length < check.json.minimumItems)
      ) {
        throw new Error(
          `HTTP proof ${check.name} returned too few matching items.`,
        );
      }
    }
    results.push({
      name: check.name,
      kind: check.kind,
      status: response.status,
    });
  }
  return Object.freeze(results);
};
