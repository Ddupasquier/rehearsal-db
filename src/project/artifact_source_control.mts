/**
 * Read-only Git checks that keep Rehearsal data directories out of source
 * control. Every command is bounded; a missing Git, a project outside a work
 * tree, or an inconclusive answer produces no warning and never fails doctor.
 */
import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { ARTIFACT_IGNORE_FILENAME } from "../shared/artifact_directory.mjs";
import { getOperationCancellationSignal } from "../shared/cancellation.mjs";
import { runOwnedProcess } from "../shared/owned_process.mjs";
import { withOwnedProcessDeadline } from "../shared/owned_process_deadline.mjs";
import { createCleanProcessEnvironment } from "../shared/process_environment.mjs";

export const ARTIFACT_SOURCE_CONTROL_TIMEOUT_MILLISECONDS = 10_000;
const MAXIMUM_GIT_OUTPUT_BYTES = 1024 * 1024;
/** Git stages files, never bare directories, so probe one synthetic child. */
const IGNORE_PROBE = "rehearsal-ignore-check";

export interface ArtifactSourceControlWarning {
  readonly id: "artifact-directory-tracked" | "artifact-directory-not-ignored";
  /** Project-relative directory; file names and contents are never reported. */
  readonly directory: string;
  readonly detail: string;
  readonly remediation: string;
}

export type ArtifactSourceControlInspection =
  | {
      readonly state: "git-unavailable" | "outside-work-tree" | "inconclusive";
    }
  | {
      readonly state: "checked";
      readonly warnings: readonly ArtifactSourceControlWarning[];
    };

const shellArgument = (value: string): string =>
  /^[\w./-]+$/u.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

const trackedWarning = (directory: string): ArtifactSourceControlWarning => ({
  id: "artifact-directory-tracked",
  directory,
  detail: `Git tracks files in ${directory}, where Rehearsal keeps local data copies.`,
  remediation: `Run git rm -r --cached ${shellArgument(directory)} to stop tracking them (your local files stay), then commit.`,
});

const notIgnoredWarning = (
  directory: string,
): ArtifactSourceControlWarning => ({
  id: "artifact-directory-not-ignored",
  directory,
  detail: `Git does not ignore ${directory}, where Rehearsal keeps local data copies.`,
  remediation:
    "Add .rehearsal/ to your .gitignore so these files are never committed.",
});

export const inspectArtifactSourceControl = async ({
  projectRoot,
  artifactDirectories,
  environment = createCleanProcessEnvironment({
    passthroughKeys: ["XDG_CONFIG_HOME"],
  }),
  timeoutMilliseconds = ARTIFACT_SOURCE_CONTROL_TIMEOUT_MILLISECONDS,
  signal = getOperationCancellationSignal(),
  runProcess = runOwnedProcess,
}: {
  projectRoot: string;
  artifactDirectories: readonly string[];
  environment?: NodeJS.ProcessEnv;
  timeoutMilliseconds?: number;
  signal?: AbortSignal;
  runProcess?: typeof runOwnedProcess;
}): Promise<ArtifactSourceControlInspection> => {
  const root = resolve(projectRoot);
  try {
    return await withOwnedProcessDeadline(
      { timeoutMilliseconds, ...(signal ? { signal } : {}) },
      async (activeSignal): Promise<ArtifactSourceControlInspection> => {
        const git = (args: readonly string[]) =>
          runProcess({
            command: "git",
            args,
            cwd: root,
            env: environment,
            signal: activeSignal,
            stdin: "ignore",
            maxOutputBytes: MAXIMUM_GIT_OUTPUT_BYTES,
            cancellationGraceMs: 1_000,
            closeTimeoutMilliseconds: 1_000,
          });
        const workTree = await git(["rev-parse", "--is-inside-work-tree"]);
        if (workTree.error?.code === "ENOENT")
          return { state: "git-unavailable" };
        if (workTree.error || workTree.signal) return { state: "inconclusive" };
        if (workTree.status !== 0 || workTree.stdout.trim() !== "true")
          return { state: "outside-work-tree" };
        const warnings: ArtifactSourceControlWarning[] = [];
        for (const absolute of new Set(
          artifactDirectories.map((path) => resolve(path)),
        )) {
          const local = relative(root, absolute);
          if (!local || local.startsWith("..") || isAbsolute(local)) continue;
          const directory = local.split(sep).join("/");
          const tracked = await git([
            "--literal-pathspecs",
            "ls-files",
            "-z",
            "--cached",
            "--",
            directory,
          ]);
          // An output flood is stopped early, but already proves tracked files.
          const flooded = tracked.stdoutByteCount > MAXIMUM_GIT_OUTPUT_BYTES;
          if (
            flooded ||
            (tracked.status === 0 &&
              tracked.stdout
                .split("\0")
                .some(
                  (path) =>
                    path !== "" &&
                    path !== `${directory}/${ARTIFACT_IGNORE_FILENAME}`,
                ))
          )
            warnings.push(trackedWarning(directory));
          if (!existsSync(absolute)) continue;
          const ignored = await git([
            "check-ignore",
            "-q",
            "--no-index",
            "--",
            `${directory}/${IGNORE_PROBE}`,
          ]);
          if (!ignored.error && !ignored.signal && ignored.status === 1)
            warnings.push(notIgnoredWarning(directory));
        }
        return { state: "checked", warnings };
      },
    );
  } catch (error) {
    if (signal?.aborted) throw signal.reason ?? error;
    return { state: "inconclusive" };
  }
};
