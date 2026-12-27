/** Exact successful listings prove absence; failed clients preserve runtime recovery. */
import { createOwnedDockerResources } from "../docker_owned_resources.mjs";
import type {
  runPostgresqlCommand,
  PostgresqlCommandOptions,
} from "./postgresql_process.mjs";
export const createPostgresqlResourceManagement = ({
  runCommand,
  containerName,
  volumeName,
  projectId,
}: {
  runCommand: (
    command: string,
    args: readonly string[],
    options?: Pick<
      PostgresqlCommandOptions,
      "capture" | "purpose" | "allowFailure"
    >,
  ) => ReturnType<typeof runPostgresqlCommand>;
  containerName: string;
  volumeName: string;
  projectId: string;
}) => {
  const { assertOwnedResource, removeResources } = createOwnedDockerResources({
    engine: "PostgreSQL",
    runCommand,
    containerName,
    volumeName,
    projectId,
  });
  return { assertOwnedResource, removeResources };
};
