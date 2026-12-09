/**
 * Keep stray stdout writes away from Rehearsal's own result.
 *
 * Project code that Rehearsal evaluates in-process (rehearsal.config.mjs and
 * anything it imports) can print to stdout. While a redirection scope is open,
 * those writes go to stderr instead, so a --json envelope stays parseable and
 * human output keeps its shape. Rehearsal writes its own result through
 * writeStdoutResult, which always reaches the real stdout.
 */

type StdoutWrite = typeof process.stdout.write;

interface RedirectionScope {
  bytes: number;
}

const activeScopes = new Set<RedirectionScope>();
let originalWrite: StdoutWrite | null = null;

const chunkBytes = (chunk: unknown, encoding: unknown): number => {
  if (typeof chunk === "string") {
    return Buffer.byteLength(
      chunk,
      typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8",
    );
  }
  return chunk instanceof Uint8Array ? chunk.byteLength : 0;
};

const redirectedWrite = function (
  this: unknown,
  chunk: unknown,
  ...rest: unknown[]
): boolean {
  const bytes = chunkBytes(chunk, rest[0]);
  for (const scope of activeScopes) scope.bytes += bytes;
  return (process.stderr.write as (...args: unknown[]) => boolean).call(
    process.stderr,
    chunk,
    ...rest,
  );
} as StdoutWrite;

export interface StdoutRedirection {
  /** Bytes moved from stdout to stderr while this scope was open. */
  readonly redirectedBytes: () => number;
  /** Close this scope. Stdout is restored once every open scope is closed. */
  readonly restore: () => void;
}

/** Send every stdout write to stderr until the returned scope is restored. */
export const redirectStdoutToStderr = (): StdoutRedirection => {
  const scope: RedirectionScope = { bytes: 0 };
  if (activeScopes.size === 0) {
    originalWrite = process.stdout.write;
    process.stdout.write = redirectedWrite;
  }
  activeScopes.add(scope);
  let open = true;
  return {
    redirectedBytes: () => scope.bytes,
    restore: () => {
      if (!open) return;
      open = false;
      activeScopes.delete(scope);
      if (activeScopes.size > 0 || originalWrite === null) return;
      // Leave a writer that someone else installed meanwhile in place.
      if (process.stdout.write === redirectedWrite) {
        process.stdout.write = originalWrite;
      }
      originalWrite = null;
    },
  };
};

/** Write one line of Rehearsal's own result to the real stdout. */
export const writeStdoutResult = (text: string): void => {
  const write = originalWrite ?? process.stdout.write;
  write.call(process.stdout, `${text}\n`);
};
