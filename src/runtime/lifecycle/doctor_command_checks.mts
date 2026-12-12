/**
 * Purpose: Doctor's checks of local commands (the Supabase CLI, the
 * PostgreSQL image and the configured application commands). Each probe
 * outcome gets its own message and guidance, so a slow CLI is never reported
 * as a missing one.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  describeProbeFailure,
  probeCommand,
  probeLocation,
  probeSeconds,
} from "./command_probe.mjs";

/** A failed doctor check whose guidance depends on how it failed. */
export class DoctorCheckFailure extends Error {
  readonly remediation: string;

  constructor(message: string, remediation: string) {
    super(message);
    this.name = "DoctorCheckFailure";
    this.remediation = remediation;
  }
}

/** A successful probe slower than this reports its time, so slow starts are visible. */
const SLOW_PROBE_MILLISECONDS = 2_000;

/** Probe `supabase --version`; return its version and location, or throw. */
export const checkSupabaseCli = ({
  projectRoot,
  environment,
  timeoutMs,
}: {
  readonly projectRoot: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}): string => {
  const probe = probeCommand({
    command: "supabase",
    args: ["--version"],
    environment,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  if (probe.state === "not-found")
    throw new DoctorCheckFailure(
      "Supabase CLI was not found on PATH.",
      "Install the Supabase CLI in the project and retry.",
    );
  const location = probeLocation(probe.executable, projectRoot);
  const at = location ? ` at ${location}` : "";
  if (probe.state === "timed-out")
    throw new DoctorCheckFailure(
      `Supabase CLI${at} did not answer \`supabase --version\` within ${probeSeconds(probe.timeoutMs)}.`,
      "The CLI is installed but did not answer in time; a cold start can cause this. Run `supabase --version` the way you run Rehearsal, for example through `npx` or `npm run`, then rerun doctor.",
    );
  if (probe.state === "failed")
    throw new DoctorCheckFailure(
      `Supabase CLI${at} ${describeProbeFailure(probe)} for \`supabase --version\` after ${probeSeconds(probe.elapsedMs)}.`,
      `Run \`${location ?? "supabase"} --version\` to see the CLI's own error, then repair or reinstall it and retry.`,
    );
  const slow =
    probe.elapsedMs >= SLOW_PROBE_MILLISECONDS
      ? `; answered in ${probeSeconds(probe.elapsedMs)}`
      : "";
  return `${probe.output || "version not reported"}${at}${slow}`;
};

/** Probe `docker image inspect` on the selected engine; return the image, or throw. */
export const checkPostgresqlImage = ({
  image,
  endpoint,
  environment,
  timeoutMs,
}: {
  readonly image: string;
  readonly endpoint: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}): string => {
  const probe = probeCommand({
    command: "docker",
    args: ["--host", endpoint, "image", "inspect", image],
    environment,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  if (probe.state === "answered") return image;
  if (probe.state === "not-found")
    throw new DoctorCheckFailure(
      "Docker CLI was not found on PATH.",
      "Install the Docker CLI for your local engine, then retry.",
    );
  if (probe.state === "timed-out")
    throw new DoctorCheckFailure(
      `Docker did not answer \`image inspect ${image}\` within ${probeSeconds(probe.timeoutMs)}.`,
      "Check that the selected local engine responds (`docker info`), then retry.",
    );
  // Docker exits 1 when the image is absent.
  if (probe.status === 1 && !probe.signal && !probe.errorCode)
    throw new DoctorCheckFailure(
      `PostgreSQL image ${image} is unavailable locally.`,
      `Pull and review ${image}, then retry.`,
    );
  throw new DoctorCheckFailure(
    `Docker ${describeProbeFailure(probe)} for \`image inspect ${image}\` after ${probeSeconds(probe.elapsedMs)}.`,
    `Run \`docker image inspect ${image}\` to see Docker's own error, then retry.`,
  );
};

/**
 * Confirm an `npm`, `pnpm` or `yarn` script command names a script in
 * package.json. Any other command is reported as declared; nothing runs.
 */
export const assertConfiguredCommand = async ({
  command,
  projectRoot,
}: {
  command: string;
  projectRoot: string;
}): Promise<string> => {
  const match = /^(npm|pnpm|yarn)\s+(?:run\s+)?([^\s]+)/u.exec(command);
  if (!match) return `declared command: ${command}`;
  const packageJson = JSON.parse(
    await readFile(join(projectRoot, "package.json"), "utf8"),
  ) as { scripts?: Record<string, string> };
  const scriptName = match[2]!;
  if (!packageJson.scripts?.[scriptName]) {
    throw new Error(`package.json has no ${scriptName} script.`);
  }
  return `package script ${scriptName} exists`;
};
