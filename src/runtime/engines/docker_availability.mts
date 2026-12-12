/**
 * Tell a missing `docker` command from an installed engine that is not running, so
 * each gets its own fix. Only fixed reason codes and fixed text leave this module.
 */
import { RehearsalError } from "../../shared/diagnostics.mjs";

export type DockerUnavailableReason = "cli_missing" | "engine_not_running";

/** What the Docker CLI prints when its engine socket or pipe does not answer. */
export const DOCKER_ENGINE_UNREACHABLE_PATTERN =
  /cannot connect to (?:the )?docker daemon|docker daemon is not running|is the docker daemon running/iu;

/** Classify one docker invocation; anything unrecognized stays unclassified. */
export const dockerUnavailableReason = (result: {
  readonly error?: Error | undefined;
  readonly stderr?: string | null | undefined;
}): DockerUnavailableReason | null => {
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT")
    return "cli_missing";
  const stderr = typeof result.stderr === "string" ? result.stderr : "";
  return DOCKER_ENGINE_UNREACHABLE_PATTERN.test(stderr.slice(0, 64 * 1024))
    ? "engine_not_running"
    : null;
};

export const DOCKER_UNAVAILABLE_GUIDANCE: Readonly<
  Record<
    DockerUnavailableReason,
    { readonly detail: string; readonly remediation: string }
  >
> = Object.freeze({
  cli_missing: Object.freeze({
    detail: "The docker command was not found on PATH.",
    remediation:
      "Install a Docker-compatible engine (Docker Desktop, Colima, OrbStack or Rancher Desktop on macOS; Docker Engine on Linux; Docker Desktop on Windows), open a new terminal so docker is on PATH, then run rehearsal doctor.",
  }),
  engine_not_running: Object.freeze({
    detail:
      "Docker is installed, but the selected engine is not running or not reachable.",
    remediation:
      "Start your Docker engine (open Docker Desktop, or run colima start for Colima), wait until docker info succeeds, then run rehearsal doctor.",
  }),
});

/** What still works with no container engine: the commands `inspect capabilities` lists as offline. */
export const CONTAINER_FREE_ALTERNATIVES =
  "Without a container engine you can still run the commands rehearsal inspect capabilities lists as offline, such as rehearsal run --dry-run, rehearsal candidates and rehearsal inspect migrations.";

export const dockerUnavailableError = (
  reason: DockerUnavailableReason,
): RehearsalError =>
  new RehearsalError({
    category: "runtime_dependency_failure",
    code:
      reason === "cli_missing"
        ? "DOCKER_CLI_MISSING"
        : "DOCKER_ENGINE_NOT_RUNNING",
    message: DOCKER_UNAVAILABLE_GUIDANCE[reason].detail,
    refused: "Rehearsal did not start, stop or change any container.",
    suggestions: [
      DOCKER_UNAVAILABLE_GUIDANCE[reason].remediation,
      CONTAINER_FREE_ALTERNATIVES,
    ],
  });
