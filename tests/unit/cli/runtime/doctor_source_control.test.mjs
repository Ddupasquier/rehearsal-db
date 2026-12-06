import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({ topology: null }));
vi.mock("../../../../dist/src/shared/host_platform.mjs", () => ({
  inspectHostPlatform: async () => ({ supported: true, detail: "synthetic" }),
}));
vi.mock(
  "../../../../dist/src/runtime/lifecycle/topology.mjs",
  async (importOriginal) => ({
    ...(await importOriginal()),
    loadRuntimeTopology: async () => boundary.topology,
  }),
);
vi.mock(
  "../../../../dist/src/runtime/lifecycle/plan.mjs",
  async (importOriginal) => ({
    ...(await importOriginal()),
    runRehearsalDoctor: async () => ({
      state: "READY",
      checks: [
        {
          id: "configuration",
          label: "Configuration",
          status: "pass",
          detail: "Valid.",
        },
      ],
      ambientHostedVariables: { presentButQuarantined: [] },
    }),
  }),
);

import { runRuntimeStackDoctor } from "../../../../dist/src/cli/runtime/runtime_planning.mjs";
import { renderDoctor } from "../../../../dist/src/cli/presentation/renderers.mjs";
import { ensureArtifactDirectory } from "../../../../dist/src/shared/artifact_directory.mjs";

const gitAvailable = spawnSync("git", ["--version"]).status === 0;
const roots = [];
const savedEnvironment = {
  HOME: process.env.HOME,
  XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
};
afterEach(async () => {
  for (const [key, value] of Object.entries(savedEnvironment))
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

const repository = async (...targets) => {
  const root = await mkdtemp(join(tmpdir(), "doctor-source-control-"));
  roots.push(root);
  const home = join(root, "home"),
    project = join(root, "project");
  await mkdir(home);
  await mkdir(project);
  // Doctor inherits HOME; keep the developer's global Git ignore rules out.
  process.env.HOME = home;
  delete process.env.XDG_CONFIG_HOME;
  const git = (...args) => {
    const result = spawnSync("git", args, {
      cwd: project,
      env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" },
      encoding: "utf8",
    });
    if (result.status !== 0)
      throw new Error(`git ${args[0]} failed: ${result.stderr}`);
  };
  git("init", "--quiet");
  boundary.topology = {
    projectRoot: project,
    targets: targets.map((name) => ({
      name,
      configPath: join(project, name, "rehearsal.config.mjs"),
      paths: {
        artifactDirectory:
          name === "primary"
            ? join(project, ".rehearsal")
            : join(project, name, ".rehearsal"),
      },
    })),
  };
  return { project, git };
};

describe.skipIf(!gitAvailable)("doctor source-control warnings", () => {
  it("adds advisory warnings without changing readiness", async () => {
    const f = await repository("primary");
    await mkdir(join(f.project, ".rehearsal"));
    await writeFile(join(f.project, ".rehearsal", "data.ndjson"), "{}\n");
    f.git("add", "--force", ".rehearsal");

    const report = await runRuntimeStackDoctor({ projectRoot: f.project });
    expect(report.state).toBe("READY");
    expect(report.checks.map((check) => check.status)).toEqual(["pass"]);
    expect(report.sourceControl.warnings.map((warning) => warning.id)).toEqual([
      "artifact-directory-tracked",
      "artifact-directory-not-ignored",
    ]);

    const output = renderDoctor(report, "normal");
    expect(output).toContain(
      "! Git tracks files in .rehearsal, where Rehearsal keeps local data copies.\n  Try: Run git rm -r --cached .rehearsal to stop tracking them (your local files stay), then commit.",
    );
    expect(output).toContain(
      "! Git does not ignore .rehearsal, where Rehearsal keeps local data copies.\n  Try: Add .rehearsal/ to your .gitignore so these files are never committed.",
    );
    expect(output).not.toContain("data.ndjson");
    expect(output).toMatch(/\nREADY\n/u);
  });

  it("checks every target and omits the field when data stays out of Git", async () => {
    const f = await repository("primary", "billing");
    ensureArtifactDirectory(join(f.project, ".rehearsal"));
    ensureArtifactDirectory(join(f.project, "billing", ".rehearsal"));
    await writeFile(join(f.project, "billing", ".rehearsal", "x.json"), "{}");

    const clean = await runRuntimeStackDoctor({ projectRoot: f.project });
    expect(clean.state).toBe("READY");
    expect(clean.checks.map((check) => check.id)).toEqual([
      "primary:configuration",
      "billing:configuration",
    ]);
    expect(clean).not.toHaveProperty("sourceControl");
    expect(renderDoctor(clean, "normal")).not.toContain("!");

    f.git("add", "--force", "billing/.rehearsal/x.json");
    const tracked = await runRuntimeStackDoctor({ projectRoot: f.project });
    expect(tracked.sourceControl.warnings).toEqual([
      expect.objectContaining({
        id: "artifact-directory-tracked",
        directory: "billing/.rehearsal",
      }),
    ]);
  });
});
