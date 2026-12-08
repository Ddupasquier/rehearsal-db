import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRunResult } from "../../../../dist/src/cli/results/run_result.mjs";
import { ARTIFACT_IGNORE_CONTENT } from "../../../../dist/src/shared/artifact_directory.mjs";
import {
  MAX_RETAINED_RUN_RESULTS,
  readLatestRunResult,
  writeRunResult,
} from "../../../../dist/src/cli/results/run_result_storage.mjs";

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
const project = async () => {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-run-results-"));
  roots.push(root);
  return { root, artifacts: join(root, ".rehearsal") };
};
const result = (second = 0, command = "verify") =>
  createRunResult(
    {
      resultId: `20261205T1200${String(second).padStart(2, "0")}Z-${command}-0123abcd`,
      command,
      outcome: "passed",
      startedAt: "2026-12-05T11:59:00.000Z",
      finishedAt: "2026-12-05T12:00:00.000Z",
      durationMs: 10,
      runtimeDurationMs: null,
      operationId: null,
      targets: ["primary"],
      candidateSha256: null,
      migrations: [],
      proofs: [],
      failure: null,
    },
    { location: "unused" },
  );
const mode = async (path) => (await lstat(path)).mode & 0o777;

describe("run result storage", () => {
  it("writes owner-only files atomically and reads the latest result", async () => {
    const { artifacts } = await project();
    await expect(readLatestRunResult(artifacts)).resolves.toBeNull();
    const saved = await writeRunResult({
      artifactDirectory: artifacts,
      result: result(),
    });
    const directory = join(artifacts, "results");
    expect(saved).toBe(join(directory, `${result().resultId}.json`));
    expect(await mode(directory)).toBe(0o700);
    expect(await mode(saved)).toBe(0o600);
    expect(await mode(join(directory, "latest.json"))).toBe(0o600);
    expect((await readdir(directory)).sort()).toEqual(
      [`${result().resultId}.json`, "latest.json"].sort(),
    );
    expect(await readFile(join(directory, "latest.json"), "utf8")).toBe(
      await readFile(saved, "utf8"),
    );
    await expect(readLatestRunResult(artifacts)).resolves.toEqual(result());
  });

  it("creates .rehearsal through the shared helper, so results stay out of Git", async () => {
    const { artifacts } = await project();
    await writeRunResult({ artifactDirectory: artifacts, result: result() });
    expect(await mode(artifacts)).toBe(0o700);
    expect(await readFile(join(artifacts, ".gitignore"), "utf8")).toBe(
      ARTIFACT_IGNORE_CONTENT,
    );
  });

  it("refuses a symlinked .rehearsal directory without writing through it", async () => {
    const { root, artifacts } = await project();
    const elsewhere = join(root, "elsewhere");
    await mkdir(elsewhere, { mode: 0o700 });
    await symlink(elsewhere, artifacts);
    await expect(
      writeRunResult({ artifactDirectory: artifacts, result: result() }),
    ).rejects.toMatchObject({ code: "ARTIFACT_DIRECTORY_UNSAFE" });
    expect(await readdir(elsewhere)).toEqual([]);
  });

  it("keeps only the newest results", async () => {
    const { artifacts } = await project();
    for (let second = 0; second < MAX_RETAINED_RUN_RESULTS + 3; second += 1)
      await writeRunResult({
        artifactDirectory: artifacts,
        result: result(second, second % 2 ? "run" : "reset"),
      });
    const files = (await readdir(join(artifacts, "results")))
      .filter((name) => name !== "latest.json")
      .sort();
    expect(files).toHaveLength(MAX_RETAINED_RUN_RESULTS);
    expect(files[0]).toMatch(/^20261205T120003Z-/u);
    expect((await readLatestRunResult(artifacts)).resultId).toBe(
      result(MAX_RETAINED_RUN_RESULTS + 2, "reset").resultId,
    );
  });

  it("refuses a symlinked or shared results directory and an unsafe latest file", async () => {
    const { root, artifacts } = await project();
    const elsewhere = join(root, "elsewhere");
    await mkdir(elsewhere, { mode: 0o700 });
    await mkdir(artifacts, { mode: 0o700 });
    await symlink(elsewhere, join(artifacts, "results"));
    await expect(
      writeRunResult({ artifactDirectory: artifacts, result: result() }),
    ).rejects.toThrow(/not a private directory/u);
    await expect(readLatestRunResult(artifacts)).rejects.toThrow(
      /not a private directory/u,
    );
    expect(await readdir(elsewhere)).toEqual([]);

    await rm(join(artifacts, "results"));
    await mkdir(join(artifacts, "results"), { mode: 0o755 });
    await chmod(join(artifacts, "results"), 0o755);
    await expect(
      writeRunResult({ artifactDirectory: artifacts, result: result() }),
    ).rejects.toThrow(/not a private directory/u);

    await chmod(join(artifacts, "results"), 0o700);
    await writeFile(join(artifacts, "results/latest.json"), "{}", {
      mode: 0o644,
    });
    await chmod(join(artifacts, "results/latest.json"), 0o644);
    await expect(readLatestRunResult(artifacts)).rejects.toThrow(
      /not a private regular file/u,
    );
    await rm(join(artifacts, "results/latest.json"));
    await symlink(
      join(root, "elsewhere"),
      join(artifacts, "results/latest.json"),
    );
    await expect(readLatestRunResult(artifacts)).rejects.toThrow(
      /not a private regular file/u,
    );
  });

  it("stays inside a directory named .rehearsal", async () => {
    const { root } = await project();
    await expect(
      writeRunResult({
        artifactDirectory: join(root, "artifacts"),
        result: result(),
      }),
    ).rejects.toThrow(/named \.rehearsal/u);
    await expect(readdir(root)).resolves.toEqual([]);
  });
});
