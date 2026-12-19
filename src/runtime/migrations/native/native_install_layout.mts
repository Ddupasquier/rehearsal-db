/**
 * After a native toolchain refusal, name the install problems people hit most
 * and how to fix them: Yarn Plug'n'Play, which has no node_modules folder to
 * verify; links Rehearsal does not follow (see native_package_links); and
 * required packages nobody installed, such as the peer dependencies Yarn leaves
 * out. Reads file metadata only; never loads package code. Returns null when
 * none applies, so the caller keeps its own refusal.
 */
import { lstat, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { RehearsalError } from "../../../shared/diagnostics.mjs";
import { acceptPackageLink } from "./native_package_links.mjs";
import { MissingNativePackages } from "./native_toolchain_dependencies.mjs";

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

/** The add command of the package manager whose lockfile the project has. */
const ADD_COMMANDS = [
  ["yarn.lock", "yarn add"],
  ["pnpm-lock.yaml", "pnpm add"],
  ["bun.lock", "bun add"],
  ["bun.lockb", "bun add"],
] as const;

/**
 * How to install required packages nobody installed: their names as people read
 * them, and the project's own add command. An exact version a package requires
 * is kept, so the command installs a version that matches.
 */
export const missingPackagesAdvice = async (
  projectRoot: string,
  packages: MissingNativePackages["packages"],
): Promise<{ names: string; command: string; yarn: boolean }> => {
  const root = await realpath(projectRoot);
  let add = "npm install";
  for (const [lockfile, command] of ADD_COMMANDS)
    if (await isFile(resolve(root, lockfile))) {
      add = command;
      break;
    }
  const exact = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
  return {
    names: joined(packages.map(({ name }) => name)),
    command: `${add} ${packages.map(({ name, spec }) => (exact.test(spec) ? `${name}@${spec}` : name)).join(" ")}`,
    yarn: add === "yarn add",
  };
};

const explain = async (
  projectRoot: string,
  folders: readonly string[],
  cause: unknown,
): Promise<RehearsalError | null> => {
  const root = await realpath(projectRoot);
  if (cause instanceof MissingNativePackages) {
    const { names, command, yarn } = await missingPackagesAdvice(
      root,
      cause.packages,
    );
    const many = cause.packages.length > 1;
    return new RehearsalError({
      category: "runtime_dependency_failure",
      code: "NATIVE_TOOL_PACKAGES_MISSING",
      message: `Rehearsal can't verify ${joined(folders)}, because ${names} ${many ? "aren't" : "isn't"} installed. ${folders.length > 1 ? "These packages, or packages they use, require" : "This package, or a package it uses, requires"} ${many ? "them" : "it"}.`,
      refused: REFUSED,
      suggestions: [
        `${yarn ? "Yarn doesn't install peer dependencies. " : ""}Run ${command}, then try again.`,
      ],
    });
  }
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

/**
 * A clearer refusal for a known install problem, or null. `cause` is what the
 * toolchain inspection threw. Never throws.
 */
export const explainNativePackageLayout = async (
  projectRoot: string,
  folders: readonly string[],
  cause?: unknown,
): Promise<RehearsalError | null> => {
  try {
    return await explain(projectRoot, folders, cause);
  } catch {
    return null;
  }
};
