/** Bounded administrative metadata/credential queries; no raw SQL or provider errors escape. */
import { isolatedWorkerLabel } from "../../../runtime/migrations/native/isolated_worker_label.mjs";
import { spawnSync } from "node:child_process";
import {
  runtimeDockerEnvironment,
  scopedDockerEnvironment,
} from "../../../runtime/engines/local_docker_context.mjs";
const scopedKnexDocker = () => {
  const binding = runtimeDockerEnvironment(),
    endpoint = binding.DOCKER_HOST;
  return endpoint
    ? {
        endpoint,
        env: scopedDockerEnvironment({
          inheritedEnvironment: { ...process.env, ...binding },
          endpoint,
        }),
      }
    : null;
};
/** Bounded synchronous Docker metadata or stop command for Knex recovery. */
export const runKnexDockerCommand = ({
  cwd,
  args,
  timeoutMs = 45000,
}: {
  cwd: string;
  args: readonly string[];
  timeoutMs?: number;
}): string => {
  const docker = scopedKnexDocker();
  if (!docker)
    throw new Error(
      `The bound ${isolatedWorkerLabel()} Docker engine is unavailable.`,
    );
  const result = spawnSync("docker", args, {
    cwd,
    env: docker.env,
    encoding: "utf8",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    maxBuffer: 4 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error || result.signal || result.status !== 0)
    throw new Error(
      `Owned ${isolatedWorkerLabel()} Docker command failed or timed out; provider output is withheld.`,
    );
  return result.stdout;
};
/** Confirm that one fully verified container id still exists and is running. */
export const confirmKnexContainer = ({
  cwd,
  containerId,
  database = "PostgreSQL",
}: {
  cwd: string;
  containerId: string;
  /** The database's display name, for the refusal. */
  database?: "PostgreSQL" | "MySQL" | "MariaDB";
}): void => {
  const docker = scopedKnexDocker();
  let output = "";
  try {
    if (!docker || !/^[a-f0-9]{64}$/u.test(containerId)) throw new Error();
    output = runKnexDockerCommand({
      cwd,
      args: [
        "--host",
        docker.endpoint,
        "container",
        "inspect",
        "--format",
        "{{json .Id}} {{json .State.Running}}",
        containerId,
      ],
      timeoutMs: 5000,
    });
  } catch {
    output = "";
  }
  if (output.trim() !== `${JSON.stringify(containerId)} true`)
    throw new Error(
      `The verified ${isolatedWorkerLabel()} ${database} container is no longer running; no SQL was dispatched.`,
    );
};
export const runKnexAdminSql = ({
  cwd,
  containerId,
  database,
  user,
  sql,
}: {
  cwd: string;
  containerId: string;
  database: string;
  user: string;
  sql: string;
}) => {
  const failure = () =>
    new Error(
      `Bounded owned ${isolatedWorkerLabel()} administrative query failed or timed out; SQL, credentials and provider output are withheld.`,
    );
  const docker = scopedKnexDocker();
  if (
    !docker ||
    !/^[a-f0-9]{64}$/u.test(containerId) ||
    Buffer.byteLength(sql) > 65536
  )
    throw failure();
  const { endpoint, env } = docker;
  const result = spawnSync(
    "docker",
    [
      "--host",
      endpoint,
      "exec",
      "--interactive",
      "--env",
      "PGCONNECT_TIMEOUT=2",
      "--env",
      "PGOPTIONS=-c search_path=pg_catalog -c statement_timeout=5000 -c lock_timeout=1000 -c idle_session_timeout=5000",
      containerId,
      "psql",
      "--no-psqlrc",
      "--no-password",
      "--quiet",
      "--no-align",
      "--tuples-only",
      "--set",
      "ON_ERROR_STOP=1",
      "--username",
      user,
      "--dbname",
      database,
    ],
    {
      cwd,
      env,
      input: sql,
      encoding: "utf8",
      timeout: 7000,
      killSignal: "SIGKILL",
      maxBuffer: 4 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  if (result.error || result.status !== 0) throw failure();
  return result.stdout;
};
