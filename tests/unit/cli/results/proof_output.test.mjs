import {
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
import {
  MAX_RETAINED_PROOF_OUTPUTS,
  PROOF_OUTPUT_TAIL_CHARACTERS,
  renderProofOutput,
  writeProofOutput,
} from "../../../../dist/src/cli/results/proof_output.mjs";
import { ARTIFACT_IGNORE_CONTENT } from "../../../../dist/src/shared/artifact_directory.mjs";

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
const project = async () => {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-proof-output-"));
  roots.push(root);
  return { root, artifacts: join(root, ".rehearsal") };
};
const output = (overrides = {}) => ({
  kind: "application",
  target: "primary",
  command: "npm test",
  status: 1,
  signal: null,
  stdout: "not ok 1 - orders keep their status\n",
  stderr: "AssertionError: expected 'paid' to equal 'open'\n",
  stdoutByteCount: 36,
  stderrByteCount: 48,
  ...overrides,
});

describe("failed project command output", () => {
  it("keeps the failure readable and masks credentials", () => {
    const text = renderProofOutput(
      output({
        stdout:
          "\u001b[31mnot ok\u001b[0m connecting to postgresql://app:s3cret@127.0.0.1:54322/app\n",
        stderr:
          "Authorization: Bearer abc.def.ghi\nkey sb_secret_0123456789abcdef\n",
      }),
    );
    expect(text).toContain("Command: npm test");
    expect(text).toContain("Kind: application");
    expect(text).toContain("Target: primary");
    expect(text).toContain("Outcome: exit 1");
    expect(text).toContain("not ok connecting to [REDACTED_CONNECTION_STRING]");
    expect(text).toContain("Bearer [REDACTED]");
    expect(text).toContain("[REDACTED_KEY]");
    expect(text).not.toMatch(/s3cret|abc\.def\.ghi|sb_secret_0123|\u001b/u);
    expect(
      renderProofOutput(output({ signal: "SIGTERM", status: null })),
    ).toContain("Outcome: signal SIGTERM");
  });

  it("keeps only the end of a long stream and says so", () => {
    const long = `${"early line\n".repeat(10_000)}the actual failure\n`;
    const text = renderProofOutput(
      output({ stdout: long, stdoutByteCount: Buffer.byteLength(long) }),
    );
    expect(text).toContain(
      `--- stdout (${Buffer.byteLength(long)} bytes; last ${PROOF_OUTPUT_TAIL_CHARACTERS} characters kept) ---`,
    );
    expect(text).toContain("the actual failure");
    expect(text.length).toBeLessThan(PROOF_OUTPUT_TAIL_CHARACTERS + 2_000);
    expect(text).toContain("--- stderr (48 bytes) ---");
  });

  it("writes an owner-only file in an owner-only, Git-ignored results directory", async () => {
    const { artifacts } = await project();
    const path = await writeProofOutput({
      artifactDirectory: artifacts,
      output: output(),
      now: new Date("2026-12-08T12:00:00.000Z"),
    });
    expect(path).toMatch(
      /\/\.rehearsal\/results\/20261208T120000Z-proof-[a-f0-9]{8}\.log$/u,
    );
    expect((await lstat(path)).mode & 0o777).toBe(0o600);
    expect((await lstat(join(artifacts, "results"))).mode & 0o777).toBe(0o700);
    expect(await readFile(join(artifacts, ".gitignore"), "utf8")).toBe(
      ARTIFACT_IGNORE_CONTENT,
    );
    expect(await readFile(path, "utf8")).toContain(
      "AssertionError: expected 'paid' to equal 'open'",
    );
  });

  it("names application startup output separately", async () => {
    const { artifacts } = await project();
    const path = await writeProofOutput({
      artifactDirectory: artifacts,
      output: output({
        kind: "startup",
        command: "npm run dev",
        status: null,
        signal: "SIGTERM",
      }),
      now: new Date("2026-12-08T12:00:00.000Z"),
    });
    expect(path).toMatch(/\/20261208T120000Z-app-[a-f0-9]{8}\.log$/u);
    const text = await readFile(path, "utf8");
    expect(text.split("\n").slice(0, 5)).toEqual([
      "Rehearsal application startup output",
      "Command: npm run dev",
      "Kind: application start command",
      "Target: primary",
      "Outcome: signal SIGTERM",
    ]);
  });

  it("keeps the newest outputs and leaves run results alone", async () => {
    const { artifacts } = await project();
    await mkdir(join(artifacts, "results"), { recursive: true, mode: 0o700 });
    const result = join(
      artifacts,
      "results",
      "20261201T000000Z-run-0123abcd.json",
    );
    await writeFile(result, "{}\n", { mode: 0o600 });
    for (let index = 0; index < MAX_RETAINED_PROOF_OUTPUTS + 3; index += 1)
      await writeProofOutput({
        artifactDirectory: artifacts,
        output: output(),
        now: new Date(Date.UTC(2026, 11, 8, 12, 0, index)),
      });
    const names = (await readdir(join(artifacts, "results"))).sort();
    const outputs = names.filter((name) => name.endsWith(".log"));
    expect(outputs).toHaveLength(MAX_RETAINED_PROOF_OUTPUTS);
    expect(outputs[0]).toMatch(/^20261208T120003Z-proof-/u);
    expect(names).toContain("20261201T000000Z-run-0123abcd.json");
  });

  it("refuses a directory not named .rehearsal and a linked results directory", async () => {
    const { root, artifacts } = await project();
    await expect(
      writeProofOutput({
        artifactDirectory: join(root, "artifacts"),
        output: output(),
      }),
    ).rejects.toThrow("inside a directory named .rehearsal");
    await mkdir(artifacts, { mode: 0o700 });
    const elsewhere = join(root, "elsewhere");
    await mkdir(elsewhere, { mode: 0o700 });
    await symlink(elsewhere, join(artifacts, "results"));
    await expect(
      writeProofOutput({ artifactDirectory: artifacts, output: output() }),
    ).rejects.toThrow("not a private directory owned by you");
    expect(await readdir(elsewhere)).toEqual([]);
  });
});
