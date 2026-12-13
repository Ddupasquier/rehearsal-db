import { describe, expect, it } from "vitest";
import { candidateConfirmationCopy } from "../../../../dist/src/cli/presentation/candidate_confirmation_copy.mjs";

const digest = "0123456789abcdef".repeat(4);
const file = (filename, status, target = "primary") => ({
  target,
  filename,
  status,
});

describe("candidate confirmation copy", () => {
  it("counts and lists files already applied to the sandbox when a run applies them again", () => {
    // A SQLite sandbox records each applied file; two were applied before a third was added.
    const copy = candidateConfirmationCopy({
      command: "run",
      migrations: [
        file("20261201000000_accounts.sql", "applied_to_current_runtime"),
        file("20261202000000_orders.sql", "applied_to_current_runtime"),
        file("20261203000000_invoices.sql", "candidate"),
      ],
      targetCount: 1,
      candidateSha256: digest,
    });
    expect(copy.heading).toBe("3 candidate migrations");
    expect(copy.lines).toEqual([
      "  → 20261201000000_accounts.sql",
      "  → 20261202000000_orders.sql",
      "  → 20261203000000_invoices.sql",
      "",
      "2 of them are already applied to the current sandbox; run restores the baseline and applies them again.",
      "",
      "Candidate set: 0123456789ab",
      "",
      "Rehearsal will apply only this exact set to the disposable local runtime.",
    ]);
    expect(copy.question).toBe("Apply exactly these migrations?");
  });

  it("names each target when one target's files were already applied in a stack", () => {
    const copy = candidateConfirmationCopy({
      command: "run",
      migrations: [
        file("001_accounts.sql", "applied_to_current_runtime", "app"),
        file("002_events.sql", "candidate", "api"),
      ],
      targetCount: 2,
      candidateSha256: digest,
    });
    expect(copy.heading).toBe("2 candidate migrations");
    expect(copy.lines.slice(0, 4)).toEqual([
      "  → app: 001_accounts.sql",
      "  → api: 002_events.sql",
      "",
      "1 of them is already applied to the current sandbox; run restores the baseline and applies it again.",
    ]);
    expect(copy.lines.at(-1)).toBe(
      "Rehearsal will apply only this exact set to the isolated local runtime stack.",
    );
  });

  it("lists only candidates for commands that apply without restoring the baseline", () => {
    const copy = candidateConfirmationCopy({
      command: "migrate",
      migrations: [
        file("001_accounts.sql", "applied_to_current_runtime"),
        file("002_orders.sql", "candidate"),
      ],
      targetCount: 1,
      candidateSha256: digest,
    });
    expect(copy.heading).toBe("1 candidate migration");
    expect(copy.lines[0]).toBe("  → 002_orders.sql");
    expect(copy.lines.join("\n")).not.toContain("001_accounts.sql");
    expect(copy.lines.join("\n")).not.toContain("already applied");
    expect(copy.question).toBe("Apply exactly this migration?");
  });

  it("says when every listed file is already applied", () => {
    for (const [migrations, note] of [
      [
        [file("001_accounts.sql", "applied_to_current_runtime")],
        "It is already applied to the current sandbox; run restores the baseline and applies it again.",
      ],
      [
        [
          file("001_accounts.sql", "applied_to_current_runtime"),
          file("002_orders.sql", "applied_to_current_runtime"),
        ],
        "They are already applied to the current sandbox; run restores the baseline and applies them again.",
      ],
    ]) {
      const copy = candidateConfirmationCopy({
        command: "run",
        migrations,
        targetCount: 1,
        candidateSha256: digest,
      });
      expect(copy.heading).toBe(
        `${migrations.length} candidate migration${migrations.length === 1 ? "" : "s"}`,
      );
      expect(copy.lines).toContain(note);
    }
  });

  it("keeps the previous confirmation when nothing is applied again", () => {
    for (const command of ["run", "migrate"]) {
      const copy = candidateConfirmationCopy({
        command,
        migrations: [
          file("001_accounts.sql", "candidate"),
          file("002_orders.sql", "candidate"),
        ],
        targetCount: 1,
        candidateSha256: digest,
      });
      expect(copy).toEqual({
        heading: "2 candidate migrations",
        lines: [
          "  → 001_accounts.sql",
          "  → 002_orders.sql",
          "",
          "Candidate set: 0123456789ab",
          "",
          "Rehearsal will apply only this exact set to the disposable local runtime.",
        ],
        question: "Apply exactly these migrations?",
      });
    }
  });

  it("never lists a file the baseline already represents", () => {
    const copy = candidateConfirmationCopy({
      command: "run",
      migrations: [
        file("000_initial.sql", "represented_by_baseline"),
        file("001_accounts.sql", "candidate"),
      ],
      targetCount: 1,
      candidateSha256: digest,
    });
    expect(copy.heading).toBe("1 candidate migration");
    expect(copy.lines.join("\n")).not.toContain("000_initial.sql");
  });
});
