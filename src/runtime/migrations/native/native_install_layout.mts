/**
 * After a native toolchain refusal, name the two install layouts people hit
 * most and how to change them: Yarn Plug'n'Play, which has no node_modules
 * folder to verify, and links Rehearsal does not follow (see
 * native_package_links). Reads file metadata only; never loads package code.
 * Returns null when neither applies, so the caller keeps its own refusal.
 */
import { lstat, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { RehearsalError } from "../../../shared/diagnostics.mjs";
import { acceptPackageLink } from "./native_package_links.mjs";

const REFUSED =
  "No migration tool code was loaded or run, and nothing was installed.";

const joined = (folders: readonly string[]) =>
  folders.length === 1
    ? folders[0]!
    : `${folders.slice(0, -1).join(", ")} and ${folders.at(-1)}`;

const isFile = async (path: string): Promise<boolean> => {
  try {
    const observed = await lstat(path);
    return observed.isFile() && !observed.isSymbolicLink();
  } catch {
    return false;
  }
};

const explain = async (
  projectRoot: string,
  folders: readonly string[],
): Promise<RehearsalError | null> => {
  const root = await realpath(projectRoot);
  const missing: string[] = [],
    refused: string[] = [];
  for (const folder of folders) {
    const path = resolve(root, folder);
    let observed;
    try {
      observed = await lstat(path);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") missing.push(folder);
      continue;
    }
    if (!observed.isSymbolicLink()) continue;
    try {
      await acceptPackageLink(root, path, observed, () => new Error());
    } catch {
      refused.push(folder);
    }
  }
  if (
    missing.length &&
    ((await isFile(resolve(root, ".pnp.cjs"))) ||
      (await isFile(resolve(root, ".pnp.loader.mjs"))))
  )
    return new RehearsalError({
      category: "runtime_dependency_failure",
      code: "NATIVE_TOOL_PLUG_N_PLAY",
      message: `This project uses Yarn Plug'n'Play, which keeps packages in zip archives instead of node_modules, so Rehearsal can't verify ${joined(missing)}.`,
      refused: REFUSED,
      suggestions: [
        "Add nodeLinker: node-modules (or nodeLinker: pnpm) to .yarnrc.yml, run yarn install, then try again.",
      ],
    });
  if (refused.length)
    return new RehearsalError({
      category: "runtime_dependency_failure",
      code: "NATIVE_TOOL_LINK_REFUSED",
      message: `Rehearsal does not follow the link at ${joined(refused)}. It follows only links into the node_modules/.pnpm, .bun or .store folder inside the project.`,
      refused: REFUSED,
      suggestions: [
        "Reinstall so the packages live inside the project (with pnpm, turn off the global virtual store), or install real folders (with pnpm, set node-linker=hoisted).",
      ],
    });
  return null;
};

/** A clearer refusal for a known unsupported layout, or null. Never throws. */
export const explainNativePackageLayout = async (
  projectRoot: string,
  folders: readonly string[],
): Promise<RehearsalError | null> => {
  try {
    return await explain(projectRoot, folders);
  } catch {
    return null;
  }
};
