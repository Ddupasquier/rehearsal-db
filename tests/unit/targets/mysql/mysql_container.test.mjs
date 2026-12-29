import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createMysqlContainer,
  generateMysqlCredentials,
} from "../../../../dist/src/targets/mysql/mysql_container.mjs";
import {
  MYSQL_COMMAND_BUDGETS,
  MysqlCommandBudgetError,
  MysqlTransportError,
  runMysqlCommand,
} from "../../../../dist/src/targets/mysql/mysql_process.mjs";
import {
  MARIADB_ENGINE,
  MYSQL_ENGINE,
  mysqlEnvironmentFile,
} from "../../../../dist/src/targets/mysql/mysql_server.mjs";

const projectId = "shop";
const containerId = "c".repeat(64);
const credentials = {
  rootPassword: "r".repeat(48),
  database: "app",
  user: "rehearsal",
  password: "p".repeat(48),
};
const ok = (stdout = "") => ({ status: 0, signal: null, stdout, stderr: "" });
const failed = () => ({ status: 1, signal: null, stdout: "", stderr: "" });
const imageId = `sha256:${"e".repeat(64)}`;
const labelled = { labels: { "com.rehearsal-db.project": projectId } };
/** What Docker reports of the sandbox's container, as a native tool's target. */
const targetProjection = (running) => ({
  id: containerId,
  running,
  image: MYSQL_ENGINE.image,
  imageId,
  ports: {
    "3306/tcp": [{ HostIp: "127.0.0.1", HostPort: "33061" }],
    "33060/tcp": null,
  },
  mounts: [
    {
      Type: "volume",
      Name: "shop-mysql-data",
      Destination: "/var/lib/mysql",
      RW: true,
    },
  ],
});

/** A small Docker: one container and one volume, labelled or not. */
const fakeDocker = ({
  container = null,
  volume = null,
  readiness = ["0"],
  ping = [true],
  exitsWhileStarting = false,
  /** Changes what Docker reports of the container as a target, or replaces it. */
  target = (projection) => projection,
  imageInspect = () => ok(`${imageId}\n`),
} = {}) => {
  const state = { container, volume, calls: [], environmentAtRun: null };
  const readyAnswers = [...readiness];
  const pingAnswers = [...ping];
  const runCommand = async (command, args, options = {}) => {
    expect(command).toBe("docker");
    state.calls.push([...args]);
    const [first, second] = args;
    if (first === "info") return ok();
    if (first === "container" && second === "ls")
      return ok(state.container ? containerId : "");
    if (first === "volume" && second === "ls")
      return ok(state.volume ? "shop-mysql-data" : "");
    if (first === "container" && second === "inspect") {
      if (args[3] === "{{json .Config.Labels}}")
        return ok(JSON.stringify(state.container.labels));
      if (args[3].startsWith('{"id":')) {
        const reported = target(targetProjection(state.container.running));
        return typeof reported === "string"
          ? ok(reported)
          : ok(JSON.stringify(reported));
      }
      return ok(String(state.container.running));
    }
    if (first === "image" && second === "inspect") return imageInspect();
    if (first === "volume" && second === "inspect") {
      if (args[3] === "{{json .Labels}}")
        return ok(JSON.stringify(state.volume.labels));
      return ok(
        JSON.stringify({
          name: "shop-mysql-data",
          createdAt: "2026-12-27T00:00:00Z",
          driver: "local",
          labels: state.volume.labels,
        }),
      );
    }
    if (first === "volume" && second === "create") {
      const label = args[args.indexOf("--label") + 1].split("=");
      state.volume = { labels: { [label[0]]: label[1] } };
      return ok("shop-mysql-data");
    }
    if (first === "run") {
      const file = args[args.indexOf("--env-file") + 1];
      state.environmentAtRun = {
        text: fs.readFileSync(file, "utf8"),
        mode: fs.statSync(file).mode & 0o777,
      };
      state.container = {
        labels: { "com.rehearsal-db.project": projectId },
        running: true,
      };
      return ok(containerId);
    }
    if (first === "exec" && args.at(-1).includes("mysqladmin --protocol=TCP")) {
      return (pingAnswers.shift() ?? true) ? ok() : failed();
    }
    if (first === "exec") {
      expect(options.input).toBe("SELECT @@skip_networking;");
      if (exitsWhileStarting) state.container.running = false;
      const answer =
        readyAnswers.length > 1 ? readyAnswers.shift() : readyAnswers[0];
      return answer === null ? failed() : ok(`${answer}\n`);
    }
    if (first === "container" && second === "stop") {
      state.container.running = false;
      return ok();
    }
    if (first === "container" && second === "start") {
      state.container.running = true;
      return ok();
    }
    if (first === "container" && second === "rm") {
      state.container = null;
      return ok();
    }
    if (first === "volume" && second === "rm") {
      state.volume = null;
      return ok();
    }
    throw new Error(`Unexpected docker ${args.join(" ")}`);
  };
  return { state, runCommand };
};

let runtimeWorkdir;
beforeEach(() => {
  runtimeWorkdir = fs.mkdtempSync(join(tmpdir(), "rehearsal-mysql-unit-"));
});
afterEach(() => fs.rmSync(runtimeWorkdir, { recursive: true, force: true }));

const sandbox = (docker, overrides = {}) =>
  createMysqlContainer({
    runCommand: docker.runCommand,
    projectId,
    runtimeWorkdir,
    port: 33061,
    sleep: async () => {},
    pollMilliseconds: 1,
    ...overrides,
  });

describe("MySQL sandbox container", () => {
  it("creates a labelled volume, starts from a one-use owner-only file and waits for the real server", async () => {
    const docker = fakeDocker({ readiness: ["1", null, "0"] });
    await expect(sandbox(docker).start(credentials)).resolves.toEqual({
      container: "shop-mysql",
      port: 33061,
    });
    const commands = docker.state.calls.map((args) =>
      args.slice(0, 2).join(" "),
    );
    expect(commands.slice(0, 5)).toEqual([
      "info",
      "container ls",
      "volume ls",
      "volume create",
      expect.stringMatching(/^run /u),
    ]);
    expect(docker.state.calls[3]).toEqual([
      "volume",
      "create",
      "--label",
      "com.rehearsal-db.project=shop",
      "shop-mysql-data",
    ]);
    expect(docker.state.environmentAtRun).toEqual({
      text: mysqlEnvironmentFile(credentials),
      mode: 0o600,
    });
    expect(fs.readdirSync(runtimeWorkdir)).toEqual([]);
    const probes = docker.state.calls.filter(
      (args) => args[0] === "exec" && !args.at(-1).includes("--protocol=TCP"),
    );
    expect(probes).toHaveLength(3);
    expect(
      docker.state.calls.some((args) => args.join(" ").includes("--password")),
    ).toBe(false);
    expect(docker.state.calls.flat().join(" ")).not.toContain("r".repeat(48));
  });

  it("refuses to start over an existing container or volume and creates nothing", async () => {
    for (const existing of [
      {
        container: {
          labels: { "com.rehearsal-db.project": projectId },
          running: true,
        },
      },
      { volume: { labels: { "com.rehearsal-db.project": "someone-else" } } },
    ]) {
      const docker = fakeDocker(existing);
      await expect(sandbox(docker).start(credentials)).rejects.toThrow(
        "already exists for this project",
      );
      expect(docker.state.calls.map((args) => args[1])).not.toContain("create");
      expect(docker.state.calls.map((args) => args[0])).not.toContain("run");
    }
  });

  it("removes what it created when the server exits while starting", async () => {
    const docker = fakeDocker({ readiness: [null], exitsWhileStarting: true });
    await expect(sandbox(docker).start(credentials)).rejects.toThrow(
      "exited while starting",
    );
    expect(docker.state.container).toBeNull();
    expect(docker.state.volume).toBeNull();
    expect(fs.readdirSync(runtimeWorkdir)).toEqual([]);
  });

  it("gives up after its readiness budget and removes what it created", async () => {
    let clock = 0;
    const docker = fakeDocker({ readiness: ["1"] });
    await expect(
      sandbox(docker, {
        readinessMilliseconds: 5,
        now: () => clock,
        sleep: async () => {
          clock += 2;
        },
      }).start(credentials),
    ).rejects.toThrow("did not become ready in time");
    expect(docker.state.container).toBeNull();
    expect(docker.state.volume).toBeNull();
  });

  it("waits for the application user to answer over TCP", async () => {
    const docker = fakeDocker({ readiness: ["0"], ping: [false, false, true] });
    await sandbox(docker).start(credentials);
    const pings = docker.state.calls.filter((args) =>
      args.at(-1).includes("--protocol=TCP"),
    );
    expect(pings).toHaveLength(3);
    expect(pings[0].at(-1)).toContain('MYSQL_PWD="$MYSQL_PASSWORD"');
  });

  it("removes a stale environment file instead of keeping its secrets", async () => {
    fs.writeFileSync(
      join(runtimeWorkdir, "mysql.env"),
      "MYSQL_ROOT_PASSWORD=old\n",
    );
    const docker = fakeDocker();
    await sandbox(docker).start(credentials);
    expect(docker.state.environmentAtRun.text).not.toContain("old");
    expect(fs.readdirSync(runtimeWorkdir)).toEqual([]);
  });

  it("reports absent, running and stopped, and stops and resumes only its own container", async () => {
    const docker = fakeDocker();
    const container = sandbox(docker);
    await expect(container.inspectState()).resolves.toBe("absent");
    await container.start(credentials);
    await expect(container.inspectState()).resolves.toBe("running");
    await container.stop();
    expect(docker.state.calls.at(-1)).toEqual([
      "container",
      "stop",
      "--time",
      "30",
      containerId,
    ]);
    await expect(container.inspectState()).resolves.toBe("stopped");
    await container.resume("app");
    await expect(container.inspectState()).resolves.toBe("running");
    await container.remove();
    expect(docker.state.container).toBeNull();
    expect(docker.state.volume).toBeNull();
  });

  it("refuses a container with the sandbox's name that another project or tool owns", async () => {
    const docker = fakeDocker({
      container: {
        labels: { "com.rehearsal-db.project": "other" },
        running: true,
      },
    });
    const container = sandbox(docker);
    await expect(container.inspectState()).rejects.toThrow("ownership");
    await expect(container.stop()).rejects.toThrow("ownership");
    await expect(container.remove()).rejects.toThrow("ownership");
    expect(docker.state.container).not.toBeNull();
  });

  describe("as the target a native tool may reach", () => {
    const running = (options = {}) =>
      fakeDocker({
        container: { ...labelled, running: true },
        volume: labelled,
        ...options,
      });
    const BINDING =
      "Native MySQL execution requires the exact running owned container, image, loopback port and data-volume binding; no fallback was attempted.";

    it("returns the id of its own running container, proven by image, port and volume", async () => {
      const docker = running();
      await expect(sandbox(docker).assertOwnedTarget()).resolves.toBe(
        containerId,
      );
      const inspections = docker.state.calls.filter(
        (args) => args[1] === "inspect",
      );
      expect(inspections.at(-2)).toEqual([
        "container",
        "inspect",
        "--format",
        '{"id":{{json .Id}},"running":{{json .State.Running}},"image":{{json .Config.Image}},"imageId":{{json .Image}},"ports":{{json .NetworkSettings.Ports}},"mounts":{{json .Mounts}}}',
        containerId,
      ]);
      expect(inspections.at(-1)).toEqual([
        "image",
        "inspect",
        "--format",
        "{{.Id}}",
        MYSQL_ENGINE.image,
      ]);
      // Nothing is started, stopped, created or removed to find out.
      expect(
        docker.state.calls.every((args) => ["ls", "inspect"].includes(args[1])),
      ).toBe(true);
    });

    it("refuses when the container or its volume is not there, naming the engine", async () => {
      for (const docker of [
        fakeDocker(),
        fakeDocker({ container: { ...labelled, running: true } }),
        fakeDocker({ volume: labelled }),
      ])
        await expect(sandbox(docker).assertOwnedTarget()).rejects.toThrow(
          "Native MySQL resources are unconfirmed.",
        );
      await expect(
        sandbox(fakeDocker(), { engine: MARIADB_ENGINE }).assertOwnedTarget(),
      ).rejects.toThrow("Native MariaDB resources are unconfirmed.");
    });

    it("refuses another project's container or volume under the sandbox's names", async () => {
      const foreign = { labels: { "com.rehearsal-db.project": "other" } };
      for (const docker of [
        fakeDocker({
          container: { ...foreign, running: true },
          volume: labelled,
        }),
        fakeDocker({
          container: { ...labelled, running: true },
          volume: foreign,
        }),
      ]) {
        await expect(sandbox(docker).assertOwnedTarget()).rejects.toThrow();
        expect(docker.state.calls.some((args) => args[0] === "image")).toBe(
          false,
        );
      }
    });

    it.each([
      ["a stopped container", (x) => ({ ...x, running: false })],
      ["another container's id", (x) => ({ ...x, id: "d".repeat(64) })],
      ["another image", (x) => ({ ...x, image: "mysql:8.4" })],
      [
        "an image that resolves elsewhere",
        (x) => ({ ...x, imageId: `sha256:${"f".repeat(64)}` }),
      ],
      [
        "a port open to the network",
        (x) => ({
          ...x,
          ports: { "3306/tcp": [{ HostIp: "0.0.0.0", HostPort: "33061" }] },
        }),
      ],
      [
        "another host port",
        (x) => ({
          ...x,
          ports: { "3306/tcp": [{ HostIp: "127.0.0.1", HostPort: "3306" }] },
        }),
      ],
      [
        "PostgreSQL's port",
        (x) => ({ ...x, ports: { "5432/tcp": x.ports["3306/tcp"] } }),
      ],
      [
        "another volume",
        (x) => ({ ...x, mounts: [{ ...x.mounts[0], Name: "other-data" }] }),
      ],
      [
        "a second mount",
        (x) => ({
          ...x,
          mounts: [...x.mounts, { Type: "bind", Destination: "/host" }],
        }),
      ],
      [
        "a volume mounted elsewhere",
        (x) => ({
          ...x,
          mounts: [{ ...x.mounts[0], Destination: "/var/lib/postgresql/data" }],
        }),
      ],
      ["an answer that is not JSON", () => "PRIVATE_OUTPUT"],
      ["no answer", () => ""],
    ])("refuses %s", async (_name, target) => {
      const error = await sandbox(running({ target }))
        .assertOwnedTarget()
        .catch((caught) => caught);
      expect(error.message).toBe(BINDING);
    });

    it("refuses when Docker gives the pinned image no id, and keeps a lost transport what it is", async () => {
      await expect(
        sandbox(running({ imageInspect: () => ok("") })).assertOwnedTarget(),
      ).rejects.toThrow(BINDING);
      const lost = new MysqlTransportError();
      await expect(
        sandbox(
          running({
            imageInspect: () => {
              throw lost;
            },
          }),
        ).assertOwnedTarget(),
      ).rejects.toBe(lost);
    });
  });

  it("refuses to stop or resume a sandbox that is gone", async () => {
    const container = sandbox(fakeDocker());
    await expect(container.stop()).rejects.toThrow(
      "missing; reset recreates it",
    );
    await expect(container.resume("app")).rejects.toThrow("missing");
  });
});

describe("MySQL credentials", () => {
  it("generates letters-and-digits passwords the environment file accepts", () => {
    const generated = generateMysqlCredentials({
      database: "app",
      user: "rehearsal",
    });
    expect(generated.rootPassword).toMatch(/^[a-f0-9]{48}$/u);
    expect(generated.password).toMatch(/^[a-f0-9]{48}$/u);
    expect(generated.password).not.toBe(generated.rootPassword);
    expect(mysqlEnvironmentFile(generated)).toContain("MYSQL_DATABASE=app\n");
  });
});

describe("MySQL command transport", () => {
  const run = (result, options = {}) =>
    runMysqlCommand("docker", ["info"], {
      cwd: process.cwd(),
      runProcessImplementation: async () => result,
      ...options,
    });

  it("returns a successful result and a tolerated failure", async () => {
    await expect(run(ok("ready"))).resolves.toMatchObject({ stdout: "ready" });
    await expect(run(failed(), { allowFailure: true })).resolves.toMatchObject({
      status: 1,
    });
  });

  it("treats a failure, signal or spawn error as an unconfirmed transport", async () => {
    for (const result of [
      failed(),
      { ...ok(), signal: "SIGTERM", status: null },
      { ...ok(), error: new Error("spawn docker ENOENT") },
    ])
      await expect(run(result)).rejects.toBeInstanceOf(MysqlTransportError);
  });

  it("refuses a budget above its purpose's limit", async () => {
    await expect(
      run(ok(), { timeoutMilliseconds: MYSQL_COMMAND_BUDGETS.metadata + 1 }),
    ).rejects.toBeInstanceOf(MysqlTransportError);
  });

  it("names a client still running when its budget ended, and only that, as a budget error", async () => {
    // The client ends only when it is stopped, as a signalled process does.
    const stoppedClient = ({ signal }) =>
      new Promise((resolve) =>
        signal.addEventListener(
          "abort",
          () => resolve({ ...ok(), signal: "SIGTERM", status: null }),
          { once: true },
        ),
      );
    const expired = await runMysqlCommand("docker", ["exec"], {
      cwd: process.cwd(),
      purpose: "migration",
      timeoutMilliseconds: 25,
      runProcessImplementation: stoppedClient,
    }).catch((error) => error);
    expect(expired).toBeInstanceOf(MysqlCommandBudgetError);
    expect(expired).toMatchObject({
      name: "MysqlCommandBudgetError",
      purpose: "migration",
      budgetMilliseconds: 25,
    });
    // Still a transport failure with the same words: the server may yet finish.
    expect(expired).toBeInstanceOf(MysqlTransportError);
    expect(expired.message).toBe(new MysqlTransportError().message);

    const interrupted = new AbortController();
    const cancelled = runMysqlCommand("docker", ["exec"], {
      cwd: process.cwd(),
      purpose: "migration",
      timeoutMilliseconds: 5_000,
      signal: interrupted.signal,
      runProcessImplementation: stoppedClient,
    }).catch((error) => error);
    interrupted.abort();
    for (const other of [
      await cancelled,
      await run({ ...ok(), signal: "SIGKILL", status: null }).catch(
        (error) => error,
      ),
      await run(failed()).catch((error) => error),
    ]) {
      expect(other).toBeInstanceOf(MysqlTransportError);
      expect(other).not.toBeInstanceOf(MysqlCommandBudgetError);
    }
  });

  it("gives the docker client a database client's password and no other variable", async () => {
    const seen = [];
    const capture = {
      runProcessImplementation: async ({ env }) => {
        seen.push(env);
        return ok();
      },
    };
    const ambient = process.env.MYSQL_PWD;
    process.env.MYSQL_PWD = "ambient";
    try {
      await run(ok(), capture);
      await run(ok(), {
        ...capture,
        environment: { MYSQL_PWD: "a".repeat(64) },
      });
    } finally {
      if (ambient === undefined) delete process.env.MYSQL_PWD;
      else process.env.MYSQL_PWD = ambient;
    }
    // Nothing is inherited: only the password a caller hands over is forwarded.
    expect(seen[0].MYSQL_PWD).toBeUndefined();
    expect(seen[1].MYSQL_PWD).toBe("a".repeat(64));
    expect(seen[1].PATH).toBe(seen[0].PATH);
    for (const environment of [
      { DOCKER_HOST: "tcp://192.0.2.1:2375" },
      { MYSQL_PWD: "a".repeat(64), DOCKER_HOST: "tcp://192.0.2.1:2375" },
      { MYSQL_PWD: "a".repeat(64), PATH: "/elsewhere" },
      { MYSQL_PWD: "" },
      { MYSQL_PWD: "two words" },
      { MYSQL_PWD: "a".repeat(129) },
      { MYSQL_PWD: 7 },
      {},
    ])
      await expect(
        run(ok(), { ...capture, environment }),
      ).rejects.toBeInstanceOf(MysqlTransportError);
    expect(seen).toHaveLength(2);
  });
});
