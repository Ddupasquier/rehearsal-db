/** Inspect one owned MySQL or MariaDB sandbox without changing it. */

import {
  parseRuntimeStatusSnapshot,
  RUNTIME_STATUS_SCHEMA_VERSION,
} from "../../runtime/lifecycle/status.mjs";
import type { RuntimeStatusSnapshot } from "../../runtime/lifecycle/status.mjs";
import { hasMatchingRuntimeMarker } from "../../runtime/lifecycle/lifecycle_engine.mjs";
import type { MysqlContainerState } from "./mysql_container.mjs";
import type { MysqlEngineId } from "./mysql_server.mjs";

/** The marker fields that bind a sandbox to one baseline and server. */
export interface MysqlRuntimeIdentity {
  readonly target: MysqlEngineId;
  readonly generationId: string;
  readonly dataSha256: string;
  readonly image: string;
  readonly sqlMode: string;
  readonly collation: string;
}

/** A marker holds the application password, which is 48 hex characters. */
export const hasMysqlApplicationPassword = (
  marker: Readonly<Record<string, unknown>>,
): boolean =>
  typeof marker.databasePassword === "string" &&
  /^[a-f0-9]{48}$/u.test(marker.databasePassword);

export const inspectMysqlRuntimeStatus = async ({
  engineAvailable,
  inspectState,
  serving,
  identity,
  runtimeMarkerPath,
  migrationFailureKept,
  projectId,
  databasePort,
  database,
  candidateSha256,
  candidates,
}: {
  engineAvailable: () => Promise<boolean>;
  inspectState: () => Promise<MysqlContainerState>;
  /** One bounded readiness probe; false means not healthy, not "stopped". */
  serving: () => Promise<boolean>;
  identity: MysqlRuntimeIdentity;
  runtimeMarkerPath: string;
  /** A migration tool's failed run kept its volume; `start` refuses until a reset. */
  migrationFailureKept: boolean;
  projectId: string;
  databasePort: number;
  database: string;
  candidateSha256: string;
  candidates: readonly string[];
}): Promise<RuntimeStatusSnapshot> => {
  // The runtime receipt still matches after a failed migration, but the
  // sandbox can't be opened again until it is reset.
  const verifiedRuntimeAvailable =
    !migrationFailureKept &&
    (await hasMatchingRuntimeMarker({
      path: runtimeMarkerPath,
      expected: { ...identity },
      validate: hasMysqlApplicationPassword,
    }));
  const available = await engineAvailable();
  const container = available ? await inspectState() : "absent";
  const state = !available
    ? "unavailable"
    : container !== "running"
      ? "stopped"
      : (await serving())
        ? "running"
        : "unhealthy";
  return parseRuntimeStatusSnapshot({
    schemaVersion: RUNTIME_STATUS_SCHEMA_VERSION,
    state,
    reason:
      state === "unavailable"
        ? "container_engine_unavailable"
        : state === "stopped"
          ? "runtime_not_running"
          : state === "unhealthy"
            ? "health_check_failed"
            : null,
    runtimeTarget: identity.target,
    projectId,
    verifiedRuntimeAvailable,
    migrationFailureKept,
    endpoint:
      // MariaDB speaks the MySQL protocol, so its endpoint is a MySQL one.
      state === "running"
        ? { kind: "mysql", host: "127.0.0.1", port: databasePort, database }
        : null,
    baselineGenerationId: identity.generationId,
    candidateSha256,
    candidates,
  });
};
