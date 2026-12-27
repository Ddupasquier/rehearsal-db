/**
 * Purpose: Own the MySQL target's one disposable container and volume: create
 * them labelled for the project, start the inert server from a one-use owner-only
 * environment file, wait until the real server (not the image's socket-only init
 * server) answers, and stop, resume, observe and remove them. See docs/architecture.md, "MySQL target".
 */
import { randomBytes } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createOwnedDockerResources } from "../docker_owned_resources.mjs";
import { withOwnedRuntimeRollback } from "../../runtime/lifecycle/lifecycle_engine.mjs";
import {
  DEFAULT_MYSQL_SERVER_SETTINGS,
  MYSQL_IMAGE,
  mysqlClientArguments,
  mysqlEnvironmentFile,
  mysqlResourceNames,
  mysqlRunArguments,
} from "./mysql_server.mjs";
import type { MysqlCredentials, MysqlServerSettings } from "./mysql_server.mjs";
import type { MysqlCommandRunner } from "./mysql_process.mjs";

/** Fresh passwords for one runtime: letters and digits only, never printed. */
export const generateMysqlCredentials = ({
  database,
  user,
  random = randomBytes,
}: {
  database: string;
  user: string;
  random?: (size: number) => Buffer;
}): MysqlCredentials => ({
  rootPassword: random(24).toString("hex"),
  database,
  user,
  password: random(24).toString("hex"),
});

export type MysqlContainerState = "absent" | "running" | "stopped";

const READY_QUERY = "SELECT @@skip_networking;";
/** The application user over TCP, as the application will connect. */
const applicationPingArguments = (container: string) => [
  "exec",
  container,
  "sh",
  "-c",
  'MYSQL_PWD="$MYSQL_PASSWORD" exec mysqladmin --protocol=TCP --host=127.0.0.1 --user="$MYSQL_USER" --silent ping',
];

export const createMysqlContainer = ({
  runCommand,
  projectId,
  runtimeWorkdir,
  port,
  settings = DEFAULT_MYSQL_SERVER_SETTINGS,
  image = MYSQL_IMAGE,
  readinessMilliseconds = 150_000,
  pollMilliseconds = 1_000,
  sleep = (milliseconds: number) =>
    new Promise<void>((done) => setTimeout(done, milliseconds)),
  now = Date.now,
}: {
  runCommand: MysqlCommandRunner;
  projectId: string;
  runtimeWorkdir: string;
  port: number;
  settings?: MysqlServerSettings;
  image?: string;
  readinessMilliseconds?: number;
  pollMilliseconds?: number;
  sleep?: (milliseconds: number) => Promise<void>;
  now?: () => number;
}) => {
  const names = mysqlResourceNames(projectId);
  const resources = createOwnedDockerResources({
    engine: "MySQL",
    runCommand: (command, args, options) => runCommand(command, args, options),
    containerName: names.container,
    volumeName: names.volume,
    projectId,
  });
  const ownedContainer = async (): Promise<string> => {
    const identity = await resources.assertOwnedResource(
      "container",
      names.container,
    );
    if (!identity)
      throw new Error(
        "The MySQL sandbox container is missing; reset recreates it.",
      );
    return identity;
  };

  /**
   * Run SQL as root in one client session inside the container. A stream keeps a
   * whole restore in one session. The client's own failure is returned, not thrown.
   */
  const query = async (
    sql: string | AsyncIterable<string>,
    database: string,
    purpose: "sql" | "migration" | "restore" = "sql",
  ) =>
    runCommand(
      "docker",
      mysqlClientArguments({ container: names.container, database }),
      { input: sql, capture: true, allowFailure: true, purpose },
    );

  /** One bounded probe: the real server and the application user both answer. */
  const isServing = async (database: string): Promise<boolean> => {
    const ready = await query(READY_QUERY, database);
    if (ready.status !== 0 || ready.stdout.trim() !== "0") return false;
    const ping = await runCommand(
      "docker",
      applicationPingArguments(names.container),
      { capture: true, allowFailure: true, purpose: "metadata" },
    );
    return ping.status === 0;
  };

  /**
   * The image first runs a socket-only server to initialize the data directory, then
   * restarts. Wait until the real server reports networking on and the application
   * user answers over TCP. Each probe is bounded; a transport failure is not "not yet".
   */
  const waitUntilServing = async (database: string) => {
    const deadline = now() + readinessMilliseconds;
    while (now() < deadline) {
      if (await isServing(database)) return;
      const state = await inspectState();
      if (state !== "running")
        throw new Error(
          "The MySQL sandbox server exited while starting; its logs stay in the container until reset.",
        );
      await sleep(pollMilliseconds);
    }
    throw new Error("The MySQL sandbox server did not become ready in time.");
  };

  const inspectState = async (): Promise<MysqlContainerState> => {
    const identity = await resources.assertOwnedResource(
      "container",
      names.container,
    );
    if (!identity) return "absent";
    const result = await runCommand(
      "docker",
      ["container", "inspect", "--format", "{{.State.Running}}", identity],
      { capture: true, purpose: "metadata" },
    );
    const running = result.stdout.trim();
    if (running !== "true" && running !== "false")
      throw new Error(
        "MySQL container state is unconfirmed; recovery was preserved.",
      );
    return running === "true" ? "running" : "stopped";
  };

  /**
   * Create the labelled volume and container and start the server. Refuses when either
   * resource already exists: a fresh start follows removal. On any failure the owned
   * resources are removed; the environment file is always deleted.
   */
  const start = async (credentials: MysqlCredentials) => {
    if (resolve(runtimeWorkdir) !== runtimeWorkdir)
      throw new Error("The MySQL runtime directory must be an absolute path.");
    await runCommand("docker", ["info"], {
      capture: true,
      purpose: "metadata",
    });
    if (
      (await resources.resourceIdentity("container", names.container)) ||
      (await resources.resourceIdentity("volume", names.volume))
    )
      throw new Error(
        "A MySQL sandbox container or volume already exists for this project; reset or discard replaces it.",
      );
    const environmentFile = join(runtimeWorkdir, "mysql.env");
    const environment = mysqlEnvironmentFile(credentials);
    return withOwnedRuntimeRollback({
      rollback: () => resources.removeResources(),
      operation: async () => {
        await runCommand(
          "docker",
          ["volume", "create", "--label", names.label, names.volume],
          { capture: true, purpose: "startup" },
        );
        // A file left by a crash between write and delete holds old secrets.
        await rm(environmentFile, { force: true });
        await writeFile(environmentFile, environment, {
          mode: 0o600,
          flag: "wx",
        });
        try {
          await runCommand(
            "docker",
            mysqlRunArguments({
              projectId,
              port,
              environmentFile,
              settings,
              image,
            }),
            { capture: true, purpose: "startup" },
          );
        } finally {
          await rm(environmentFile, { force: true });
        }
        await waitUntilServing(credentials.database);
        return { container: names.container, port };
      },
    });
  };

  const stop = async () => {
    const identity = await ownedContainer();
    await runCommand(
      "docker",
      ["container", "stop", "--time", "30", identity],
      {
        capture: true,
        purpose: "cleanup",
      },
    );
  };

  const resume = async (database: string) => {
    const identity = await ownedContainer();
    await runCommand("docker", ["container", "start", identity], {
      capture: true,
      purpose: "startup",
    });
    await waitUntilServing(database);
  };

  return {
    names,
    start,
    stop,
    resume,
    inspectState,
    isServing,
    waitUntilServing,
    query,
    remove: resources.removeResources,
  };
};
