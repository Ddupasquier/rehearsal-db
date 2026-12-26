#!/usr/bin/env node
/**
 * A throwaway PostgreSQL for development, spikes and manual checks that cannot leave a
 * Docker volume behind.
 *
 *   npm run dev:postgres                        # print DATABASE_URL, remove on Ctrl-C
 *   npm run dev:postgres -- -- node spike.mjs   # run one command with DATABASE_URL set
 *
 * Options: --port=N (default 55990), --image=REF (default postgres:17-alpine, never pulled).
 *
 * The data folder is a tmpfs, so the image's declared VOLUME is never created, and the
 * container is removed with --volumes when the command ends or this process is stopped.
 * Never pair `docker run --rm` with a separate `docker rm -f`: the forced remove races the
 * automatic one and keeps the anonymous volume.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";

export const THROWAWAY_LABEL = "com.rehearsal-db.purpose=dev-throwaway";
const DATA = "/var/lib/postgresql/data";

export const parseThrowawayArguments = (argv) => {
  const options = { port: 55990, image: "postgres:17-alpine", command: [] };
  for (const [index, arg] of argv.entries()) {
    if (arg === "--") {
      options.command = argv.slice(index + 1);
      break;
    }
    const port = /^--port=(\d{1,5})$/u.exec(arg);
    const image = /^--image=([\w./:@-]{1,200})$/u.exec(arg);
    if (port && Number(port[1]) >= 1024 && Number(port[1]) <= 65535)
      options.port = Number(port[1]);
    else if (image) options.image = image[1];
    else
      throw new Error(
        `Unknown option ${JSON.stringify(arg)}. Use --port=N, --image=REF, then -- and a command.`,
      );
  }
  return options;
};

/** `docker run` for a container whose data lives in memory and is never a volume. */
export const dockerRunArguments = ({ name, port, image, password }) => [
  "run",
  "--detach",
  "--pull=never",
  "--name",
  name,
  "--label",
  THROWAWAY_LABEL,
  "--tmpfs",
  `${DATA}:rw,size=1g`,
  "--publish",
  `127.0.0.1:${port}:5432`,
  "--env",
  `POSTGRES_PASSWORD=${password}`,
  "--env",
  "POSTGRES_USER=postgres",
  "--env",
  "POSTGRES_DB=postgres",
  image,
];

const docker = (args, options = {}) =>
  spawnSync("docker", args, { encoding: "utf8", timeout: 60_000, ...options });

const main = async () => {
  const options = parseThrowawayArguments(process.argv.slice(2));
  const name = `rehearsal-dev-postgres-${randomBytes(4).toString("hex")}`;
  const password = randomBytes(12).toString("hex");
  let removed = false;
  const remove = () => {
    if (removed) return;
    removed = true;
    const result = docker(["container", "rm", "--force", "--volumes", name]);
    if (result.status !== 0 && !/No such container/u.test(result.stderr))
      console.error(`Could not remove ${name}: ${result.stderr.trim()}`);
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.once(signal, () => {
      remove();
      process.exit(130);
    });
  process.once("exit", remove);

  const started = docker(dockerRunArguments({ name, password, ...options }));
  if (started.status !== 0) {
    removed = true;
    throw new Error(
      `docker run failed: ${started.stderr.trim()} Pull ${options.image} once yourself if it is missing; this script never pulls.`,
    );
  }
  const mounts = JSON.parse(
    docker(["container", "inspect", "--format", "{{json .Mounts}}", name])
      .stdout || "[]",
  );
  if (mounts.some((mount) => mount.Type === "volume"))
    throw new Error(`${name} has a Docker volume; refusing to continue.`);
  const deadline = Date.now() + 60_000;
  while (
    docker([
      "exec",
      name,
      "pg_isready",
      "-h",
      "127.0.0.1",
      "-U",
      "postgres",
      "-d",
      "postgres",
    ]).status !== 0
  ) {
    if (Date.now() > deadline)
      throw new Error(`${name} did not become ready within 60 seconds.`);
    await new Promise((done) => setTimeout(done, 500));
  }
  const url = `postgresql://postgres:${password}@127.0.0.1:${options.port}/postgres`;
  if (options.command.length) {
    const child = spawn(options.command[0], options.command.slice(1), {
      stdio: "inherit",
      env: { ...process.env, DATABASE_URL: url },
    });
    const code = await new Promise((done) =>
      child.once("exit", (status, signal) => done(status ?? (signal ? 1 : 0))),
    );
    remove();
    process.exit(code);
  }
  console.log(
    `Throwaway PostgreSQL ${name} is ready; it keeps no volume.\nDATABASE_URL=${url}\nPress Ctrl-C to remove it.`,
  );
  // A timer keeps the process, and so the container, alive until a signal removes it.
  setInterval(() => {}, 1 << 30);
};

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
