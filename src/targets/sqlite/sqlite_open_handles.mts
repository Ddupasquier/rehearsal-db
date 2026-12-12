/**
 * The fixed lsof the SQLite sandbox runs before it replaces or discards files.
 * Readiness checks probe this same file, so a PATH without it cannot fail a check
 * the sandbox would pass, and a different lsof on PATH cannot pass one it would fail.
 */
import { spawnSync } from "node:child_process";
import { createCleanProcessEnvironment } from "../../shared/process_environment.mjs";

export const sqliteOpenHandleInspector = (
  platform: NodeJS.Platform = process.platform,
): string | null =>
  platform === "darwin"
    ? "/usr/sbin/lsof"
    : platform === "linux"
      ? "/usr/bin/lsof"
      : null;

/** Bounded check that the inspector runs; any failure counts as unavailable. */
export const sqliteOpenHandleInspectorResponds = (
  platform: NodeJS.Platform = process.platform,
): boolean => {
  const command = sqliteOpenHandleInspector(platform);
  if (command === null) return false;
  const result = spawnSync(command, ["-v"], {
    env: createCleanProcessEnvironment(),
    timeout: 2000,
    maxBuffer: 65536,
    encoding: "utf8",
  });
  return !result.error && result.status === 0;
};

/** How to provide the inspector on this platform. */
export const sqliteOpenHandleInspectorRemedy = (
  platform: NodeJS.Platform = process.platform,
): string =>
  platform === "darwin"
    ? "macOS includes /usr/sbin/lsof; check that /usr/sbin/lsof -v runs"
    : "Install lsof so /usr/bin/lsof exists, for example with sudo apt install lsof on Debian, Ubuntu or WSL 2";
