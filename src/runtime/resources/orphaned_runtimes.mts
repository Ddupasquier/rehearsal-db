/**
 * Purpose: Find and remove the database runtimes this project once started
 * under a runtime ID its configuration no longer names.
 *
 * Selection needs both proofs: a per-machine record that Rehearsal started the
 * runtime for this project, and Docker ownership labels on every resource.
 * Anything unlabelled, conflicting or beyond the bounds is left alone.
 */
import type { SpawnSyncReturns } from "node:child_process";
import { access, realpath } from "node:fs/promises";
import { basename, isAbsolute, relative } from "node:path";
import { assertDockerResourceLabels } from "../../targets/docker_resource_ownership.mjs";
import type {
  RecordedRuntime,
  RecordedRuntimeTarget,
} from "./runtime_record.mjs";

export interface OrphanedRuntime {
  readonly target: RecordedRuntimeTarget;
  readonly runtimeId: string;
  /** The configuration that started it, relative to the project root; never absolute. */
  readonly configPath: string;
  readonly configRemoved: boolean;
  readonly recordedAt: string;
  /** Earliest creation time among its Docker resources. */
  readonly createdAt: string | null;
  /** Total volume size Docker reported; null when it could not measure all of them. */
  readonly bytes: number | null;
  readonly containers: readonly string[];
  readonly volumes: readonly string[];
  readonly networks: readonly string[];
}

export type DockerQuery = (
  args: readonly string[],
  allowFailure?: boolean,
) => SpawnSyncReturns<string>;

export interface ReferencedRuntime {
  readonly target: RecordedRuntimeTarget;
  readonly runtimeId: string;
  readonly configPath: string;
}

const MAXIMUM_CANDIDATES = 100;
const MAXIMUM_CONTAINERS = 64;
const MAXIMUM_VOLUMES = 64;
const MAXIMUM_NETWORKS = 16;
const fullIdPattern = /^[a-f0-9]{64}$/u;
const volumeNamePattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$/u;

const ownershipLabel = (target: RecordedRuntimeTarget) =>
  target === "supabase"
    ? "com.supabase.cli.project"
    : "com.rehearsal-db.project";

const lines = (value: unknown): string[] =>
  String(value ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  );

const canonical = (path: string): Promise<string> =>
  realpath(path).catch(() => path);

/**
 * A record is a cleanup candidate when it belongs to this project root, names a
 * runtime no current target references, and came from one of this project's
 * configurations or from a configuration file that no longer exists.
 */
export const selectOrphanCandidates = async ({
  records,
  projectRoot,
  referenced,
}: {
  records: readonly RecordedRuntime[];
  projectRoot: string;
  referenced: readonly ReferencedRuntime[];
}): Promise<{ record: RecordedRuntime; configRemoved: boolean }[]> => {
  const root = await canonical(projectRoot);
  const inUse = new Set(
    referenced.map(({ target, runtimeId }) => `${target}:${runtimeId}`),
  );
  const configurations = new Set(
    await Promise.all(
      referenced.map(({ configPath }) => canonical(configPath)),
    ),
  );
  const candidates: { record: RecordedRuntime; configRemoved: boolean }[] = [];
  for (const record of records) {
    if (
      record.projectRoot !== root ||
      inUse.has(`${record.target}:${record.runtimeId}`)
    )
      continue;
    const configRemoved = !(await exists(record.configPath));
    if (configRemoved || configurations.has(record.configPath))
      candidates.push({ record, configRemoved });
    if (candidates.length >= MAXIMUM_CANDIDATES) break;
  }
  return candidates;
};

const listOwned = (
  query: DockerQuery,
  target: RecordedRuntimeTarget,
  runtimeId: string,
) => {
  const filter = `label=${ownershipLabel(target)}=${runtimeId}`;
  return {
    containers: lines(
      query([
        "container",
        "ls",
        "--all",
        "--no-trunc",
        "--filter",
        filter,
        "--format",
        "{{.ID}}",
      ]).stdout,
    ).sort(),
    volumes: lines(
      query(["volume", "ls", "--filter", filter, "--format", "{{.Name}}"])
        .stdout,
    ).sort(),
    networks:
      target === "supabase"
        ? lines(
            query([
              "network",
              "ls",
              "--no-trunc",
              "--filter",
              filter,
              "--format",
              "{{.ID}}",
            ]).stdout,
          ).sort()
        : [],
  };
};

/** Inspect labels and creation times; null when any resource is not provably owned. */
const inspectOwned = (
  query: DockerQuery,
  target: RecordedRuntimeTarget,
  runtimeId: string,
  kind: "container" | "volume" | "network",
  names: readonly string[],
): number[] | null => {
  if (!names.length) return [];
  const [labels, created] =
    kind === "container"
      ? [".Config.Labels", ".Created"]
      : kind === "volume"
        ? [".Labels", ".CreatedAt"]
        : [".Labels", ".Created"];
  const result = query(
    [
      kind,
      "inspect",
      "--format",
      `{"labels":{{json ${labels}}},"created":{{json ${created}}}}`,
      ...names,
    ],
    true,
  );
  if (result.error || result.status !== 0) return null;
  const entries = lines(result.stdout);
  if (entries.length !== names.length) return null;
  const times: number[] = [];
  for (const entry of entries) {
    let value: { labels?: unknown; created?: unknown };
    try {
      value = JSON.parse(entry);
      assertDockerResourceLabels({
        labels: value?.labels,
        expectedLabel: ownershipLabel(target),
        projectId: runtimeId,
      });
    } catch {
      return null;
    }
    const time =
      typeof value.created === "string" ? Date.parse(value.created) : NaN;
    if (Number.isFinite(time)) times.push(time);
  }
  return times;
};

const DOCKER_SIZE_UNITS: Readonly<Record<string, number>> = {
  B: 1,
  kB: 1e3,
  KB: 1e3,
  MB: 1e6,
  GB: 1e9,
  TB: 1e12,
  PB: 1e15,
};

/** Docker prints volume sizes in decimal units, for example "1.23GB" or "0B". */
export const parseDockerSize = (value: unknown): number | null => {
  if (typeof value !== "string") return null;
  const match = /^(\d+(?:\.\d+)?)\s?(B|kB|KB|MB|GB|TB|PB)$/u.exec(value.trim());
  return match
    ? Math.round(Number(match[1]) * DOCKER_SIZE_UNITS[match[2]!]!)
    : null;
};

/** One verbose usage read; any unexpected shape leaves sizes unknown. */
const readVolumeSizes = (query: DockerQuery): Map<string, number> => {
  const sizes = new Map<string, number>();
  const result = query(["system", "df", "--verbose", "--format", "json"], true);
  if (result.error || result.status !== 0) return sizes;
  try {
    const usage: unknown = JSON.parse(result.stdout);
    const volumes =
      usage && typeof usage === "object" && !Array.isArray(usage)
        ? (usage as Record<string, unknown>).Volumes
        : undefined;
    if (!Array.isArray(volumes)) return sizes;
    for (const volume of volumes) {
      if (!volume || typeof volume !== "object") continue;
      const { Name, Size } = volume as Record<string, unknown>;
      const bytes = parseDockerSize(Size);
      if (typeof Name === "string" && bytes !== null) sizes.set(Name, bytes);
    }
  } catch {
    sizes.clear();
  }
  return sizes;
};

const describeRuntime = (
  query: DockerQuery,
  {
    record,
    configRemoved,
  }: { record: RecordedRuntime; configRemoved: boolean },
  projectRoot: string,
): OrphanedRuntime | null => {
  const { target, runtimeId } = record;
  const owned = listOwned(query, target, runtimeId);
  if (
    (!owned.containers.length &&
      !owned.volumes.length &&
      !owned.networks.length) ||
    owned.containers.length > MAXIMUM_CONTAINERS ||
    owned.volumes.length > MAXIMUM_VOLUMES ||
    owned.networks.length > MAXIMUM_NETWORKS ||
    owned.containers.some((id) => !fullIdPattern.test(id)) ||
    owned.volumes.some((name) => !volumeNamePattern.test(name)) ||
    owned.networks.some((id) => !fullIdPattern.test(id))
  )
    return null;
  const times: number[] = [];
  for (const [kind, names] of [
    ["container", owned.containers],
    ["volume", owned.volumes],
    ["network", owned.networks],
  ] as const) {
    const created = inspectOwned(query, target, runtimeId, kind, names);
    if (!created) return null;
    times.push(...created);
  }
  const configPath = relative(projectRoot, record.configPath);
  return {
    target,
    runtimeId,
    configPath:
      configPath && !configPath.startsWith("..") && !isAbsolute(configPath)
        ? configPath
        : basename(record.configPath),
    configRemoved,
    recordedAt: record.recordedAt,
    createdAt: times.length ? new Date(Math.min(...times)).toISOString() : null,
    bytes: null,
    ...owned,
  };
};

/** Describe every provably owned orphan; resources are read, never changed. */
export const inspectOrphanedRuntimes = async ({
  query,
  candidates,
  projectRoot,
}: {
  query: DockerQuery;
  candidates: readonly { record: RecordedRuntime; configRemoved: boolean }[];
  projectRoot: string;
}): Promise<OrphanedRuntime[]> => {
  const root = await canonical(projectRoot);
  const runtimes = candidates.flatMap((candidate) => {
    const runtime = describeRuntime(query, candidate, root);
    return runtime ? [runtime] : [];
  });
  if (!runtimes.some((runtime) => runtime.volumes.length)) return runtimes;
  const sizes = readVolumeSizes(query);
  return runtimes.map((runtime) => {
    const measured = runtime.volumes.map((name) => sizes.get(name));
    return {
      ...runtime,
      bytes: measured.every((bytes) => bytes !== undefined)
        ? measured.reduce<number>((total, bytes) => total + bytes!, 0)
        : null,
    };
  });
};

const sameResources = (
  left: Pick<OrphanedRuntime, "containers" | "volumes" | "networks">,
  right: Pick<OrphanedRuntime, "containers" | "volumes" | "networks">,
) =>
  JSON.stringify([left.containers, left.volumes, left.networks]) ===
  JSON.stringify([right.containers, right.volumes, right.networks]);

/**
 * Remove one previewed orphan. Ownership and the exact resource set are proven
 * again first; containers go with their anonymous volumes, then the labelled
 * volumes and networks. Absence is confirmed before the caller forgets it.
 */
export const removeOrphanedRuntime = ({
  query,
  revalidate,
  runtime,
}: {
  query: DockerQuery;
  revalidate: () => void;
  runtime: OrphanedRuntime;
}): void => {
  const changed = () =>
    new Error(
      `Earlier runtime ${runtime.runtimeId} changed after the preview. Nothing further was removed; preview the cleanup again.`,
    );
  revalidate();
  const current = listOwned(query, runtime.target, runtime.runtimeId);
  if (!sameResources(current, runtime)) throw changed();
  for (const [kind, names] of [
    ["container", current.containers],
    ["volume", current.volumes],
    ["network", current.networks],
  ] as const)
    if (!inspectOwned(query, runtime.target, runtime.runtimeId, kind, names))
      throw changed();
  if (current.containers.length) {
    revalidate();
    query(["container", "rm", "--force", "--volumes", ...current.containers]);
  }
  if (current.volumes.length) {
    revalidate();
    query(["volume", "rm", ...current.volumes]);
  }
  if (current.networks.length) {
    revalidate();
    query(["network", "rm", ...current.networks]);
  }
  const remaining = listOwned(query, runtime.target, runtime.runtimeId);
  if (
    remaining.containers.length ||
    remaining.volumes.length ||
    remaining.networks.length
  )
    throw new Error(
      `Rehearsal could not confirm it removed earlier runtime ${runtime.runtimeId}. Check docker ps --all and docker volume ls with --filter label=${ownershipLabel(runtime.target)}=${runtime.runtimeId}.`,
    );
};
