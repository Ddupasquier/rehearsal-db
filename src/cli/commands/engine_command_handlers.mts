/** Configuration-independent engine review and explicit, bounded VM shutdown. */
import {
  inspectEngineLifecycle,
  planEngineShutdown,
  shutdownEngine,
  ENGINE_LIFECYCLE_REASON_LABELS,
  type EngineLifecycleReason,
} from "../../runtime/engines/engine_lifecycle.mjs";
import { DOCKER_UNAVAILABLE_GUIDANCE } from "../../runtime/engines/docker_availability.mjs";
import { resolveProbeExecutable } from "../../runtime/lifecycle/command_probe.mjs";
import { RehearsalError } from "../../shared/diagnostics.mjs";
import { fileURLToPath } from "node:url";
import {
  createInstalledPackageFingerprint,
  assertInstalledPackageFingerprint,
} from "../../shared/operation_guard.mjs";
import { OPERATION_CANCELLATION_SIGNALS } from "../../shared/cancellation.mjs";
import {
  exactCommands,
  renderedCommand,
  type CommandDefinition,
} from "../command_contract.mjs";

interface SignalTarget {
  on(event: string, handler: () => void): unknown;
  removeListener(event: string, handler: () => void): unknown;
}

/** Unlike project cancellation, preserve the engine's typed post-dispatch uncertainty. */
export const withEngineCommandCancellation = async <Value,>(
  task: (signal: AbortSignal) => Promise<Value>,
  target: SignalTarget = process,
): Promise<Value> => {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  for (const event of OPERATION_CANCELLATION_SIGNALS) target.on(event, cancel);
  try {
    return await task(controller.signal);
  } finally {
    for (const event of OPERATION_CANCELLATION_SIGNALS)
      target.removeListener(event, cancel);
  }
};

const COLIMA_MISSING =
  "The colima command was not found on PATH. engine stop shuts down only the default Colima VM; other engines keep their own controls.";

/** Looks the command up on PATH without running it. */
const commandOnPath = (command: string): boolean =>
  resolveProbeExecutable(command, process.env) !== null;

/**
 * Status and preview JSON keep their fixed reasons. Readable output also names a
 * docker or colima command missing from PATH.
 */
const readableReason = (
  reason: EngineLifecycleReason,
  onPath: (command: string) => boolean,
): string =>
  reason === "selection-unverified" && !onPath("docker")
    ? `${DOCKER_UNAVAILABLE_GUIDANCE.cli_missing.detail} No local Docker engine was selected.`
    : reason === "profile-unavailable" && !onPath("colima")
      ? COLIMA_MISSING
      : ENGINE_LIFECYCLE_REASON_LABELS[reason];

export const createEngineCommandHandlers = (
  services: {
    inspect?: typeof inspectEngineLifecycle;
    plan?: typeof planEngineShutdown;
    stop?: typeof shutdownEngine;
    onPath?: (command: string) => boolean;
  } = {},
): readonly CommandDefinition[] => [
  exactCommands("engine-status", ["engine status"], async ({ planOptions }) => {
    const data = await (services.inspect ?? inspectEngineLifecycle)({
      cwd: planOptions.projectRoot ?? process.cwd(),
    });
    return renderedCommand({
      data,
      render: (value) => {
        const onPath = services.onPath ?? commandOnPath,
          dockerMissing =
            value.selected?.state === "unknown" && !onPath("docker");
        return [
          "ENGINE STATUS",
          `Selected engine: ${value.selected?.state ?? "unknown"}.${dockerMissing ? ` ${DOCKER_UNAVAILABLE_GUIDANCE.cli_missing.detail}` : ""}`,
          `Colima default VM: ${value.colimaDefault.state}.`,
          readableReason(value.colimaDefault.reason, onPath),
          ...(dockerMissing
            ? [`Try: ${DOCKER_UNAVAILABLE_GUIDANCE.cli_missing.remediation}`]
            : []),
        ].join("\n");
      },
    });
  }),
  exactCommands(
    "engine-stop",
    ["engine stop"],
    async ({ flags, planOptions }) => {
      const cwd = planOptions.projectRoot ?? process.cwd();
      if (flags.target !== undefined)
        throw new RehearsalError({
          category: "configuration_invalid",
          code: "CONFIGURATION_INVALID",
          message:
            "VM shutdown affects the whole reviewed engine; --target cannot limit it to one project target.",
          refused: "No engine shutdown was requested.",
        });
      if (flags.engineStopConfirmation === undefined || flags.dryRun) {
        const data = await (services.plan ?? planEngineShutdown)({ cwd });
        return renderedCommand({
          data,
          render: (value) => {
            const impact = value.impact
              ? `${value.impact.runningCount} running container(s) are affected by whole-VM shutdown.\n${value.impact.containers.map((container) => `  ${container.name}: ${container.state}`).join("\n")}\n`
              : "Affected workload inspection is unavailable.\n";
            return `VM SHUTDOWN — REVIEW\n${readableReason(value.reason, services.onPath ?? commandOnPath)}\n${impact}Databases, volumes and images are not deleted.\n${value.state === "review-required" && value.consentDigest ? `After reviewing all shared workloads, rerun engine stop --confirm-engine-stop=${value.consentDigest}.` : "No VM shutdown was requested."}`;
          },
        });
      }
      if (!/^[a-f0-9]{64}$/u.test(flags.engineStopConfirmation))
        throw new RehearsalError({
          category: "configuration_invalid",
          code: "CONFIGURATION_INVALID",
          message:
            "VM shutdown requires the exact 64-character digest from engine stop preview.",
          refused: "No engine shutdown was requested.",
        });
      const packageRoot = fileURLToPath(
        new URL("../../../..", import.meta.url),
      );
      const expected = await createInstalledPackageFingerprint({ packageRoot });
      const observed = await withEngineCommandCancellation(async (signal) => {
        await assertInstalledPackageFingerprint({ packageRoot, expected });
        try {
          return await (services.stop ?? shutdownEngine)({
            cwd,
            confirmDigest: flags.engineStopConfirmation!,
            signal,
          });
        } finally {
          await assertInstalledPackageFingerprint({ packageRoot, expected });
        }
      });
      const confirmed =
        (observed.status === "stopped" ||
          observed.status === "already-stopped") &&
        observed.engine !== null &&
        observed.confirmed.profileStopped &&
        observed.confirmed.vmProcessAbsent;
      const data =
        observed.status === "stopped" && !confirmed
          ? {
              ...observed,
              status: "unknown" as const,
              reason: "shutdown-unconfirmed" as const,
              confirmed: { profileStopped: false, vmProcessAbsent: false },
            }
          : observed;
      return renderedCommand({
        data,
        status: confirmed
          ? "success"
          : data.status === "already-stopped"
            ? "not_ready"
            : "error",
        exitCode: confirmed ? 0 : data.status === "cancelled" ? 130 : 1,
        render: (value) =>
          `VM shutdown: ${value.status}.\n${ENGINE_LIFECYCLE_REASON_LABELS[value.reason]}\n${confirmed ? "The reviewed Colima profile is stopped and its captured VM process has exited." : "A confirmed VM process exit was not established by this request."}\nNo database, volume or image deletion was requested.`,
      });
    },
  ),
];
