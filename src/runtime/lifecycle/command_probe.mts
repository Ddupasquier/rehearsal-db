/**
 * Purpose: Run one bounded readiness probe of a local command, such as
 * `supabase --version` or `docker image inspect`, and say exactly how it ended:
 * not found, timed out, exited with an error, or answered. Doctor turns each
 * outcome into its own message and guidance.
 */

import { spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import {
  delimiter,
  extname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";
import { performance } from "node:perf_hooks";

/**
 * Bound for one probe. A Node-wrapped CLI such as the npm `supabase` package can
 * take about 3 s to start cold, so the bound leaves room for that without
 * retrying or waiting indefinitely.
 */
export const COMMAND_PROBE_TIMEOUT_MILLISECONDS = 10_000;

const MAXIMUM_PROBE_OUTPUT_BYTES = 65_536;
const MAXIMUM_REPORTED_OUTPUT_CHARACTERS = 120;

/** How one probe ended. `executable` is the file the command resolved to, if found. */
export type CommandProbe =
  | {
      readonly state: "answered";
      readonly output: string;
      readonly executable: string | null;
      readonly elapsedMs: number;
    }
  | { readonly state: "not-found"; readonly elapsedMs: number }
  | {
      readonly state: "timed-out";
      readonly executable: string | null;
      readonly elapsedMs: number;
      readonly timeoutMs: number;
    }
  | {
      readonly state: "failed";
      readonly executable: string | null;
      readonly elapsedMs: number;
      readonly status: number | null;
      readonly signal: string | null;
      readonly errorCode: string | null;
    };

const errorCode = (error: unknown): string | null =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  typeof error.code === "string"
    ? error.code
    : null;

const pathValue = (environment: NodeJS.ProcessEnv): string => {
  if (environment.PATH !== undefined) return environment.PATH;
  const key = Object.keys(environment).find(
    (name) => name.toUpperCase() === "PATH",
  );
  return key ? (environment[key] ?? "") : "";
};

/**
 * The file `command` resolves to on the environment's PATH, as the probe's own
 * spawn would find it, or null. Used only to report which executable answered.
 */
export const resolveProbeExecutable = (
  command: string,
  environment: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string | null => {
  const executable = (candidate: string) => {
    try {
      if (!statSync(candidate).isFile()) return false;
      if (platform !== "win32") accessSync(candidate, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  if (isAbsolute(command)) return executable(command) ? command : null;
  const extensions =
    platform === "win32" && extname(command) === ""
      ? (environment.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
          .split(";")
          .filter(Boolean)
      : [""];
  for (const directory of pathValue(environment).split(delimiter)) {
    if (!directory) continue;
    for (const extension of extensions) {
      const candidate = resolve(directory, `${command}${extension}`);
      if (executable(candidate)) return candidate;
    }
  }
  return null;
};

/** Run `command args` once within the bound and classify how it ended. */
export const probeCommand = ({
  command,
  args,
  environment,
  timeoutMs = COMMAND_PROBE_TIMEOUT_MILLISECONDS,
}: {
  readonly command: string;
  readonly args: readonly string[];
  readonly environment: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}): CommandProbe => {
  const startedAt = performance.now();
  const result = spawnSync(command, args, {
    encoding: "utf8",
    env: environment,
    timeout: timeoutMs,
    maxBuffer: MAXIMUM_PROBE_OUTPUT_BYTES,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const elapsedMs = Math.round(performance.now() - startedAt);
  const code = errorCode(result.error);
  if (code === "ENOENT") return { state: "not-found", elapsedMs };
  const executable = resolveProbeExecutable(command, environment);
  if (code === "ETIMEDOUT")
    return { state: "timed-out", executable, elapsedMs, timeoutMs };
  if (result.status === 0 && !result.error) {
    const output = String(result.stdout || result.stderr || "")
      .trim()
      .split(/\r?\n/u)[0]!
      .slice(0, MAXIMUM_REPORTED_OUTPUT_CHARACTERS);
    return { state: "answered", output, executable, elapsedMs };
  }
  return {
    state: "failed",
    executable,
    elapsedMs,
    status: result.status ?? null,
    signal: result.signal ?? null,
    errorCode: code,
  };
};

/** A probe time as doctor reports it: milliseconds under a second, else seconds. */
export const probeSeconds = (milliseconds: number): string =>
  milliseconds < 1000
    ? `${Math.round(milliseconds)} ms`
    : `${(milliseconds / 1000).toFixed(1)} s`;

/**
 * Where the probed executable lives: project-relative inside the project,
 * otherwise its absolute path.
 */
export const probeLocation = (
  executable: string | null,
  projectRoot: string,
): string | null => {
  if (!executable) return null;
  const local = relative(projectRoot, executable);
  return local &&
    !local.startsWith(`..${sep}`) &&
    local !== ".." &&
    !isAbsolute(local)
    ? local.split(sep).join("/")
    : executable;
};

/** How a failed probe ended, for doctor's message. */
export const describeProbeFailure = (
  probe: Extract<CommandProbe, { state: "failed" }>,
): string =>
  probe.errorCode
    ? `could not be run (${probe.errorCode})`
    : probe.signal
      ? `was stopped by ${probe.signal}`
      : `exited with code ${String(probe.status)}`;
