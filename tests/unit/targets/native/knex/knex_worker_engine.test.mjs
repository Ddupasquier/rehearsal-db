import { expect, it, vi, afterEach } from "vitest";
const state = vi.hoisted(() => ({
  calls: [],
  selections: [],
  missing: false,
  worker: false,
  remote: false,
  capabilities: null,
  image: null,
  failure: null,
}));
vi.mock(
  "../../../../../dist/src/runtime/engines/local_docker_context.mjs",
  () => ({
    assertLocalDockerContext: (options) => {
      state.selections.push(options);
      if (state.remote) throw Error("Remote refused");
      return {
        context: "private",
        endpoint: "unix:///external/owned/docker.sock",
        dockerConfig: "/external/owned/docker-config",
      };
    },
    runtimeDockerEnvironment: () => ({
      DOCKER_CONFIG: "/external/owned/docker-config",
      DOCKER_HOST: "unix:///external/owned/docker.sock",
    }),
    runtimeDockerContext: () => "private",
    scopedDockerEnvironment: () => ({
      DOCKER_CONFIG: "/external/owned/docker-config",
      DOCKER_HOST: "unix:///external/owned/docker.sock",
    }),
  }),
);
vi.mock("node:child_process", () => ({
  spawnSync: (command, args, options) => {
    state.calls.push({ command, args, env: options.env });
    let stdout = "",
      status = 0;
    const tail = args.slice(2);
    if (state.failure && tail[0] === state.failure.command)
      return {
        status: 125,
        stdout: "",
        stderr: state.failure.stderr,
        error: state.failure.error,
      };
    if (tail.join(" ") === "info --format {{.ID}}") stdout = "owned-daemon";
    else if (tail.join(" ") === "info --format {{json .}}")
      stdout = JSON.stringify(
        state.capabilities ?? {
          ID: "owned-daemon",
          OSType: "linux",
          Architecture: "aarch64",
          MemoryLimit: true,
          SwapLimit: true,
          PidsLimit: true,
          CpuCfsQuota: true,
          SecurityOptions: ["name=seccomp,profile=builtin"],
        },
      );
    else if (tail[0] === "ps") stdout = state.worker ? "a".repeat(64) : "";
    else if (tail[0] === "image" && tail[1] === "inspect") {
      status = state.missing ? 1 : 0;
      stdout = JSON.stringify([
        {
          Architecture: "arm64",
          Os: "linux",
          Id: "sha256:683727a317323c89635f1c9584c722c91dbfa0741cbfb9e2468162867aaf31f7",
          Config: { Env: ["NODE_VERSION=24.21.0"] },
          ...state.image,
        },
      ]);
    } else throw Error("Unallowlisted Docker call");
    return {
      status,
      stdout,
      stderr: "PRIVATE_PROVIDER_CANARY",
      error: undefined,
    };
  },
}));
import { inspectKnexWorkerEngine } from "../../../../../dist/src/targets/native/knex/knex_worker_engine.mjs";
import {
  KNEX_WORKER_INDEX_DIGEST,
  KNEX_WORKER_PLATFORM_IMAGES,
  KNEX_WORKER_POLICY,
} from "../../../../../dist/src/runtime/migrations/native/knex/knex_isolation_contract.mjs";
afterEach(() => {
  state.calls = [];
  state.selections = [];
  state.missing = state.worker = state.remote = false;
  state.capabilities = null;
  state.image = null;
  state.failure = null;
});
const UNSHARED =
  "docker: Error response from daemon: invalid mount config for type \"bind\": bind source path does not exist: /PRIVATE_PATH_CANARY/.rehearsal/runtime/.knex-worker-0/inputs\nRun 'docker create --help' for more information\n";
const failedCall = (docker, args) => {
  try {
    docker(args);
  } catch (error) {
    return error;
  }
  throw Error("The Docker call did not fail");
};
it("names a create the engine refuses because it cannot see a mounted folder, without the path", () => {
  const { docker } = inspectKnexWorkerEngine({
    cwd: "/external/project",
    projectId: "test-project",
  });
  state.failure = { command: "create", stderr: UNSHARED };
  const error = failedCall(docker, ["create", "--pull=never"]);
  expect(error.code).toBe("KNEX_WORKER_UNSHARED_SOURCE");
  expect(error.message).toMatch(/cannot see a folder the worker mounts/);
  expect(JSON.stringify({ message: error.message, ...error })).not.toContain(
    "PRIVATE_PATH_CANARY",
  );
});
it("keeps the general refusal for other create failures, failed launches, oversized output and other commands", () => {
  const { docker } = inspectKnexWorkerEngine({
    cwd: "/external/project",
    projectId: "test-project",
  });
  for (const failure of [
    {
      command: "create",
      stderr:
        "docker: Error response from daemon: Conflict. The container name is already in use.",
    },
    {
      command: "create",
      stderr: UNSHARED,
      error: Object.assign(Error("spawnSync docker ETIMEDOUT"), {
        code: "ETIMEDOUT",
      }),
    },
    { command: "create", stderr: "x".repeat(4096) + UNSHARED },
    { command: "start", stderr: UNSHARED },
  ]) {
    state.failure = failure;
    const error = failedCall(docker, [failure.command, "--pull=never"]);
    expect(error.code).toBeUndefined();
    expect(error.message).toMatch(/no image was pulled/);
  }
});
it("admits the pinned index as the image ID that Docker's containerd image store reports", () => {
  expect(
    KNEX_WORKER_POLICY.image.endsWith(`@${KNEX_WORKER_INDEX_DIGEST}`),
  ).toBe(true);
  state.image = { Id: KNEX_WORKER_INDEX_DIGEST };
  const result = inspectKnexWorkerEngine({
    cwd: "/external/project",
    projectId: "test-project",
  });
  expect(result.imageId).toBe(KNEX_WORKER_INDEX_DIGEST);
  expect(
    state.calls.every(
      (c) =>
        !["create", "run", "start", "rm", "pull", "tag"].includes(c.args[2]),
    ),
  ).toBe(true);
});
it("refuses any other image ID, the other platform's config, architecture, OS or Node version", () => {
  for (const image of [
    { Id: `sha256:${"e".repeat(64)}` },
    { Id: KNEX_WORKER_PLATFORM_IMAGES.amd64.manifest },
    { Id: KNEX_WORKER_PLATFORM_IMAGES.arm64.manifest },
    { Id: KNEX_WORKER_PLATFORM_IMAGES.amd64.config },
    { Id: KNEX_WORKER_INDEX_DIGEST, Architecture: "amd64" },
    { Id: KNEX_WORKER_INDEX_DIGEST, Os: "windows" },
    { Id: KNEX_WORKER_INDEX_DIGEST, Config: { Env: ["NODE_VERSION=22.0.0"] } },
  ]) {
    state.image = image;
    expect(() => inspectKnexWorkerEngine({ cwd: "/external/project" })).toThrow(
      /no image was pulled/,
    );
  }
});
it("pins all preflight probes to exact local endpoint/config and makes no mutation", () => {
  const result = inspectKnexWorkerEngine({
    cwd: "/external/project",
    projectId: "test-project",
  });
  expect(result.imageId).toBe(
    "sha256:683727a317323c89635f1c9584c722c91dbfa0741cbfb9e2468162867aaf31f7",
  );
  expect(
    state.selections.every(
      (s) =>
        s.context === "private" &&
        s.inheritedEnvironment.DOCKER_CONFIG ===
          "/external/owned/docker-config",
    ),
  ).toBe(true);
  for (const call of state.calls) {
    expect(call.args.slice(0, 2)).toEqual([
      "--host",
      "unix:///external/owned/docker.sock",
    ]);
    expect(call.env.DOCKER_CONFIG).toBe("/external/owned/docker-config");
    expect(["info", "ps", "image"]).toContain(call.args[2]);
  }
});
it("missing image and existing owned worker refuse without role/data/container mutations", () => {
  state.missing = true;
  expect(() =>
    inspectKnexWorkerEngine({
      cwd: "/external/project",
      projectId: "test-project",
    }),
  ).toThrow(/no runtime data/);
  expect(JSON.stringify(state.calls)).not.toContain("PRIVATE_PROVIDER_CANARY");
  state.missing = false;
  state.worker = true;
  expect(() =>
    inspectKnexWorkerEngine({
      cwd: "/external/project",
      projectId: "test-project",
    }),
  ).toThrow(/prior project Knex worker/);
  expect(
    state.calls.every(
      (c) =>
        !["create", "run", "start", "rm", "pull", "exec"].includes(c.args[2]),
    ),
  ).toBe(true);
});
it("remote selection refuses before daemon/image calls", () => {
  state.remote = true;
  expect(() => inspectKnexWorkerEngine({ cwd: "/external/project" })).toThrow(
    /Remote/,
  );
  expect(state.calls).toEqual([]);
});
it("unknown enforcement or unsupported daemon refuses instead of executing on host", () => {
  state.capabilities = {
    ID: "owned-daemon",
    OSType: "windows",
    Architecture: "aarch64",
    MemoryLimit: true,
  };
  expect(() => inspectKnexWorkerEngine({ cwd: "/external/project" })).toThrow();
  expect(state.calls.every((c) => c.args[2] === "info")).toBe(true);
});
