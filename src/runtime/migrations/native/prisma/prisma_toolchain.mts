/** Preserve the exact Prisma profile over the shared native execution dependency owner. */
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { inspectNativeToolchain } from "../native_toolchain.mjs";
import { explainNativePackageLayout } from "../native_install_layout.mjs";
import {
  canonicalPackageDirectory,
  selectPackageDirectory,
} from "../native_package_links.mjs";
import { invalidPrismaToolchain } from "./prisma_toolchain_dependencies.mjs";
export const inspectPrismaToolchain = async ({
  projectRoot,
  packageDirectory,
}: {
  projectRoot: string;
  packageDirectory: string;
}) => {
  try {
    const root = await realpath(projectRoot);
    // The schema engine package Prisma itself resolves: the hoisted sibling with
    // npm, or the store entry beside Prisma with pnpm, Bun and Yarn's pnpm linker.
    const prisma = await canonicalPackageDirectory(
      root,
      resolve(root, packageDirectory),
      invalidPrismaToolchain,
    );
    const engines = await selectPackageDirectory(
      root,
      prisma.directory,
      "@prisma/engines",
      invalidPrismaToolchain,
    );
    if (!engines) throw invalidPrismaToolchain();
    const result = await inspectNativeToolchain({
      projectRoot: root,
      profiles: [
        {
          label: "prisma",
          directory: packageDirectory,
          name: "prisma",
          version: "7.10.1",
          bin: { key: "prisma", value: "build/index.js" },
        },
        {
          label: "engines",
          directory: engines.directory,
          name: "@prisma/engines",
          version: "7.10.1",
          nativePattern: /^schema-engine-[a-z0-9_.-]+(?:\.exe)?$/u,
        },
      ],
    });
    return Object.freeze({
      sha256: result.sha256,
      cliPath: result.entrypoints.get("prisma")!.cliPath!,
      enginePath: result.entrypoints.get("engines")!.nativePath!,
    });
  } catch (error) {
    throw (
      (await explainNativePackageLayout(
        projectRoot,
        [packageDirectory],
        error,
      )) ?? invalidPrismaToolchain()
    );
  }
};
