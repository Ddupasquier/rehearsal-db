/**
 * `rehearsal try`: check this host and Node.js, copy the bundled SQLite sample
 * into a new private folder, then run this package's CLI there for baseline,
 * candidates and run. Nothing reads or writes the current directory.
 */
import { spawn, spawnSync } from "node:child_process";
import type { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  REHEARSAL_EXIT_CODES,
  RehearsalError,
} from "../../shared/diagnostics.mjs";
import { inspectHostPlatform } from "../../shared/host_platform.mjs";
import { createCleanProcessEnvironment } from "../../shared/process_environment.mjs";
import {
  QUALIFIED_SQLITE_VERSIONS,
  SQLITE_RUNTIME_REMEDIATION,
  describeSqliteRuntime,
  isQualifiedSqliteVersion,
} from "../../targets/sqlite/sqlite_qualification.mjs";
import {
  SqliteWorkerFailure,
  runSqliteWorkerJob,
} from "../../targets/sqlite/sqlite_worker_process.mjs";
import { runtimeActionCopy } from "../presentation/runtime_action_copy.mjs";
import { readLatestRunResult } from "../results/run_result_storage.mjs";
import {
  TRY_SAMPLE_DATABASE,
  TRY_SAMPLE_LEDGER,
  materializeTrySample,
  removeTrySample,
} from "./try_sample.mjs";
import type { TrySample } from "./try_sample.mjs";

const CLI_ENTRY = fileURLToPath(new URL("../rehearsal.mjs", import.meta.url));
const TRY_COMMAND = "npx @rehearsal-db/core try";
const NOTHING_CREATED = "rehearsal try created no sample folder or database.";
const INDENT = "    ";
const MAXIMUM_CAPTURED_CHARACTERS = 1024 * 1024;

const probeSqliteWorker = () =>
  runSqliteWorkerJob(
    { operation: "probe", maximumBytes: 8 * 1024 * 1024 },
    { timeoutMs: 5000 },
  );

// The same bounded check `rehearsal doctor` uses for SQLite open-handle inspection.
const lsofResponds = (): boolean => {
  const result = spawnSync("lsof", ["-v"], {
    env: createCleanProcessEnvironment(),
    timeout: 2000,
    maxBuffer: 65536,
    encoding: "utf8",
  });
  return !result.error && result.status === 0;
};

export interface TryRuntimeOptions {
  readonly platform?: NodeJS.Platform;
  readonly temporaryDirectory?: string;
  readonly versions?: Readonly<Record<string, string | undefined>>;
  /** The existing capability probe: a SQLite worker on this executable. */
  readonly probeSqlite?: () => Promise<unknown>;
  readonly lsofAvailable?: () => boolean;
}

/** Refuse before anything is created when this host or Node.js cannot run the sample. */
export const checkTryRuntime = async ({
  platform = process.platform,
  temporaryDirectory = tmpdir(),
  versions = process.versions,
  probeSqlite = probeSqliteWorker,
  lsofAvailable = lsofResponds,
}: TryRuntimeOptions = {}): Promise<void> => {
  const host = await inspectHostPlatform({
    projectRoot: temporaryDirectory,
    platform,
  });
  if (!host.supported)
    throw new RehearsalError({
      category: "unsafe_environment",
      code: "HOST_PLATFORM_UNSUPPORTED",
      message: host.detail,
      expected: "macOS, Linux, or WSL 2 with a Linux temporary folder",
      actual: host.kind,
      refused: NOTHING_CREATED,
      suggestions:
        host.kind === "windows"
          ? [
              `Use WSL 2: run wsl --install -d Ubuntu in PowerShell, open Ubuntu, install Node.js there and run ${TRY_COMMAND} inside it. The sample needs no Docker.`,
              SQLITE_RUNTIME_REMEDIATION,
            ]
          : [host.remediation],
    });
  try {
    await probeSqlite();
  } catch (error) {
    const runtime = describeSqliteRuntime(versions);
    if (
      error instanceof SqliteWorkerFailure &&
      error.kind === "backend-unavailable"
    )
      throw new RehearsalError({
        category: "runtime_dependency_failure",
        code: error.code,
        message: isQualifiedSqliteVersion(versions.sqlite)
          ? `${runtime} without the SQLite authorizer, defensive-mode or backup API that Rehearsal needs.`
          : `${runtime}, which Rehearsal has not qualified for SQLite rehearsals.`,
        expected: `A Node.js release that bundles SQLite ${QUALIFIED_SQLITE_VERSIONS.join(" or ")}`,
        refused: NOTHING_CREATED,
        suggestions: [
          SQLITE_RUNTIME_REMEDIATION,
          `Then run ${TRY_COMMAND} again.`,
        ],
      });
    throw new RehearsalError({
      category: "runtime_dependency_failure",
      code:
        error instanceof SqliteWorkerFailure
          ? error.code
          : "SQLITE_PROBE_FAILED",
      message: `Rehearsal could not confirm that ${runtime} can run SQLite rehearsals.`,
      refused: NOTHING_CREATED,
      suggestions: [
        error instanceof SqliteWorkerFailure &&
        error.kind === "memory-observation"
          ? "Install the system ps tool (procps on Debian or Ubuntu); Rehearsal uses it to watch the SQLite worker's memory."
          : "Run the command once more. If it fails again, report it with the diagnostic below.",
      ],
      cause: error,
    });
  }
  if (!lsofAvailable())
    throw new RehearsalError({
      category: "runtime_dependency_failure",
      code: "SQLITE_OPEN_HANDLE_INSPECTOR_UNAVAILABLE",
      message:
        "rehearsal try needs the system lsof tool, which Rehearsal uses to check open files before it replaces a SQLite sandbox.",
      refused: NOTHING_CREATED,
      suggestions: [
        `Install lsof (for example sudo apt install lsof on Ubuntu), then run ${TRY_COMMAND} again.`,
      ],
    });
};

export interface TryCliOutcome {
  readonly exitCode: number | null;
  readonly stdout: string;
}

export type RunTryCli = (
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
    readonly onStdout: (text: string) => void;
    readonly onStderr: (text: string) => void;
  },
) => Promise<TryCliOutcome>;

/**
 * Run this package's CLI with this Node.js. The child stays in the terminal's
 * process group, so Ctrl+C reaches it directly and it cancels its own operation.
 */
const runPackageCli: RunTryCli = (args, { cwd, env, onStdout, onStderr }) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (text: string) => {
      if (stdout.length < MAXIMUM_CAPTURED_CHARACTERS) stdout += text;
      onStdout(text);
    });
    child.stderr.on("data", onStderr);
    child.once("error", reject);
    child.once("close", (exitCode) => resolve({ exitCode, stdout }));
  });

const withoutStyle = (line: string) => line.replace(/\x1b\[[0-9;]*m/gu, "");

/** `run`'s advice about the sample's sandbox, left out when try removes the sample next. */
const RUN_ADVICE: ReadonlySet<string> = new Set(
  (["running", "stopped", "removed"] as const).map(
    (runtimeState) =>
      runtimeActionCopy({
        action: "run",
        sqlite: true,
        hasApplicationLaunch: false,
        runtimeState,
      }).nextAction,
  ),
);

/** Relay a child's lines indented, holding the last one so it can move to the end. */
const createLineRelay = (
  write: (line: string) => void,
  omitted: ReadonlySet<string> = new Set(),
) => {
  let partial = "";
  let blanks = 0;
  let held: { blanks: number; line: string } | null = null;
  const release = () => {
    if (!held) return;
    for (let index = 0; index < held.blanks; index += 1) write("");
    write(`${INDENT}${held.line}`);
    held = null;
  };
  const accept = (line: string) => {
    if (!line.trim()) {
      blanks += 1;
      return;
    }
    if (omitted.has(withoutStyle(line).trim())) {
      blanks = 0;
      return;
    }
    release();
    held = { blanks, line };
    blanks = 0;
  };
  return {
    push(text: string) {
      const lines = `${partial}${text}`.split(/\r?\n/u);
      partial = lines.pop() ?? "";
      lines.forEach(accept);
    },
    /** End the stream and return its last line, still unprinted. */
    end(): string | null {
      if (partial) accept(partial);
      partial = "";
      return held ? withoutStyle(held.line).trim() : null;
    },
    release,
    discard() {
      held = null;
    },
  };
};

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const confirmSampleCandidates = (
  stdout: string,
  expected: ReadonlyMap<string, string>,
): { digest: string; filenames: string[] } | null => {
  let data: unknown;
  try {
    data = (JSON.parse(stdout) as { data?: unknown }).data;
  } catch {
    return null;
  }
  const { candidateSha256, candidates } = (data ?? {}) as {
    candidateSha256?: unknown;
    candidates?: unknown;
  };
  if (
    typeof candidateSha256 !== "string" ||
    !/^[a-f0-9]{64}$/u.test(candidateSha256) ||
    !Array.isArray(candidates) ||
    candidates.length !== expected.size
  )
    return null;
  const filenames: string[] = [];
  for (const candidate of candidates as unknown[]) {
    const { filename, sha256 } = (candidate ?? {}) as {
      filename?: unknown;
      sha256?: unknown;
    };
    if (typeof filename !== "string" || expected.get(filename) !== sha256)
      return null;
    filenames.push(filename);
  }
  return { digest: candidateSha256, filenames };
};

const INTRODUCTION = [
  "REHEARSAL TRY — BUNDLED SAMPLE DATA",
  "A small library database with synthetic members, books and loans, one pending",
  "migration and a proof script, copied into a new private folder. Your projects",
  "and databases are not touched.",
];
const STEPS = [
  [
    "1/3 Create a baseline",
    "Rehearsal snapshots the sample database, replaces member names and emails as",
    "its privacy policy says, and keeps the result as the baseline every run",
    "starts from.",
  ],
  [
    "2/3 Review the pending migration",
    "Rehearsal lists the migrations the baseline does not include and fingerprints",
    "them. In your project you review these files before you confirm the digest;",
    "here try confirms the bundled sample file for you.",
  ],
  [
    "3/3 Rehearse the migration",
    "Rehearsal restores the baseline into a disposable copy, applies the confirmed",
    "migration, checks integrity and foreign keys, then runs the sample's proof",
    "script against the copy.",
  ],
] as const;
export const TRY_NEXT_STEPS = Object.freeze([
  "Next, in your own project:",
  "  npm install --save-dev @rehearsal-db/core, then npx @rehearsal-db/core guide",
  "  Guide: https://ddupasquier.github.io/rehearsal-db/getting-started/",
]);

const TRY_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
type TrySignal = (typeof TRY_SIGNALS)[number];
const SIGNAL_EXIT_CODES: Readonly<Record<TrySignal, number>> = {
  SIGINT: 130,
  SIGTERM: 143,
  SIGHUP: 129,
};

export interface TryRehearsalOptions {
  readonly keep?: boolean;
  readonly temporaryDirectory?: string;
  readonly checkRuntime?: (options: {
    temporaryDirectory: string;
  }) => Promise<void>;
  readonly materialize?: typeof materializeTrySample;
  readonly runCli?: RunTryCli;
  readonly signalTarget?: Pick<EventEmitter, "on" | "removeListener">;
  readonly write?: (line: string) => void;
  readonly writeError?: (line: string) => void;
}

/** Returns the exit code. Refusals before anything is created throw instead. */
export const runTryRehearsal = async ({
  keep = false,
  temporaryDirectory = tmpdir(),
  checkRuntime = checkTryRuntime,
  materialize = materializeTrySample,
  runCli = runPackageCli,
  signalTarget = process,
  write = (line) => console.log(line),
  writeError = (line) => console.error(line),
}: TryRehearsalOptions = {}): Promise<number> => {
  // Ctrl+C reaches the running child from the terminal; try waits for that child
  // to finish its own cancellation, starts nothing new and keeps the folder.
  const interruption: { signal: TrySignal | null } = { signal: null };
  const handlers = TRY_SIGNALS.map(
    (signal) =>
      [
        signal,
        () => {
          interruption.signal ??= signal;
        },
      ] as const,
  );
  for (const [signal, handler] of handlers) signalTarget.on(signal, handler);
  try {
    try {
      await checkRuntime({ temporaryDirectory });
    } catch (error) {
      if (!interruption.signal) throw error;
    }
    if (interruption.signal) {
      writeError("Interrupted before anything was created.");
      return SIGNAL_EXIT_CODES[interruption.signal];
    }
    const sample = await materialize({ temporaryDirectory });
    return await rehearseSample({
      sample,
      keep,
      runCli,
      write,
      writeError,
      interruption,
    });
  } finally {
    for (const [signal, handler] of handlers)
      signalTarget.removeListener(signal, handler);
  }
};

const rehearseSample = async ({
  sample,
  keep,
  runCli,
  write,
  writeError,
  interruption,
}: {
  sample: TrySample;
  keep: boolean;
  runCli: RunTryCli;
  write: (line: string) => void;
  writeError: (line: string) => void;
  interruption: { signal: TrySignal | null };
}): Promise<number> => {
  const keptLines = (lead: string) => [
    "",
    `${lead} ${sample.projectRoot}`,
    `Delete it when you're done: rm -rf ${shellQuote(sample.root)}`,
  ];
  const stop = (exitCode: number | null, finalLine: string): number => {
    keptLines(
      interruption.signal
        ? "Interrupted. The sample folder was kept:"
        : "The sample folder was kept for inspection:",
    ).forEach(write);
    write("");
    write(finalLine);
    if (interruption.signal) return SIGNAL_EXIT_CODES[interruption.signal];
    return exitCode !== null && exitCode !== 0
      ? exitCode
      : REHEARSAL_EXIT_CODES.internal_failure;
  };
  const environment = createCleanProcessEnvironment({
    overrides: {
      // The proof runs as `node proof.mjs`; make that the Node.js running try.
      PATH: [dirname(process.execPath), process.env.PATH]
        .filter(Boolean)
        .join(delimiter),
      REHEARSAL_USER_STATE_DIRECTORY: sample.stateDirectory,
      REHEARSAL_UPDATE_CHECK: "off",
    },
  });
  const runStep = async (args: readonly string[], relayStdout: boolean) => {
    const stdout = createLineRelay(write, keep ? undefined : RUN_ADVICE);
    const stderr = createLineRelay(writeError);
    const outcome = await runCli([...args, `--config=${sample.configPath}`], {
      cwd: sample.projectRoot,
      env: environment,
      onStdout: (text) => {
        if (relayStdout) stdout.push(text);
      },
      onStderr: (text) => stderr.push(text),
    });
    return {
      outcome,
      stdout,
      stderr,
      lastStdout: stdout.end(),
      lastStderr: stderr.end(),
      failed: outcome.exitCode !== 0 || interruption.signal !== null,
    };
  };
  const notRehearsed =
    "✗ Rehearsal try stopped before the run · nothing was rehearsed";
  const heading = (lines: readonly string[]) => {
    write("");
    write(lines[0]!);
    for (const line of lines.slice(1)) write(`${INDENT}${line}`);
  };

  try {
    INTRODUCTION.forEach(write);
    write(`Sample: ${sample.projectRoot}`);
    // Each later step starts only after the previous one passed uninterrupted.
    if (interruption.signal) return stop(null, notRehearsed);

    heading(STEPS[0]);
    const baseline = await runStep(
      [
        "baseline",
        "create",
        `--records=${TRY_SAMPLE_DATABASE}`,
        `--ledger=${TRY_SAMPLE_LEDGER}`,
      ],
      true,
    );
    baseline.stdout.release();
    baseline.stderr.release();
    if (baseline.failed) return stop(baseline.outcome.exitCode, notRehearsed);

    heading(STEPS[1]);
    const candidates = await runStep(["candidates", "--json"], false);
    candidates.stderr.release();
    if (candidates.failed)
      return stop(candidates.outcome.exitCode, notRehearsed);
    const confirmed = confirmSampleCandidates(
      candidates.outcome.stdout,
      sample.pendingMigrations,
    );
    if (!confirmed) {
      writeError(
        `${INDENT}The pending migrations did not match the bundled sample files, so try confirmed nothing.`,
      );
      return stop(null, notRehearsed);
    }
    for (const filename of confirmed.filenames) write(`${INDENT}→ ${filename}`);
    write(`${INDENT}Candidate digest: ${confirmed.digest}`);

    heading(STEPS[2]);
    const run = await runStep(
      ["run", `--confirm-candidates=${confirmed.digest}`],
      true,
    );
    let saved: string | null = null;
    try {
      saved =
        (await readLatestRunResult(join(sample.projectRoot, ".rehearsal")))
          ?.line ?? null;
    } catch {
      // A missing or unreadable summary falls back to the line run printed.
    }
    const printed = [run.lastStderr, run.lastStdout].find(
      (line) => line !== null && /^[✓✗] /u.test(line),
    );
    const resultLine = saved ?? printed ?? null;
    for (const [relay, line] of [
      [run.stdout, run.lastStdout],
      [run.stderr, run.lastStderr],
    ] as const)
      if (line !== null && line === resultLine) relay.discard();
      else relay.release();
    if (run.failed)
      return stop(
        run.outcome.exitCode,
        resultLine ?? "✗ The sample rehearsal did not pass",
      );

    write("");
    if (keep) {
      write(`Kept the sample project: ${sample.projectRoot}`);
      write(
        `Its README.md explains the files. Delete it when you're done: rm -rf ${shellQuote(sample.root)}`,
      );
    } else {
      try {
        await removeTrySample(sample);
        write("Removed the sample folder.");
      } catch (error) {
        writeError(
          `Could not remove the sample folder (${error instanceof Error ? error.message : String(error)}). Delete it with: rm -rf ${shellQuote(sample.root)}`,
        );
      }
    }
    write("");
    write(resultLine ?? "✓ The sample rehearsal passed");
    write("");
    TRY_NEXT_STEPS.forEach(write);
    return 0;
  } catch (error) {
    keptLines("The sample folder was kept for inspection:").forEach(writeError);
    throw error;
  }
};
