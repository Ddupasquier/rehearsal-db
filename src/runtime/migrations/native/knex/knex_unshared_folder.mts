/** What to say when the Docker engine cannot see the folder the isolated worker mounts. */
import type { KnexFailureDiagnostic } from "./knex_failure_diagnostic.mjs";
import { isolatedToolLabel } from "../isolated_worker_label.mjs";

/**
 * The Docker engine could not see the project folder: the isolated Knex worker mounts its
 * inputs from the runtime folder, which always sits inside the project.
 */
export const knexUnsharedFolderFailure = (
  { nativeFailure }: { nativeFailure?: KnexFailureDiagnostic | undefined },
  {
    projectRoot,
    config,
  }: {
    projectRoot: string;
    /** Names the tool whose migrations the worker runs, on whichever database. */
    config: {
      postgresql?: { migrationTool?: { kind: string } } | null;
      mysql?: { migrationTool?: { kind: string } } | null;
    };
  },
) =>
  nativeFailure?.primary.reason === "engine-folder-unshared"
    ? {
        message: `The Docker engine cannot see ${projectRoot}, so the isolated ${isolatedToolLabel(config.postgresql?.migrationTool ?? config.mysql?.migrationTool)} worker could not mount this project's migrations. No worker was created.`,
        suggestions: [
          `Share ${projectRoot} with the Docker engine, then run the command again. On Colima, add it to the mounts list in your profile's colima.yaml and restart Colima; on Docker Desktop, add it under Settings > Resources > File sharing. Read-only sharing is enough.`,
        ],
      }
    : undefined;
