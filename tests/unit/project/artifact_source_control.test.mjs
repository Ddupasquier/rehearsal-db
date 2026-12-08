import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectArtifactSourceControl } from "../../../dist/src/project/artifact_source_control.mjs";
import { ensureArtifactDirectory } from "../../../dist/src/shared/artifact_directory.mjs";

const gitAvailable = spawnSync("git", ["--version"]).status === 0;
const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

/** A disposable project isolated from the developer's Git configuration and checkout. */
const sandbox = async ({ repository = true } = {}) => {
  const root = await mkdtemp(join(tmpdir(), "artifact-source-control-"));
  roots.push(root);
  const home = join(root, "home"),
    project = join(root, "project");
  await mkdir(home);
  await mkdir(project);
  const environment = {
    PATH: process.env.PATH,
    HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CEILING_DIRECTORIES: root,
  };
  const git = (...args) => {
    const result = spawnSync("git", args, {
      cwd: project,
      env: environment,
      encoding: "utf8",
    });
    if (result.status !== 0)
      throw new Error(`git ${args[0]} failed: ${result.stderr}`);
    return result.stdout;
  };
  if (repository) git("init", "--quiet");
  const artifact = join(project, ".rehearsal");
  const inspect = (overrides = {}) =>
    inspectArtifactSourceControl({
      projectRoot: project,
      artifactDirectories: [artifact],
      environment,
      ...overrides,
    });
  return { root, project, artifact, environment, git, inspect };
};
const ids = (inspection) =>
  inspection.warnings.map(({ id, directory }) => `${id}:${directory}`);

describe.skipIf(!gitAvailable)("Rehearsal data directories in Git", () => {
  it("warns when Git tracks files in a data directory, without naming them", async () => {
    const f = await sandbox();
    await mkdir(join(f.artifact, "runtime"), { recursive: true });
    await writeFile(join(f.artifact, "runtime", "customers.ndjson"), "{}\n");
    f.git("add", "--force", ".rehearsal");
    ensureArtifactDirectory(f.artifact);

    const inspection = await f.inspect();
    expect(inspection.state).toBe("checked");
    expect(ids(inspection)).toEqual(["artifact-directory-tracked:.rehearsal"]);
    expect(inspection.warnings[0]).toEqual({
      id: "artifact-directory-tracked",
      directory: ".rehearsal",
      detail:
        "Git tracks files in .rehearsal, where Rehearsal keeps local data copies.",
      remediation:
        "Run git rm -r --cached .rehearsal to stop tracking them (your local files stay), then commit.",
    });
    expect(JSON.stringify(inspection)).not.toContain("customers");
  });

  it("warns when a data directory is not ignored", async () => {
    const f = await sandbox();
    await mkdir(f.artifact);
    await writeFile(join(f.artifact, "baseline.ndjson"), "{}\n");

    const inspection = await f.inspect();
    expect(ids(inspection)).toEqual([
      "artifact-directory-not-ignored:.rehearsal",
    ]);
    expect(inspection.warnings[0].remediation).toBe(
      "Add .rehearsal/ to your .gitignore so these files are never committed.",
    );
  });

  it("reports both problems for every configured target", async () => {
    const f = await sandbox();
    const dependent = join(f.project, "services", "api [eu]", ".rehearsal");
    await mkdir(join(f.artifact, "runtime"), { recursive: true });
    await mkdir(dependent, { recursive: true });
    await writeFile(join(dependent, "receipt.json"), "{}\n");
    f.git("add", "--force", "services");

    const inspection = await f.inspect({
      artifactDirectories: [f.artifact, dependent, f.artifact],
    });
    expect(ids(inspection)).toEqual([
      "artifact-directory-not-ignored:.rehearsal",
      "artifact-directory-tracked:services/api [eu]/.rehearsal",
      "artifact-directory-not-ignored:services/api [eu]/.rehearsal",
    ]);
    expect(inspection.warnings[1].remediation).toContain(
      "git rm -r --cached 'services/api [eu]/.rehearsal'",
    );
  });

  it("stays quiet when the self-ignoring file or a project rule keeps data out of Git", async () => {
    const f = await sandbox();
    ensureArtifactDirectory(f.artifact);
    await mkdir(join(f.artifact, "runtime", "sqlite"), { recursive: true });
    await writeFile(
      join(f.artifact, "runtime", "sqlite", "database.sqlite"),
      "",
    );
    // Only the Rehearsal-owned ignore file itself is tracked.
    f.git("add", "--force", ".rehearsal/.gitignore");
    expect(await f.inspect()).toEqual({ state: "checked", warnings: [] });
    f.git("rm", "--cached", "--quiet", ".rehearsal/.gitignore");
    expect(f.git("status", "--porcelain", "--untracked-files=all")).toBe("");

    const configured = await sandbox();
    await writeFile(join(configured.project, ".gitignore"), ".rehearsal/\n");
    await mkdir(configured.artifact);
    await writeFile(join(configured.artifact, "baseline.ndjson"), "{}\n");
    expect(await configured.inspect()).toEqual({
      state: "checked",
      warnings: [],
    });

    // A directory Rehearsal has not created yet has nothing to ignore.
    const fresh = await sandbox();
    expect(await fresh.inspect()).toEqual({ state: "checked", warnings: [] });
  });

  it("is silent outside a Git work tree", async () => {
    const f = await sandbox({ repository: false });
    await mkdir(f.artifact);
    await writeFile(join(f.artifact, "baseline.ndjson"), "{}\n");
    expect(await f.inspect()).toEqual({ state: "outside-work-tree" });
  });

  it("is silent when Git is unavailable", async () => {
    const f = await sandbox();
    await mkdir(f.artifact);
    const empty = join(f.root, "no-tools");
    await mkdir(empty);
    expect(
      await f.inspect({ environment: { ...f.environment, PATH: empty } }),
    ).toEqual({ state: "git-unavailable" });
  });

  it("bounds every Git command and treats an expired deadline as inconclusive", async () => {
    const f = await sandbox();
    const observed = [];
    const runProcess = (options) =>
      new Promise((resolve) => {
        observed.push(options);
        options.signal.addEventListener("abort", () =>
          resolve({
            status: null,
            signal: "SIGTERM",
            stdout: "",
            stderr: "",
            stdoutByteCount: 0,
            stderrByteCount: 0,
          }),
        );
      });
    expect(await f.inspect({ runProcess, timeoutMilliseconds: 50 })).toEqual({
      state: "inconclusive",
    });
    expect(observed).toHaveLength(1);
    expect(observed[0]).toMatchObject({
      command: "git",
      cwd: f.project,
      stdin: "ignore",
      maxOutputBytes: 1024 * 1024,
    });
  });
});
