import { execFile } from "node:child_process";
import { mkdtemp, readdir, realpath, rm, stat } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { TRY_NEXT_STEPS } from "../../dist/src/cli/try/try_rehearsal.mjs";
import { createCleanProcessEnvironment } from "../../dist/src/shared/process_environment.mjs";
import { QUALIFIED_SQLITE_VERSIONS } from "../../dist/src/targets/sqlite/sqlite_qualification.mjs";

const probe = new DatabaseSync(":memory:");
const qualified =
  QUALIFIED_SQLITE_VERSIONS.includes(
    probe.prepare("SELECT sqlite_version() AS v").get().v,
  ) &&
  typeof probe.setAuthorizer === "function" &&
  typeof probe.enableDefensive === "function";
probe.close();

const cli = fileURLToPath(
  new URL("../../dist/src/cli/rehearsal.mjs", import.meta.url),
);
const execute = promisify(execFile);
const directories = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});
const directory = async (prefix) => {
  const path = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  directories.push(path);
  return path;
};

/** Run the built CLI's try from an empty folder with its own temporary folder. */
const runTry = async (args = []) => {
  const cwd = await directory("try-cwd-");
  const temporary = await directory("try-tmp-");
  const { stdout } = await execute(process.execPath, [cli, "try", ...args], {
    cwd,
    env: createCleanProcessEnvironment({
      overrides: { TMPDIR: temporary, TMP: temporary, TEMP: temporary },
    }),
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 1024 * 1024,
  });
  return { stdout, cwd, temporary };
};

describe.skipIf(!qualified)("rehearsal try on the built CLI", () => {
  it("rehearses the bundled sample from an empty folder and leaves nothing behind", async () => {
    const { stdout, cwd, temporary } = await runTry();
    const lines = stdout.trimEnd().split("\n");
    expect(lines.slice(-(TRY_NEXT_STEPS.length + 2))).toEqual([
      expect.stringMatching(
        /^✓ Rehearsed 1 migration · proof passed \(node proof\.mjs\) · \d/u,
      ),
      "",
      ...TRY_NEXT_STEPS,
    ]);
    expect(lines).toContain("Removed the sample folder.");
    expect(lines).toContain("    Application proof passed: node proof.mjs");
    expect(await readdir(cwd)).toEqual([]);
    expect(await readdir(temporary)).toEqual([]);
  }, 150_000);

  it("keeps the rehearsed sample with --keep, with its result and no operation lock", async () => {
    const { stdout, cwd, temporary } = await runTry(["--keep"]);
    expect(await readdir(cwd)).toEqual([]);
    const [root, ...others] = await readdir(temporary);
    expect(others).toEqual([]);
    expect(root).toMatch(/^rehearsal-try-/u);
    const project = join(temporary, root, "library");
    expect(stdout).toContain(`Kept the sample project: ${project}`);
    expect(stdout).toContain(`rm -rf '${join(temporary, root)}'`);
    expect(
      (await stat(join(project, ".rehearsal/results/latest.json"))).isFile(),
    ).toBe(true);
    expect(
      await readdir(
        join(temporary, root, "state/rehearsal-db-operation-locks"),
      ),
    ).toEqual([]);
  }, 150_000);
});
