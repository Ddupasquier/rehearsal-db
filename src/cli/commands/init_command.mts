/** Preview or create the project-root Rehearsal configuration. */

import { readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import {
  detectedMigrationHistory,
  detectedRuntimeTarget,
  findRehearsalConfigPath,
  inspectDetectedProject,
  loadRehearsalConfig,
  renderDetectedConfig,
  renderDetectedMysqlConfig,
  renderDetectedPostgresqlConfig,
  renderDetectedSqliteConfig,
} from "../../project/configuration.mjs";

interface InitFlags {
  readonly configPath: string | undefined;
  readonly write: boolean;
}

interface InitOptions {
  readonly projectRoot: string;
  readonly flags: InitFlags;
}

const findExistingConfig = async ({
  projectRoot,
  configPath,
}: {
  projectRoot: string;
  configPath: string | undefined;
}): Promise<string | null> => {
  try {
    return await findRehearsalConfigPath({
      projectRoot,
      ...(configPath === undefined ? {} : { configPath }),
    });
  } catch (error) {
    if (
      String(error instanceof Error ? error.message : error).startsWith(
        "No Rehearsal configuration",
      )
    ) {
      return null;
    }
    throw error;
  }
};

export const runRehearsalInit = async ({ projectRoot, flags }: InitOptions) => {
  const inspected = await inspectDetectedProject({ projectRoot });
  const detected = {
    ...inspected,
    migrationHistory: detectedMigrationHistory(inspected),
  };
  const destination = join(projectRoot, "rehearsal.config.mjs");
  const existingPath = await findExistingConfig({
    projectRoot,
    configPath: flags.configPath,
  });
  if (existingPath) {
    if (flags.write) {
      throw new Error(
        `A Rehearsal configuration already exists at ${relative(projectRoot, existingPath)}; Rehearsal will not overwrite it.`,
      );
    }
    const loaded = await loadRehearsalConfig({
      projectRoot,
      ...(flags.configPath === undefined
        ? {}
        : { configPath: flags.configPath }),
    });
    let source: string;
    if (loaded.config.sqlite) {
      source = await readFile(existingPath, "utf8");
    } else if (loaded.config.supabase) {
      const { api, database, studio } = loaded.config.runtime.ports;
      if (api === undefined || studio === undefined || database === undefined) {
        throw new Error(
          "The normalized Supabase configuration is missing its API or Studio port.",
        );
      }
      source = renderDetectedConfig(detected, {
        applicationUrl: loaded.config.runtime.applicationUrl,
        ports: { api, database, studio },
      });
    } else {
      const databasePort = loaded.config.runtime.ports.database;
      if (databasePort === undefined)
        throw new Error(
          "The configured database target requires its database port.",
        );
      source = loaded.config.mysql
        ? renderDetectedMysqlConfig(detected, {
            applicationUrl: loaded.config.runtime.applicationUrl,
            databasePort,
            engine: loaded.config.mysql.engine,
          })
        : renderDetectedPostgresqlConfig(detected, {
            applicationUrl: loaded.config.runtime.applicationUrl,
            databasePort,
          });
    }
    const usesLegacyAuthentication = Boolean(
      loaded.config.supabase?.serviceEnvironmentFile ||
      loaded.config.safety.authenticationProviders.length,
    );
    const availableOptions =
      loaded.config.supabase && !loaded.config.supabase.authentication
        ? [
            {
              path: "supabase.authentication",
              summary: usesLegacyAuthentication
                ? "A declarative Google/GitHub replacement is available; replace the legacy provider fields together after review."
                : "Configure local Google or GitHub sign-in with credentials kept outside tracked files.",
            },
          ]
        : [];
    return {
      mode: "current-template",
      destination: relative(projectRoot, existingPath),
      detected,
      source,
      availableOptions,
      nextAction:
        "Your existing configuration was not changed. Compare it with this installed-release template to discover new optional keys.",
    };
  }

  const target = detectedRuntimeTarget(detected);
  const source =
    target === "supabase"
      ? renderDetectedConfig(detected)
      : target === "sqlite"
        ? renderDetectedSqliteConfig(detected)
        : renderDetectedPostgresqlConfig(detected);
  if (flags.write) {
    await writeFile(destination, source, { flag: "wx", mode: 0o600 });
  }
  return {
    mode: flags.write ? "written" : "preview",
    destination: relative(projectRoot, destination),
    detected,
    source,
    availableOptions: [],
    nextAction: flags.write
      ? "Review the generated safety settings and run rehearsal doctor."
      : "Review this preview, then rerun rehearsal init --write to create it.",
  };
};
