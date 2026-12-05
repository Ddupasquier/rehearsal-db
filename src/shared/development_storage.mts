import { isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";

export const rehearsalCoordinationDirectory = (
  name: "rehearsal-db-operation-locks" | "rehearsal-db-operation-activity",
  environment: NodeJS.ProcessEnv = process.env,
): string => {
  const stateDirectory = environment.REHEARSAL_USER_STATE_DIRECTORY;
  if (stateDirectory === undefined) return join(tmpdir(), name);
  if (!isAbsolute(stateDirectory) || stateDirectory.includes("\0"))
    throw new Error(
      "REHEARSAL_USER_STATE_DIRECTORY must be an absolute local state directory.",
    );
  return join(stateDirectory, name);
};
