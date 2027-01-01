/**
 * Cleanup applies only the exact digest of a fresh, engine-bound preview
 * ("confirmation"), and stops when what that preview selected has changed ("changed").
 * Either way the next step is a new preview.
 */

import {
  refusedRequest,
  type RehearsalError,
} from "../../shared/diagnostics.mjs";

export const refuseCleanup = (
  reason: "confirmation" | "changed",
  message: string,
  suggestion = "Run the same cleanup without --write to preview it again, then confirm with the digest it prints.",
): RehearsalError =>
  refusedRequest({
    code:
      reason === "confirmation"
        ? "CLEANUP_CONFIRMATION_MISMATCH"
        : "CLEANUP_TARGETS_CHANGED",
    message,
    suggestion,
  });
