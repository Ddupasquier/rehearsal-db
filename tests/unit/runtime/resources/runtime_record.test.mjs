import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  forgetRecordedRuntime,
  readRecordedRuntimes,
  recordRuntime,
  runtimeRecordDirectory,
} from "../../../../dist/src/runtime/resources/runtime_record.mjs";

const roots = [];
const workspace = async () => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "rehearsal-runtime-record-")),
  );
  roots.push(root);
  const project = join(root, "project");
  await mkdir(project);
  const configPath = join(project, "rehearsal.config.mjs");
  await writeFile(configPath, "export default {};\n");
  return { stateDirectory: join(root, "state"), project, configPath };
};

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("per-machine runtime record", () => {
  it("records a runtime once for its project and keeps the first record", async () => {
    const { stateDirectory, project, configPath } = await workspace();
    const first = await recordRuntime({
      target: "supabase",
      runtimeId: "shop-rehearsal",
      projectRoot: project,
      configPath,
      stateDirectory,
      now: new Date("2026-12-01T10:00:00Z"),
    });
    const again = await recordRuntime({
      target: "supabase",
      runtimeId: "shop-rehearsal",
      projectRoot: project,
      configPath,
      stateDirectory,
      now: new Date("2026-12-02T10:00:00Z"),
    });
    expect(again).toEqual(first);
    expect(first).toEqual({
      schemaVersion: 1,
      target: "supabase",
      runtimeId: "shop-rehearsal",
      projectRoot: project,
      configPath,
      recordedAt: "2026-12-01T10:00:00.000Z",
    });
    const directory = runtimeRecordDirectory(stateDirectory);
    expect(await readdir(directory)).toEqual(["supabase--shop-rehearsal.json"]);
    expect((await lstat(directory)).mode & 0o777).toBe(0o700);
    expect(
      (await lstat(join(directory, "supabase--shop-rehearsal.json"))).mode &
        0o777,
    ).toBe(0o600);
    expect(await readRecordedRuntimes({ stateDirectory })).toEqual({
      records: [first],
      unreadable: 0,
    });
  });

  it("moves a runtime ID to whichever project last started it", async () => {
    const { stateDirectory, project, configPath } = await workspace();
    const other = await workspace();
    await recordRuntime({
      target: "postgresql",
      runtimeId: "shared-id",
      projectRoot: project,
      configPath,
      stateDirectory,
    });
    const moved = await recordRuntime({
      target: "postgresql",
      runtimeId: "shared-id",
      projectRoot: other.project,
      configPath: other.configPath,
      stateDirectory,
    });
    const { records } = await readRecordedRuntimes({ stateDirectory });
    expect(records).toEqual([moved]);
    expect(records[0].projectRoot).toBe(other.project);
  });

  it("never trusts malformed, oversized, renamed or linked records", async () => {
    const { stateDirectory, project, configPath } = await workspace();
    const kept = await recordRuntime({
      target: "supabase",
      runtimeId: "kept-runtime",
      projectRoot: project,
      configPath,
      stateDirectory,
    });
    const directory = runtimeRecordDirectory(stateDirectory);
    const valid = await readFile(
      join(directory, "supabase--kept-runtime.json"),
      "utf8",
    );
    await writeFile(join(directory, "supabase--broken.json"), "{");
    await writeFile(
      join(directory, "postgresql--kept-runtime.json"),
      valid, // Its target and ID disagree with the file name.
    );
    await writeFile(
      join(directory, "supabase--padded.json"),
      " ".repeat(9000) + valid.replace("kept-runtime", "padded"),
    );
    await writeFile(
      join(directory, "supabase--extra-key.json"),
      JSON.stringify({ ...kept, runtimeId: "extra-key", note: "unexpected" }),
    );
    await symlink(
      join(directory, "supabase--kept-runtime.json"),
      join(directory, "supabase--linked.json"),
    );
    await writeFile(join(directory, "notes.txt"), "ignored");
    expect(await readRecordedRuntimes({ stateDirectory })).toEqual({
      records: [kept],
      unreadable: 5,
    });
  });

  it("reads an absent record as empty and refuses a linked record directory", async () => {
    const { stateDirectory, project } = await workspace();
    expect(await readRecordedRuntimes({ stateDirectory })).toEqual({
      records: [],
      unreadable: 0,
    });
    await mkdir(stateDirectory);
    await mkdir(join(project, "elsewhere"));
    await symlink(
      join(project, "elsewhere"),
      runtimeRecordDirectory(stateDirectory),
    );
    await expect(readRecordedRuntimes({ stateDirectory })).rejects.toThrow(
      /not a plain directory/,
    );
  });

  it("refuses to record without an exact ID and explains an unwritable location", async () => {
    const { stateDirectory, project, configPath } = await workspace();
    for (const runtimeId of ["", "Upper", "-leading", "a"])
      await expect(
        recordRuntime({
          target: "supabase",
          runtimeId,
          projectRoot: project,
          configPath,
          stateDirectory,
        }),
      ).rejects.toThrow(/exact runtime ID/);
    await expect(
      recordRuntime({
        target: "supabase",
        runtimeId: "valid-id",
        projectRoot: project,
        configPath: "relative.config.mjs",
        stateDirectory,
      }),
    ).rejects.toThrow(/configuration path/);
    await writeFile(stateDirectory, "a file, not a directory");
    const failure = await recordRuntime({
      target: "supabase",
      runtimeId: "valid-id",
      projectRoot: project,
      configPath,
      stateDirectory,
    }).catch((error) => error);
    expect(failure.message).toContain("did not create it");
    expect(failure.message).toContain("REHEARSAL_USER_STATE_DIRECTORY");
  });

  it("forgets a removed runtime", async () => {
    const { stateDirectory, project, configPath } = await workspace();
    await recordRuntime({
      target: "postgresql",
      runtimeId: "removed-runtime",
      projectRoot: project,
      configPath,
      stateDirectory,
    });
    await forgetRecordedRuntime({
      target: "postgresql",
      runtimeId: "removed-runtime",
      stateDirectory,
    });
    expect((await readRecordedRuntimes({ stateDirectory })).records).toEqual(
      [],
    );
  });
});
