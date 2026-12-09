import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCleanProcessEnvironment } from "../../../dist/src/shared/process_environment.mjs";

const cli = fileURLToPath(
  new URL("../../../dist/src/cli/rehearsal.mjs", import.meta.url),
);
const configurationModuleUrl = pathToFileURL(
  fileURLToPath(
    new URL("../../../dist/src/project/configuration.mjs", import.meta.url),
  ),
).href;
// What `import "dotenv/config"` prints with dotenv 17, plus a raw write.
const dotenvLine = "[dotenv@17.2.3] injecting env (0) from .env";
const rawLine = "config wrote this directly";
let directory;

// PATH holds only Node, so doctor finds no container engine or Supabase CLI
// and never talks to a shared engine.
const invoke = (args) =>
  spawnSync(process.execPath, [cli, ...args], {
    cwd: directory,
    encoding: "utf8",
    timeout: 30_000,
    env: createCleanProcessEnvironment({
      overrides: { PATH: dirname(process.execPath) },
    }),
  });

const expectMovedToStderr = (result) => {
  expect(result.stdout).not.toContain(dotenvLine);
  expect(result.stdout).not.toContain(rawLine);
  expect(result.stderr).toContain(dotenvLine);
  expect(result.stderr).toContain(rawLine);
  const warnings = result.stderr.match(
    /Warning: rehearsal\.config\.mjs printed \d+ bytes to stdout while loading/gu,
  );
  expect(warnings).toHaveLength(1);
};

describe("a project config that prints to stdout", () => {
  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "rehearsal-config-stdout-"));
    await Promise.all([
      mkdir(join(directory, "supabase/migrations"), { recursive: true }),
      mkdir(join(directory, "infrastructure/rehearsal/supabase"), {
        recursive: true,
      }),
    ]);
    await writeFile(
      join(directory, "package.json"),
      JSON.stringify({ name: "config-stdout-fixture", private: true }),
    );
    await writeFile(
      join(directory, "rehearsal.config.mjs"),
      `console.log(${JSON.stringify(dotenvLine)});
process.stdout.write(${JSON.stringify(`${rawLine}\n`)});
import { defineRehearsalConfig } from ${JSON.stringify(configurationModuleUrl)};
export default defineRehearsalConfig({
	schemaVersion: 1,
	project: { name: "config-stdout-fixture" },
	supabase: {
		workdir: ".",
		migrationDirectory: "supabase/migrations",
		rehearsalConfig: "infrastructure/rehearsal/supabase/config.toml",
		runtimeWorkdir: ".rehearsal/runtime",
	},
	baseline: {
		artifactDirectory: ".rehearsal",
		sanitizationPolicy: "infrastructure/rehearsal/policy.json",
	},
	application: { startCommand: "npm run dev", proofCommand: "npm test" },
	runtime: {
		applicationUrl: "http://localhost:5175",
		projectId: "config-stdout-fixture",
		apiPort: 58421,
		databasePort: 58422,
		studioPort: 58423,
	},
	safety: { hostedAccess: "disabled", outboundNetwork: "deny" },
});
`,
    );
  });

  afterAll(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
  });

  it("keeps configuration --json parseable", () => {
    const result = invoke(["configuration", "--json"]);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      schemaVersion: 1,
      command: "configuration",
      status: "success",
    });
    expectMovedToStderr(result);
  });

  it("keeps doctor --json parseable", () => {
    const result = invoke(["doctor", "--json"]);
    expect(result.error).toBeUndefined();
    expect([0, 1]).toContain(result.status);
    const report = JSON.parse(result.stdout);
    expect(report).toMatchObject({ schemaVersion: 1, command: "doctor" });
    expect(report.data.checks.length).toBeGreaterThan(0);
    expectMovedToStderr(result);
  });

  it("keeps the human result on stdout and the config output on stderr", () => {
    const result = invoke(["configuration"]);
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/^CONFIGURATION — READ ONLY/u);
    expectMovedToStderr(result);
  });
});
