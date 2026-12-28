/**
 * Purpose: Own a MySQL or MariaDB target's one disposable container and volume: create
 * them labelled for the project, start the inert server from a one-use owner-only
 * environment file, wait until the real server (not the image's socket-only init
 * server) answers, and stop, resume, observe and remove them. See docs/architecture.md, "MySQL target".
 */
import { randomBytes } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createOwnedDockerResources } from "../docker_owned_resources.mjs";
import { requirePrismaTargetBinding } from "../native/prisma_target_binding.mjs";
import { withOwnedRuntimeRollback } from "../../runtime/lifecycle/lifecycle_engine.mjs";
import {
  MYSQL_ENGINE,
  defaultMysqlServerSettings,
  mysqlApplicationPingArguments,
  mysqlClientArguments,
  mysqlEnvironmentFile,
  mysqlResourceNames,
  mysqlRunArguments,
} from "./mysql_server.mjs";
import type {
  MysqlCredentials,
  MysqlEngine,
  MysqlServerSettings,
} from "./mysql_server.mjs";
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

export const createMysqlContainer = ({
  runCommand,
  projectId,
  runtimeWorkdir,
  port,
  engine = MYSQL_ENGINE,
  settings = defaultMysqlServerSettings(engine),
  image = engine.image,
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
  engine?: MysqlEngine;
  settings?: MysqlServerSettings;
  image?: string;
  readinessMilliseconds?: number;
  pollMilliseconds?: number;
  sleep?: (milliseconds: number) => Promise<void>;
  now?: () => number;
}) => {
  const label = engine.label;
  const names = mysqlResourceNames(projectId, engine);
  const resources = createOwnedDockerResources({
    engine: label,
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
        `The ${label} sandbox container is missing; reset recreates it.`,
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
      mysqlClientArguments({ container: names.container, database, engine }),
      { input: sql, capture: true, allowFailure: true, purpose },
    );

  /** One bounded probe: the real server and the application user both answer. */
  const isServing = async (database: string): Promise<boolean> => {
    const ready = await query(READY_QUERY, database);
    if (ready.status !== 0 || ready.stdout.trim() !== "0") return false;
    const ping = await runCommand(
      "docker",
      mysqlApplicationPingArguments(names.container, engine),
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
          `The ${label} sandbox server exited while starting; its logs stay in the container until reset.`,
        );
      await sleep(pollMilliseconds);
    }
    throw new Error(
      `The ${label} sandbox server did not become ready in time.`,
    );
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
        `${label} container state is unconfirmed; recovery was preserved.`,
      );
    return running === "true" ? "running" : "stopped";
  };

  /**
   * Prove the running container is this project's own, made from the pinned image,
   * with its loopback port and its one data volume, and return its id. A migration
   * tool that runs project code reaches the server only after this.
   */
  const assertOwnedTarget = async (): Promise<string> => {
    const owned = await resources.assertOwnedResource(
      "container",
      names.container,
    );
    if (
      !owned ||
      !(await resources.assertOwnedResource("volume", names.volume))
    )
      throw new Error(`Native ${label} resources are unconfirmed.`);
    const inspect = async (args: readonly string[]) =>
      (await runCommand("docker", args, { capture: true, purpose: "metadata" }))
        .stdout;
    try {
      const value: unknown = JSON.parse(
        await inspect([
          "container",
          "inspect",
          "--format",
          '{"id":{{json .Id}},"running":{{json .State.Running}},"image":{{json .Config.Image}},"imageId":{{json .Image}},"ports":{{json .NetworkSettings.Ports}},"mounts":{{json .Mounts}}}',
          owned,
        ]),
      );
      const imageId = (
        await inspect(["image", "inspect", "--format", "{{.Id}}", image])
      ).trim();
      if ((value as { id?: unknown } | null)?.id !== owned) throw new Error();
      return requirePrismaTargetBinding(value, {
        image,
        imageId,
        volume: names.volume,
        port,
        containerPort: "3306/tcp",
        dataDirectory: "/var/lib/mysql",
      });
    } catch (error) {
      // A lost transport or a cancellation keeps its own meaning.
      if (error instanceof AggregateError) throw error;
      throw new Error(
        `Native ${label} execution requires the exact running owned container, image, loopback port and data-volume binding; no fallback was attempted.`,
      );
    }
  };

  /**
   * Create the labelled volume and container and start the server. Refuses when either
   * resource already exists: a fresh start follows removal. On any failure the owned
   * resources are removed; the environment file is always deleted.
   */
  const start = async (credentials: MysqlCredentials) => {
    if (resolve(runtimeWorkdir) !== runtimeWorkdir)
      throw new Error(
        `The ${label} runtime directory must be an absolute path.`,
      );
    await runCommand("docker", ["info"], {
      capture: true,
      purpose: "metadata",
    });
    if (
      (await resources.resourceIdentity("container", names.container)) ||
      (await resources.resourceIdentity("volume", names.volume))
    )
      throw new Error(
        `A ${label} sandbox container or volume already exists for this project; reset or discard replaces it.`,
      );
    const environmentFile = join(runtimeWorkdir, `${engine.id}.env`);
    const environment = mysqlEnvironmentFile(credentials, engine);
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
              engine,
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
    assertOwnedTarget,
    remove: resources.removeResources,
  };
};
