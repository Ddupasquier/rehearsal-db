import { isolatedWorkerLabel } from "../../../runtime/migrations/native/isolated_worker_label.mjs";
import {
  markKnexFailure,
  markKnexFailureBoundary,
  preserveKnexFailure,
  withKnexFailureBoundary,
  type KnexFailureStage,
} from "../../../runtime/migrations/native/knex/knex_failure_diagnostic.mjs";
import { withOperationCancellationShield } from "../../../shared/cancellation.mjs";
import {
  assertKnexWorkerPrograms,
  KNEX_WORKER_PROGRAMS,
  type IsolatedWorkerPrograms,
} from "./knex_worker_programs.mjs";
import { inspectKnexWorkerEngine } from "./knex_worker_engine.mjs";
import { assertKnexWorkerIsolation } from "./knex_worker_resources.mjs";
import {
  createKnexWorkerFailureObservation,
  knexObservedExitCode,
  projectKnexWorkerContainerObservation,
  projectKnexWorkerReportedHint,
  type KnexWorkerFailureObservation,
} from "./knex_worker_observation.mjs";
/** One strictly inspected disposable worker. No host SDK execution or engine fallback. */
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { KNEX_WORKER_POLICY } from "../../../runtime/migrations/native/knex/knex_isolation_contract.mjs";
import {
  decodeKnexFrames,
  encodeKnexFrame,
  KNEX_WORKER_LIMITS,
  type KnexFrameKind,
} from "../../../runtime/migrations/native/knex/knex_worker_protocol.mjs";
import { createKnexPgBroker } from "../../../runtime/migrations/native/knex/knex_pg_broker.mjs";
import { createKnexMysqlBroker } from "../../../runtime/migrations/native/knex/knex_mysql_broker.mjs";
import { bindOwnedProcessCancellation } from "../../../shared/owned_process.mjs";
const failure = (stage: KnexFailureStage) =>
  markKnexFailure(
    new Error(
      `Isolated ${isolatedWorkerLabel()} worker execution or cleanup could not be verified; private output is withheld and the data volume is retained.`,
    ),
    { phase: "worker", stage, reason: "execution-unconfirmed" },
  );
/** The database protocol the worker's one connection speaks, and so its broker. */
export type IsolatedWorkerWire = "postgresql" | "mysql" | "mariadb";
export const runKnexWorker = async ({
  projectRoot,
  workspace,
  projectId,
  knexDirectory,
  directories: toolDirectories,
  programs = KNEX_WORKER_PROGRAMS,
  applicationName = "rehearsal-knex-worker",
  wire = "postgresql",
  credentials,
  port,
  signal,
  assertOwnedTarget,
  assertBackendGone,
  observeFailure,
  executionDeadlineExceeded,
}: {
  projectRoot: string;
  workspace: string;
  projectId: string;
  /** Knex's package folder under /sdk; other tools name theirs in `directories`. */
  knexDirectory?: string;
  /** The tool's package folders under /sdk, keyed as its initialization frame names them. */
  directories?: Readonly<Record<string, string>>;
  programs?: IsolatedWorkerPrograms;
  applicationName?: string;
  /** The programs must be the ones written for the same protocol. */
  wire?: IsolatedWorkerWire;
  credentials: { user: string; password: string; database: string };
  port: number;
  signal: AbortSignal;
  assertOwnedTarget: () => string;
  /**
   * Proves a session the worker opened is gone: a PostgreSQL backend process, or a
   * MySQL or MariaDB connection, which this also has to end when it is still open.
   */
  assertBackendGone: (pid: number) => Promise<void>;
  observeFailure?: (observation: KnexWorkerFailureObservation) => void;
  executionDeadlineExceeded?: () => boolean;
}) => {
  let failureStage: KnexFailureStage = "admission";
  const observation = createKnexWorkerFailureObservation(),
    inputSignal = signal;
  return withKnexFailureBoundary(
    () => ({ phase: "worker", stage: failureStage, reason: "unclassified" }),
    async () => {
      const parentSignal = signal;
      const interruption = new AbortController();
      const interrupt = () => {
        observation.host.cancellation.interrupted = true;
        interruption.abort();
      };
      signal = AbortSignal.any([signal, interruption.signal]);
      if (signal.aborted) throw failure(failureStage);
      const directories =
        toolDirectories ?? (knexDirectory ? { knexDirectory } : {});
      if (
        !["postgresql", "mysql", "mariadb"].includes(wire) ||
        !workspace.startsWith("/") ||
        /[,:\r\n\0]/u.test(workspace) ||
        (knexDirectory !== undefined) === (toolDirectories !== undefined) ||
        !Object.keys(directories).length ||
        Object.values(directories).some(
          (directory) =>
            typeof directory !== "string" ||
            !directory.startsWith("/sdk/") ||
            /\.\./u.test(directory),
        )
      )
        throw failure(failureStage);
      const { selection, env, daemon, imageId, docker, revalidate } =
        inspectKnexWorkerEngine({ cwd: projectRoot, projectId });
      const token = randomUUID(),
        labels = {
          "com.rehearsal-db.project": projectId,
          "com.rehearsal-db.worker": "knex",
          "com.rehearsal-db.worker-token": token,
        };
      const mounts = [
        { source: join(workspace, "inputs"), destination: "/inputs" },
        { source: join(workspace, "sdk"), destination: "/sdk" },
        { source: join(workspace, "runner"), destination: "/runner" },
      ];
      let id: string | null = null,
        creationDispatched = false,
        cleaned = false,
        original: unknown;
      /**
       * The engine refused the mounts because it cannot see their folder. Once neither
       * the worker's name nor its token label shows a container, nothing was created:
       * forget the intent and name the cause. Anything else keeps the intent.
       */
      const refuseUnsharedFolder = async (error: unknown) => {
        if (
          (error as { code?: unknown })?.code !== "KNEX_WORKER_UNSHARED_SOURCE"
        )
          return;
        for (const filter of [
          `name=^/?rehearsal-knex-${token}$`,
          `label=com.rehearsal-db.worker-token=${token}`,
        ])
          if (
            docker([
              "ps",
              "--all",
              "--no-trunc",
              "--filter",
              filter,
              "--format",
              "{{.ID}}",
            ]) !== ""
          )
            return;
        await rm(join(workspace, "worker-intent.json"));
        creationDispatched = false;
        observation.host.cleanup.worker = "confirmed";
        throw markKnexFailure(
          new Error(
            `The Docker engine cannot see the project folder, so the isolated ${isolatedWorkerLabel()} worker's inputs could not be mounted; no worker was created.`,
          ),
          {
            phase: "worker",
            stage: "worker-create",
            reason: "engine-folder-unshared",
          },
        );
      };
      const assertWorker = (observeBeforeCleanup = false) => {
        if (observeBeforeCleanup) observation.host.container = null;
        revalidate();
        const rows = JSON.parse(docker(["container", "inspect", id!]));
        if (!Array.isArray(rows) || rows.length !== 1)
          throw failure(failureStage);
        const r = rows[0];
        const verified = assertKnexWorkerIsolation(r, {
          fullId: id!,
          imageId,
          labels,
          mounts,
        });
        if (observeBeforeCleanup)
          observation.host.container = projectKnexWorkerContainerObservation(
            r.State,
          );
        return verified;
      };
      try {
        failureStage = "worker-create";
        revalidate();
        await writeFile(
          join(workspace, "worker-intent.json"),
          JSON.stringify({
            schemaVersion: 1,
            kind: "knex-worker-intent",
            name: `rehearsal-knex-${token}`,
            labels,
            context: selection.context,
            endpoint: selection.endpoint,
            daemonId: daemon,
            imageId,
            dataDeletionRequested: false,
          }),
          { flag: "wx", mode: 0o600 },
        );
        creationDispatched = true;
        observation.host.cleanup.worker = "unconfirmed";
        let created: string;
        try {
          created = docker([
            "create",
            "--pull=never",
            "--interactive",
            "--name",
            `rehearsal-knex-${token}`,
            "--network=none",
            "--read-only",
            "--user=65532:65532",
            "--cap-drop=ALL",
            "--security-opt=no-new-privileges",
            "--ipc=private",
            "--cgroupns=private",
            "--pids-limit=32",
            "--memory=268435456",
            "--memory-swap=268435456",
            "--cpus=1",
            "--log-driver=none",
            "--restart=no",
            "--no-healthcheck",
            "--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=67108864,mode=1777",
            ...Object.entries(labels).flatMap(([k, v]) => [
              "--label",
              `${k}=${v}`,
            ]),
            ...mounts.flatMap((m) => [
              "--mount",
              `type=bind,src=${m.source},dst=${m.destination},readonly,bind-propagation=rprivate`,
            ]),
            "--workdir=/inputs",
            "--entrypoint=/usr/local/bin/node",
            KNEX_WORKER_POLICY.image,
            "/runner/bootstrap.mjs",
          ]);
        } catch (error) {
          await refuseUnsharedFolder(error);
          throw error;
        }
        if (!/^[a-f0-9]{64}$/u.test(created))
          throw new AggregateError(
            [],
            `${isolatedWorkerLabel()} worker creation outcome is unconfirmed; private intent was retained.`,
          );
        id = created;
        observation.workerId = id;
        await writeFile(
          join(workspace, "worker-recovery.json"),
          JSON.stringify({
            schemaVersion: 1,
            kind: "knex-worker",
            fullId: id,
            labels,
            context: selection.context,
            endpoint: selection.endpoint,
            daemonId: daemon,
            dataDeletionRequested: false,
          }),
          { flag: "wx", mode: 0o600 },
        );
        assertWorker();
        if (signal.aborted) throw failure(failureStage);
        assertOwnedTarget();
        await assertKnexWorkerPrograms(workspace, programs);
        failureStage = "worker-attach";
        observation.host.cleanup.attachment = "unconfirmed";
        const child = spawn(
          "docker",
          [
            "--host",
            selection.endpoint,
            "start",
            "--attach",
            "--interactive",
            id,
          ],
          {
            cwd: projectRoot,
            env,
            detached: process.platform !== "win32",
            stdio: ["pipe", "pipe", "pipe"],
          },
        );
        let firstConcreteFailure: unknown;
        const remember = (error: unknown) => {
          firstConcreteFailure ??= error;
          return firstConcreteFailure;
        };
        const detach = bindOwnedProcessCancellation({
          child,
          signal,
          cancellationGraceMs: 1000,
          // Unconfirmed signalling keeps the worker evidence and volume.
          onSignalError: () => remember(failure("worker-abort")),
        });
        const write = async (bytes: Buffer) => {
          if (child.stdin.destroyed) throw remember(failure("worker-stdin"));
          if (signal.aborted)
            throw (
              firstConcreteFailure ??
              remember(
                failure(
                  parentSignal.aborted ? "worker-parent-abort" : "worker-abort",
                ),
              )
            );
          await new Promise<void>((resolve, reject) =>
            child.stdin.write(bytes, (error) =>
              error ? reject(remember(failure("worker-stdin"))) : resolve(),
            ),
          );
        };
        const transport = {
          port,
          user: credentials.user,
          database: credentials.database,
          assertOwnedTarget,
          signal,
          applicationName,
          send: (kind: KnexFrameKind, bytes: Buffer) =>
            write(encodeKnexFrame(kind, bytes)),
        };
        const broker =
          wire === "postgresql"
            ? createKnexPgBroker(transport)
            : createKnexMysqlBroker({ ...transport, engine: wire });
        let logBytes = 0,
          result: number | null = null,
          protocolFailure: unknown,
          hintSeen = false;
        failureStage = "worker-protocol";
        const processing = (async () => {
          for await (const { kind, bytes } of decodeKnexFrames(
            child.stdout,
            "ODCLXH",
          )) {
            if (kind === "L") {
              if (
                (logBytes += bytes.length) > KNEX_WORKER_LIMITS.maximumLogBytes
              )
                throw failure("worker-output-limit");
              continue;
            }
            if (kind === "X") {
              if (
                result !== null ||
                bytes.length !== 1 ||
                ![0, 1].includes(bytes[0]!)
              )
                throw failure("worker-result-invalid");
              result = bytes[0]!;
              observation.host.result = result as 0 | 1;
              if (result !== 0) remember(failure("worker-result-nonzero"));
              continue;
            }
            if (kind === "H") {
              observation.workerReported = hintSeen
                ? {
                    trust: "untrusted",
                    state: "invalid",
                    hint: null,
                    category: "unclassified",
                  }
                : projectKnexWorkerReportedHint(bytes);
              hintSeen = true;
              continue;
            }
            try {
              await broker.accept(kind, bytes);
            } catch (error) {
              throw preserveKnexFailure(error, failure("worker-broker-accept"));
            }
          }
          if (result === null) remember(failure("worker-result-missing"));
        })().catch((error) => {
          protocolFailure = preserveKnexFailure(error, failure("worker-frame"));
          remember(protocolFailure);
          interrupt();
        });
        let stderr = 0;
        child.stderr.on("data", (bytes: Buffer) => {
          if ((stderr += bytes.length) > 1024 * 1024) {
            protocolFailure = remember(failure("worker-output-limit"));
            interrupt();
          }
        });
        let spawnFailure = false;
        child.once("error", () => {
          spawnFailure = true;
          remember(failure("worker-spawn"));
          interrupt();
        });
        const exit = new Promise<{
          ok: true;
          value: [number | null, NodeJS.Signals | null];
        }>((resolve) =>
          child.once("close", (code, signal) => {
            observation.host.attachment = {
              closed: true,
              exitCode: knexObservedExitCode(code),
              signal:
                signal === null
                  ? null
                  : ["SIGINT", "SIGTERM", "SIGKILL"].includes(signal)
                    ? (signal as "SIGINT" | "SIGTERM" | "SIGKILL")
                    : "other",
            };
            resolve({ ok: true, value: [code, signal] });
          }),
        );
        let reaped = false;
        let onInterrupted: () => void = () => {};
        const interrupted = new Promise<{ ok: false }>((resolve) => {
          onInterrupted = () => {
            if (parentSignal.aborted) remember(failure("worker-parent-abort"));
            resolve({ ok: false });
          };
          signal.addEventListener("abort", onInterrupted, { once: true });
          if (signal.aborted) onInterrupted();
        });
        void exit.then(() => {
          reaped = true;
        });
        child.stdin.on("error", () => {
          remember(failure("worker-stdin"));
          interrupt();
        });
        let innerFailure: unknown;
        try {
          const init = Buffer.from(
            JSON.stringify({ ...credentials, ...directories }),
          );
          // J is trusted initialization only; it is never accepted from the worker.
          const frame = Buffer.alloc(init.length + 5);
          frame[0] = 74;
          frame.writeUInt32BE(init.length, 1);
          init.copy(frame, 5);
          await write(frame);
          init.fill(0);
          frame.fill(0);
          const ended = await Promise.race([exit, interrupted]);
          if (!ended.ok) throw firstConcreteFailure ?? failure("worker-abort");
          const [code, terminated] = ended.value;
          await processing;
          try {
            broker.assertHealthy();
            observation.host.broker.health = "healthy";
          } catch (error) {
            observation.host.broker.health = "refused";
            throw preserveKnexFailure(
              firstConcreteFailure ?? error,
              failure("worker-broker-health"),
            );
          }
          if (
            spawnFailure ||
            code !== 0 ||
            terminated ||
            result !== 0 ||
            protocolFailure ||
            signal.aborted
          )
            throw (
              firstConcreteFailure ??
              failure(
                spawnFailure
                  ? "worker-spawn"
                  : code !== 0 || terminated
                    ? "worker-exit"
                    : result === null
                      ? "worker-result-missing"
                      : result !== 0
                        ? "worker-result-nonzero"
                        : signal.aborted
                          ? parentSignal.aborted
                            ? "worker-parent-abort"
                            : "worker-abort"
                          : "worker-frame",
              )
            );
        } catch (error) {
          innerFailure = markKnexFailureBoundary(error, {
            phase: "worker",
            stage: failureStage,
            reason: "unclassified",
          });
          throw error;
        } finally {
          signal.removeEventListener("abort", onInterrupted);
          interruption.abort();
          const done = await Promise.race([
            exit.then(() => true),
            new Promise<boolean>((resolve) => {
              const t = setTimeout(() => resolve(false), 2000);
              t.unref();
            }),
          ]);
          detach();
          observation.host.cleanup.attachment = done
            ? "confirmed"
            : "unconfirmed";
          child.stdin.destroy();
          child.stdout.destroy();
          child.stderr.destroy();
          await processing;
          let backendClean = true;
          try {
            await withOperationCancellationShield(() =>
              broker.close(assertBackendGone),
            );
            observation.host.broker.cleanup = "confirmed";
          } catch {
            backendClean = false;
            observation.host.broker.cleanup = "unconfirmed";
          }
          if (!done || !backendClean)
            throw preserveKnexFailure(
              innerFailure,
              markKnexFailure(
                new AggregateError(
                  [],
                  `Owned ${isolatedWorkerLabel()} attachment or backend cleanup is unconfirmed; worker recovery evidence is retained.`,
                ),
                {
                  phase: "worker",
                  stage: "cleanup",
                  reason: "cleanup-unconfirmed",
                },
              ),
            );
        }
      } catch (error) {
        markKnexFailureBoundary(error, {
          phase: "worker",
          stage: failureStage,
          reason: "unclassified",
        });
        original = preserveKnexFailure(error, failure(failureStage));
        if (error instanceof AggregateError || (creationDispatched && !id))
          throw preserveKnexFailure(
            error,
            markKnexFailure(
              new AggregateError(
                [original],
                `Isolated ${isolatedWorkerLabel()} cleanup is unconfirmed; private worker evidence is retained.`,
              ),
              {
                phase: "worker",
                stage: "cleanup",
                reason: "cleanup-unconfirmed",
              },
            ),
          );
        throw original;
      } finally {
        if (id) {
          const fullId = id;
          try {
            await withOperationCancellationShield(async () => {
              const r = assertWorker(true);
              if (r.State?.Running) {
                try {
                  docker(["stop", "--time", "1", fullId]);
                } catch {
                  const retry = assertWorker();
                  if (retry.State?.Running)
                    docker(["kill", "--signal=KILL", fullId]);
                }
              }
              const stopped = assertWorker();
              if (
                stopped.State?.Running ||
                !["created", "exited"].includes(stopped.State?.Status)
              )
                throw failure(failureStage);
              docker(["rm", "--volumes", fullId]);
              const ids = docker([
                "ps",
                "--all",
                "--no-trunc",
                "--format",
                "{{.ID}}",
              ])
                .split(/\s+/u)
                .filter(Boolean);
              if (
                ids.length > 10000 ||
                ids.some((x) => !/^[a-f0-9]{64}$/u.test(x)) ||
                ids.includes(fullId)
              )
                throw failure(failureStage);
              cleaned = true;
              observation.host.cleanup.worker = "confirmed";
            });
          } catch {
            throw markKnexFailure(
              new AggregateError(
                original ? [original] : [],
                `Isolated ${isolatedWorkerLabel()} worker cleanup is unconfirmed; the private worker receipt and owned data are retained.`,
              ),
              {
                phase: "worker",
                stage: "cleanup",
                reason: "cleanup-unconfirmed",
              },
            );
          }
        }
        if (!id && !creationDispatched) cleaned = true;
      }
      return {
        schemaVersion: 1 as const,
        status: "completed" as const,
        fullId: id!,
        imageId,
        workerRemoved: cleaned,
        network: "none" as const,
        dataDeletionRequested: false as const,
      };
    },
  ).catch((error) => {
    observation.host.cancellation.inputAborted = inputSignal.aborted;
    try {
      observation.host.cancellation.executionDeadlineExceeded =
        executionDeadlineExceeded ? executionDeadlineExceeded() : null;
      observeFailure?.(observation);
    } catch {
      /* Observation failure never replaces the original execution/cleanup error. */
    }
    throw error;
  });
};
