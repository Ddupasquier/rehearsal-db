/** Rehearsal's durable per-user state root; never a per-run temporary directory. */
import { userInfo } from "node:os";
import { isAbsolute, join } from "node:path";

export const rehearsalUserStateDirectory = (
  stateDirectory?: string,
): string => {
  const home = userInfo().homedir;
  const root =
    stateDirectory ??
    process.env.REHEARSAL_USER_STATE_DIRECTORY ??
    (process.platform === "darwin"
      ? join(home, "Library", "Application Support", "Rehearsal")
      : join(home, ".local", "state", "rehearsal"));
  if (!isAbsolute(root) || root.includes("\0"))
    throw new Error(
      "REHEARSAL_USER_STATE_DIRECTORY must be an absolute local state directory.",
    );
  return root;
};
