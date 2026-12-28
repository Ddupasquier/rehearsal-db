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
  MysqlTransportError,
  runMysqlCommand,
} from "../../../../dist/src/targets/mysql/mysql_process.mjs";
import { mysqlEnvironmentFile } from "../../../../dist/src/targets/mysql/mysql_server.mjs";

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

/** A small Docker: one container and one volume, labelled or not. */
const fakeDocker = ({
  container = null,
  volume = null,
  readiness = ["0"],
  ping = [true],
  exitsWhileStarting = false,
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
      return ok(String(state.container.running));
    }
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
