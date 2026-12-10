const MEMORY_UNITS: Readonly<Record<string, number>> = Object.freeze({
  b: 1,
  kb: 1e3,
  mb: 1e6,
  gb: 1e9,
  tb: 1e12,
  kib: 1024,
  mib: 1024 ** 2,
  gib: 1024 ** 3,
  tib: 1024 ** 4,
});

/** Below this much free engine memory, a Supabase startup failure is likely a shortage. */
export const LOW_ENGINE_MEMORY_BYTES = 2 * 1024 ** 3;

/** Sum the used side of `docker stats --format {{.MemUsage}}` lines ("123MiB / 3.8GiB"). */
export const parseDockerMemoryUsage = (output: string): number | null => {
  let total = 0;
  for (const line of output.split("\n").map((entry) => entry.trim())) {
    if (!line) continue;
    const match = line.match(/^([0-9]+(?:\.[0-9]+)?)\s*([a-z]+)\s*\//iu);
    const unit = match?.[2] ? MEMORY_UNITS[match[2].toLowerCase()] : undefined;
    if (!match?.[1] || unit === undefined) return null;
    total += Number(match[1]) * unit;
  }
  return Math.round(total);
};

/** Free memory is the engine total minus what running containers report using. */
export const engineFreeMemory = (
  memoryBytes: number,
  statsOutput: string | null,
) => {
  const containerMemoryBytes =
    statsOutput === null ? null : parseDockerMemoryUsage(statsOutput);
  return containerMemoryBytes === null
    ? {}
    : {
        containerMemoryBytes,
        freeMemoryBytes: Math.max(0, memoryBytes - containerMemoryBytes),
      };
};

type EngineMemory = {
  readonly memoryBytes: number;
  readonly runningContainers: number;
  readonly freeMemoryBytes?: number;
};

/** The low-memory hint for a failed Supabase startup, or null when memory looks sufficient. */
export const lowEngineMemoryHint = (
  target: string,
  capacity: EngineMemory | undefined,
): string | null => {
  const free = capacity?.freeMemoryBytes;
  if (target !== "supabase" || free === undefined || !capacity) return null;
  if (free >= LOW_ENGINE_MEMORY_BYTES) return null;
  const gib = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);
  return `Low engine memory: about ${gib(free)} GiB of ${gib(capacity.memoryBytes)} GiB was free with ${capacity.runningContainers} containers running, which is likely too little for Supabase to start. Stop stacks you own or give Docker/Colima more memory, then retry.`;
};
