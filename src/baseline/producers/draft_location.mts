/**
 * Where `baseline draft` puts a config's records and ledger. Each config gets a
 * folder of its own, so a second database's draft never meets the first one's.
 */

import { basename, dirname, relative, resolve, sep } from "node:path";
import { findRehearsalConfigPath } from "../../project/configuration/configuration_discovery.mjs";
import { shellArgument } from "../../shared/human_output.mjs";
import { draftError } from "./draft_common.mjs";

export interface DraftLocation {
  /** Project-relative folder for the drafted files, with forward slashes. */
  readonly folder: string;
  /** ` --config=…` for a printed command, or "" for the project's default config. */
  readonly configFlag: string;
}

const DEFAULT_FOLDER = "rehearsal";
// One plain path segment; `..` and leading dots never name a folder.
const FOLDER_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9_-]|\.(?!\.)){0,63}$/u;

/**
 * `rehearsal.publication.config.mjs` names the folder `publication`. A config
 * file named `rehearsal.config.*` outside the default places is named by its
 * folder, as in `infrastructure/rehearsal/publication/rehearsal.config.mjs`.
 */
const configName = (projectRoot: string, configPath: string): string => {
  const name = basename(configPath)
    .replace(/\.(?:mjs|cjs|js|mts|cts|ts)$/u, "")
    .replace(/\.config$/u, "")
    .replace(/^rehearsal\./u, "");
  if (name !== "rehearsal") return name;
  return dirname(configPath) === projectRoot
    ? ""
    : basename(dirname(configPath));
};

export const draftLocation = async (loaded: {
  readonly projectRoot: string;
  readonly configPath: string;
}): Promise<DraftLocation> => {
  const projectRoot = resolve(loaded.projectRoot);
  const configPath = resolve(loaded.configPath);
  const defaultConfig = await findRehearsalConfigPath({ projectRoot }).then(
    (path) => resolve(path),
    () => undefined,
  );
  if (configPath === defaultConfig)
    return { folder: DEFAULT_FOLDER, configFlag: "" };
  const project = relative(projectRoot, configPath).split(sep).join("/");
  const name = configName(projectRoot, configPath);
  if (!FOLDER_NAME.test(name))
    throw draftError(
      "BASELINE_DRAFT_CONFIG_UNNAMED",
      `Rehearsal can't name a folder for the drafted files of ${project}.`,
      [
        "Name the config file rehearsal.<name>.config.mjs, using letters, digits, dots, hyphens or underscores; its drafted files then go to rehearsal/<name>/.",
      ],
    );
  return {
    folder: `${DEFAULT_FOLDER}/${name}`,
    configFlag: ` --config=${shellArgument(project)}`,
  };
};
