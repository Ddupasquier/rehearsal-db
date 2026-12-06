import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({ failWrite: false }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    writeFileSync: (...args) => {
      if (boundary.failWrite) {
        // Simulate a full disk after the exclusive create succeeded.
        actual.writeFileSync(args[0], "# partial");
        throw Object.assign(new Error("synthetic write failure"), {
          code: "ENOSPC",
        });
      }
      return actual.writeFileSync(...args);
    },
  };
});

import {
  ARTIFACT_IGNORE_CONTENT,
  ensureArtifactDirectory,
} from "../../../dist/src/shared/artifact_directory.mjs";

const roots = [];
beforeEach(() => {
  boundary.failWrite = false;
});
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
const project = async () => {
  const root = await mkdtemp(join(tmpdir(), "artifact-directory-"));
  roots.push(root);
  return root;
};
const refusal = (action) => {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error("Expected a refusal.");
};

describe("Rehearsal artifact directories", () => {
  it("creates an owner-only directory with a self-ignoring .gitignore on first use", async () => {
    const artifact = join(await project(), "services", "api", ".rehearsal");
    expect(ensureArtifactDirectory(artifact)).toBe(artifact);
    expect((await stat(artifact)).mode & 0o077).toBe(0);
    const ignorePath = join(artifact, ".gitignore");
    const created = await lstat(ignorePath);
    expect(created.isFile()).toBe(true);
    expect(created.mode & 0o077).toBe(0);
    expect(await readFile(ignorePath, "utf8")).toBe(ARTIFACT_IGNORE_CONTENT);
    expect(ARTIFACT_IGNORE_CONTENT.split("\n")).toContain("*");

    ensureArtifactDirectory(artifact);
    const again = await lstat(ignorePath);
    expect([again.ino, again.mtimeMs]).toEqual([created.ino, created.mtimeMs]);
    expect(await readdir(artifact)).toEqual([".gitignore"]);
  });

  it("protects a directory created by an earlier release but never edits an existing .gitignore", async () => {
    const root = await project();
    const legacy = join(root, ".rehearsal");
    await mkdir(join(legacy, "runtime"), { recursive: true });
    ensureArtifactDirectory(legacy);
    expect(await readFile(join(legacy, ".gitignore"), "utf8")).toBe(
      ARTIFACT_IGNORE_CONTENT,
    );

    const owned = join(root, "owned", ".rehearsal");
    await mkdir(owned, { recursive: true });
    await writeFile(join(owned, ".gitignore"), "# mine\n*.sqlite\n", {
      mode: 0o644,
    });
    const before = await lstat(join(owned, ".gitignore"));
    ensureArtifactDirectory(owned);
    const after = await lstat(join(owned, ".gitignore"));
    expect(await readFile(join(owned, ".gitignore"), "utf8")).toBe(
      "# mine\n*.sqlite\n",
    );
    expect([after.ino, after.mode, after.mtimeMs]).toEqual([
      before.ino,
      before.mode,
      before.mtimeMs,
    ]);
  });

  it("refuses a symbolic-link .gitignore without following or replacing it", async () => {
    const root = await project();
    const artifact = join(root, ".rehearsal");
    await mkdir(artifact);
    const link = join(artifact, ".gitignore");
    const outside = join(root, "outside.txt");
    await writeFile(outside, "outside\n");
    await symlink(outside, link);
    expect(refusal(() => ensureArtifactDirectory(artifact))).toMatchObject({
      category: "unsafe_environment",
      code: "ARTIFACT_IGNORE_FILE_UNSAFE",
    });
    expect(await readFile(outside, "utf8")).toBe("outside\n");
    expect(await readlink(link)).toBe(outside);

    // A dangling link is refused as well; its target is never created.
    await rm(link);
    const missing = join(root, "missing-target");
    await symlink(missing, link);
    expect(refusal(() => ensureArtifactDirectory(artifact))).toMatchObject({
      code: "ARTIFACT_IGNORE_FILE_UNSAFE",
    });
    await expect(lstat(missing)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readlink(link)).toBe(missing);
  });

  it("refuses a .gitignore entry that is not a regular file", async () => {
    const artifact = join(await project(), ".rehearsal");
    await mkdir(join(artifact, ".gitignore"), { recursive: true });
    expect(refusal(() => ensureArtifactDirectory(artifact))).toMatchObject({
      code: "ARTIFACT_IGNORE_FILE_UNSAFE",
    });
    expect((await lstat(join(artifact, ".gitignore"))).isDirectory()).toBe(
      true,
    );
  });

  it("refuses symbolic-link, misnamed, and non-directory roots before writing", async () => {
    const root = await project();
    const elsewhere = join(root, "elsewhere");
    await mkdir(elsewhere);
    await symlink(elsewhere, join(root, ".rehearsal"));
    expect(
      refusal(() => ensureArtifactDirectory(join(root, ".rehearsal"))),
    ).toMatchObject({ code: "ARTIFACT_DIRECTORY_UNSAFE" });
    expect(await readdir(elsewhere)).toEqual([]);

    expect(
      refusal(() => ensureArtifactDirectory(join(root, "data"))),
    ).toMatchObject({ code: "ARTIFACT_DIRECTORY_UNSAFE" });
    await expect(lstat(join(root, "data"))).rejects.toMatchObject({
      code: "ENOENT",
    });

    await mkdir(join(root, "file-root"));
    await writeFile(join(root, "file-root", ".rehearsal"), "not a directory");
    expect(
      refusal(() =>
        ensureArtifactDirectory(join(root, "file-root", ".rehearsal")),
      ),
    ).toMatchObject({ code: "ARTIFACT_DIRECTORY_UNSAFE" });
  });

  it("removes its own partially written .gitignore when the write fails", async () => {
    const artifact = join(await project(), ".rehearsal");
    boundary.failWrite = true;
    expect(refusal(() => ensureArtifactDirectory(artifact))).toMatchObject({
      code: "ENOSPC",
    });
    expect(await readdir(artifact)).toEqual([]);

    boundary.failWrite = false;
    ensureArtifactDirectory(artifact);
    expect(await readFile(join(artifact, ".gitignore"), "utf8")).toBe(
      ARTIFACT_IGNORE_CONTENT,
    );
  });
});
