import { lstat, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({ context: null }));
vi.mock(
  "../../../../dist/src/cli/commands/source_commands.mjs",
  async (importOriginal) => ({
    ...(await importOriginal()),
    loadPreparationContext: async () => boundary.context,
  }),
);
import { createProjectCommandHandlers } from "../../../../dist/src/cli/commands/project_command_handlers.mjs";

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

describe("privacy key command", () => {
  it("previews without writing and creates the key inside a self-ignoring artifact directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "privacy-key-command-"));
    roots.push(root);
    const artifactDirectory = join(root, ".rehearsal");
    boundary.context = {
      loaded: {
        projectRoot: root,
        paths: {
          artifactDirectory,
          privacyKey: join(artifactDirectory, "secrets", "privacy.key"),
        },
      },
    };
    const command = createProjectCommandHandlers({
      projectRoot: root,
      runSetup: vi.fn(),
      runBaselinePreparation: vi.fn(),
      runCleanup: vi.fn(),
    }).find(({ id }) => id === "privacy-key");

    const preview = await command.handle({ flags: {}, planOptions: {} });
    expect(preview.data).toEqual({
      mode: "preview",
      path: join(".rehearsal", "secrets", "privacy.key"),
    });
    await expect(lstat(artifactDirectory)).rejects.toMatchObject({
      code: "ENOENT",
    });

    const written = await command.handle({
      flags: { write: true },
      planOptions: {},
    });
    expect(written.data.mode).toBe("written");
    expect(
      await readFile(join(artifactDirectory, ".gitignore"), "utf8"),
    ).toContain("\n*\n");
    expect(
      (await lstat(join(artifactDirectory, "secrets", "privacy.key"))).isFile(),
    ).toBe(true);
  });
});
