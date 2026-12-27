/** Load a discovered config and resolve every owned path from the project root. */

import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  findRehearsalConfigPath,
  type RehearsalConfigPathOptions,
} from "./configuration_discovery.mjs";
import { normalizeRehearsalConfig } from "./configuration_normalization.mjs";
import { redirectStdoutToStderr } from "../../shared/stdout_redirection.mjs";

export type NormalizedRehearsalConfig = ReturnType<
  typeof normalizeRehearsalConfig
>;

const warnedConfigPaths = new Set<string>();

/**
 * Evaluate the project's config module with its stdout output moved to
 * stderr, so a config that logs (for example `import "dotenv/config"`) cannot
 * corrupt a --json result. Warn once per config path and process.
 */
const importConfigModule = async (
  path: string,
): Promise<{ default?: unknown }> => {
  const redirection = redirectStdoutToStderr();
  try {
    return await import(`${pathToFileURL(path).href}?loaded=${Date.now()}`);
  } finally {
    redirection.restore();
    const bytes = redirection.redirectedBytes();
    if (bytes > 0 && !warnedConfigPaths.has(path)) {
      warnedConfigPaths.add(path);
      process.stderr.write(
        `Warning: ${basename(path)} printed ${bytes} ${bytes === 1 ? "byte" : "bytes"} to stdout while loading. Rehearsal moved that output to stderr so its own result stays readable. Remove console output from the config; for dotenv, set DOTENV_CONFIG_QUIET=true or pass { quiet: true }.\n`,
      );
    }
  }
};

export const loadRehearsalConfig = async ({
  projectRoot = process.cwd(),
  configPath,
}: RehearsalConfigPathOptions = {}) => {
  const root = resolve(projectRoot);
  const path = await findRehearsalConfigPath({
    projectRoot: root,
    ...(configPath === undefined ? {} : { configPath }),
  });
  const module = await importConfigModule(path);
  const config = normalizeRehearsalConfig(module.default);
  const resolveOwnedPath = (value: string): string => {
    const resolved = resolve(root, value);
    if (relative(root, resolved).startsWith("..")) {
      throw new Error(`A Rehearsal path escaped the project root: ${value}.`);
    }
    return resolved;
  };
  const paths = Object.freeze({
    artifactDirectory: resolveOwnedPath(config.baseline.artifactDirectory),
    applicationEnvironment: resolveOwnedPath(
      config.application.environmentFile,
    ),
    migrationDirectory: resolveOwnedPath(
      (config.supabase ?? config.postgresql ?? config.sqlite ?? config.mysql)!
        .migrationDirectory,
    ),
    rehearsalConfig: config.supabase
      ? resolveOwnedPath(config.supabase.rehearsalConfig)
      : null,
    runtimeWorkdir: resolveOwnedPath(
      (config.supabase ?? config.postgresql ?? config.sqlite ?? config.mysql)!
        .runtimeWorkdir,
    ),
    serviceEnvironment: config.supabase?.serviceEnvironmentFile
      ? resolveOwnedPath(config.supabase.serviceEnvironmentFile)
      : null,
    sanitizationPolicy: resolveOwnedPath(config.baseline.sanitizationPolicy),
    ...(config.sqlite
      ? { sqliteSourceDatabase: resolveOwnedPath(config.sqlite.sourceDatabase) }
      : {}),
    sourcePolicy: config.preparation
      ? resolveOwnedPath(config.preparation.sourcePolicy)
      : null,
    shapePolicy: config.preparation?.shapePolicy
      ? resolveOwnedPath(config.preparation.shapePolicy)
      : null,
    privacyKey: config.preparation
      ? resolveOwnedPath(config.preparation.privacyKey)
      : null,
    runtimePolicy: config.runtimePolicy
      ? resolveOwnedPath(config.runtimePolicy)
      : null,
    identityPolicy: config.identityPolicy
      ? resolveOwnedPath(config.identityPolicy)
      : null,
    supabaseWorkdir: config.supabase
      ? resolveOwnedPath(config.supabase.workdir)
      : null,
    runtimeAdapter: config.application.runtimeAdapter
      ? resolveOwnedPath(config.application.runtimeAdapter)
      : null,
  });
  if (basename(paths.artifactDirectory) !== ".rehearsal") {
    throw new Error(
      'config.baseline.artifactDirectory must resolve to a directory named ".rehearsal" so destructive reset and cleanup operations have an explicit safety boundary.',
    );
  }
  const requiredRuntimeWorkdir = join(paths.artifactDirectory, "runtime");
  if (
    paths.sqliteSourceDatabase &&
    (paths.sqliteSourceDatabase === paths.artifactDirectory ||
      paths.sqliteSourceDatabase.startsWith(paths.artifactDirectory + "/"))
  )
    throw new Error(
      "The SQLite source database must stay outside the owned .rehearsal directory.",
    );
  if (paths.runtimeWorkdir !== requiredRuntimeWorkdir) {
    throw new Error(
      `config.${config.runtime.target}.runtimeWorkdir must resolve to the runtime directory inside config.baseline.artifactDirectory.`,
    );
  }
  const environmentRelativePath = relative(
    paths.artifactDirectory,
    paths.applicationEnvironment,
  );
  if (
    !environmentRelativePath ||
    environmentRelativePath.startsWith("..") ||
    isAbsolute(environmentRelativePath)
  ) {
    throw new Error(
      "config.application.environmentFile must resolve to a file inside config.baseline.artifactDirectory.",
    );
  }
  if (paths.privacyKey) {
    const privacyKeyRelativePath = relative(
      paths.artifactDirectory,
      paths.privacyKey,
    );
    if (
      !privacyKeyRelativePath ||
      privacyKeyRelativePath.startsWith("..") ||
      isAbsolute(privacyKeyRelativePath)
    ) {
      throw new Error(
        "config.preparation.privacyKey must resolve to a secret file inside config.baseline.artifactDirectory.",
      );
    }
  }
  return Object.freeze({
    config,
    configPath: path,
    projectRoot: root,
    paths,
  });
};
