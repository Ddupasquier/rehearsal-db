import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCleanProcessEnvironment } from "../../../dist/src/shared/process_environment.mjs";
import { DOCKER_UNAVAILABLE_GUIDANCE } from "../../../dist/src/runtime/engines/docker_availability.mjs";

const cli = fileURLToPath(
  new URL("../../../dist/src/cli/rehearsal.mjs", import.meta.url),
);
const configurationUrl = pathToFileURL(
  fileURLToPath(
    new URL("../../../dist/src/project/configuration.mjs", import.meta.url),
  ),
).href;
let root;
let fakeDocker;

// PATH never holds a real docker: either none, or a script that answers context
// metadata and fails every engine call the way a stopped engine does.
const doctor = (path) => {
  const result = spawnSync(process.execPath, [cli, "doctor", "--json"], {
    cwd: join(root, "project"),
    encoding: "utf8",
    timeout: 60_000,
    env: createCleanProcessEnvironment({
      overrides: {
        PATH: path,
        REHEARSAL_USER_STATE_DIRECTORY: join(root, "state"),
      },
    }),
  });
  const data = JSON.parse(result.stdout).data;
  return {
    engines: data.containerEngines,
    check: (id) => data.checks.find((check) => check.id === id),
  };
};

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "rehearsal-doctor-docker-"));
  const project = join(root, "project");
  fakeDocker = join(root, "bin");
  await Promise.all([
    mkdir(join(project, "database/migrations"), { recursive: true }),
    mkdir(join(root, "state"), { recursive: true }),
    mkdir(fakeDocker, { recursive: true }),
  ]);
  await writeFile(
    join(project, "package.json"),
    JSON.stringify({ name: "doctor-docker-fixture", private: true }),
  );
  await writeFile(
    join(project, "rehearsal.config.mjs"),
    `import { defineRehearsalConfig } from ${JSON.stringify(configurationUrl)};
export default defineRehearsalConfig({
  schemaVersion: 1,
  project: { name: "doctor-docker-fixture" },
  postgresql: { migrationDirectory: "database/migrations", runtimeWorkdir: ".rehearsal/runtime", image: "postgres:17-alpine", database: "postgres", user: "postgres" },
  baseline: { artifactDirectory: ".rehearsal", sanitizationPolicy: "infrastructure/rehearsal/sanitization-policy.json" },
  application: { requiredServices: ["database"], startCommand: "npm run dev", proofCommand: "npm test", environmentFile: ".rehearsal/runtime.env" },
  runtime: { target: "postgresql", applicationUrl: "http://localhost:5175", projectId: "doctor-docker-fixture", databasePort: 58372 },
});
`,
  );
  const docker = join(fakeDocker, "docker");
  await writeFile(
    docker,
    `#!/bin/sh
case "$1 $2" in
  "context ls") case "$*" in *Endpoint*) echo '{"Name":"default","Endpoint":"unix:///nonexistent/rehearsal-test.sock"}';; *) echo default;; esac; exit 0;;
  "context show") echo default; exit 0;;
  "context inspect") case "$*" in *TLSMaterial*) echo false;; *) echo '"unix:///nonexistent/rehearsal-test.sock"';; esac; exit 0;;
esac
echo "Cannot connect to the Docker daemon at unix:///nonexistent/rehearsal-test.sock. Is the docker daemon running?" >&2
exit 1
`,
  );
  await chmod(docker, 0o755);
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

// Native Windows is an unsupported host, so doctor never reaches engine discovery there.
describe.skipIf(process.platform === "win32")(
  "doctor without a usable Docker engine",
  () => {
    it("names a missing docker command and how to install one", () => {
      const { engines, check } = doctor(dirname(process.execPath));
      expect(engines.unavailableReason).toBe("cli_missing");
      expect(check("docker")).toMatchObject({
        status: "fail",
        detail: DOCKER_UNAVAILABLE_GUIDANCE.cli_missing.detail,
        remediation: DOCKER_UNAVAILABLE_GUIDANCE.cli_missing.remediation,
      });
      expect(check("postgresql-image")).toMatchObject({
        status: "fail",
        detail: "Needs a running Docker engine; see Docker-compatible runtime.",
      });
    });

    it("names an installed engine that is not running and how to start it", () => {
      const { engines, check } = doctor(
        `${fakeDocker}${delimiter}${dirname(process.execPath)}`,
      );
      expect(engines.unavailableReason).toBe("engine_not_running");
      expect(check("docker")).toMatchObject({
        status: "fail",
        detail: DOCKER_UNAVAILABLE_GUIDANCE.engine_not_running.detail,
        remediation: DOCKER_UNAVAILABLE_GUIDANCE.engine_not_running.remediation,
      });
    });
  },
);
