import { describe, expect, it } from "vitest";
import {
  renderCandidates,
  renderPlan,
  renderDoctor,
} from "../../../../dist/src/cli/presentation/renderers.mjs";

describe("CLI renderers", () => {
  it("shows the detected machine and preserves optional engines as unverified choices", () => {
    const output = renderDoctor(
      {
        state: "NOT READY",
        checks: [],
        containerEngines: {
          schemaVersion: 1,
          host: { kind: "macos", supported: true },
          state: "ready",
          selected: { context: "desktop-linux", provider: "docker-desktop" },
          options: [
            {
              label: "OrbStack",
              selected: false,
              contexts: ["orbstack"],
              installed: "detected",
            },
          ],
        },
      },
      "normal",
    );
    expect(output).toContain("Machine: macos");
    expect(output).toContain("Engine: desktop-linux");
    expect(output).toContain("Option: OrbStack");
    expect(output).toContain("not probed; compatibility requires verification");
    expect(output).toContain("NOT READY");
  });
  it("prints each declarative authentication callback in a multi-target plan", () => {
    const output = renderPlan(
      {
        targets: [
          {
            name: "primary",
            plan: {
              config: { project: "example" },
              environment: {
                kind: "isolated_local_supabase",
                authenticationProviders: ["google"],
                authenticationCallback:
                  "http://127.0.0.1:58321/auth/v1/callback",
                barriers: [],
              },
              baseline: {
                generationId: "20261004T120000Z-example",
                tableCount: 2,
                rowCount: 3,
              },
              migrations: { candidates: [] },
            },
          },
        ],
        migrations: { candidateCount: 0, candidateSha256: "a".repeat(64) },
        execution: ["verify the runtime"],
        guarantee: "No production resources will be contacted.",
      },
      "normal",
    );

    expect(output).toContain("External identity providers google");
    expect(output).toContain(
      "Register callback http://127.0.0.1:58321/auth/v1/callback",
    );
  });
});

describe("candidates rendering", () => {
  const digest = "a".repeat(64);
  const summary = (candidates) => ({
    baselineGenerationId: "20261223T165937Z-a106d5fd987b",
    candidates,
    candidateCount: candidates.length,
    candidateSha256: digest,
  });

  it("lists a migration the current sandbox already holds instead of saying there are none", () => {
    const output = renderCandidates(summary([]), "normal", [
      { target: "primary", filename: "002_require_description.sql" },
    ]).split("\n");
    expect(output).toContain(
      "  ✓ 002_require_description.sql — already applied to the current sandbox",
    );
    expect(output).not.toContain("  ✓ No candidate migrations");
    expect(output).toContain("Pending: 0");
    expect(output).toContain("Already applied to the current sandbox: 1");
    expect(output.at(-1)).toBe(
      "Next: run rehearsal verify to check the current sandbox, or rehearsal run to restore the baseline and rehearse it again.",
    );
  });

  it("keeps waiting candidates first and the plain empty state when nothing is applied", () => {
    const waiting = renderCandidates(
      summary([{ filename: "003_add_notes.sql", sha256: digest }]),
      "normal",
      [{ target: "primary", filename: "002_require_description.sql" }],
    ).split("\n");
    expect(waiting.indexOf("  → 003_add_notes.sql")).toBeLessThan(
      waiting.indexOf(
        "  ✓ 002_require_description.sql — already applied to the current sandbox",
      ),
    );
    expect(waiting.at(-1)).toBe(
      "Next: run rehearsal run for a guided confirmation, or pass the full digest in automation.",
    );
    const empty = renderCandidates(summary([]), "normal").split("\n");
    expect(empty).toContain("  ✓ No candidate migrations");
    expect(empty.join("\n")).not.toContain("Already applied");
  });

  it("shows applied migrations under their own target", () => {
    const output = renderCandidates(
      {
        ...summary([]),
        targets: [
          { name: "primary", baselineGenerationId: "b1", candidates: [] },
          { name: "publication", baselineGenerationId: "b2", candidates: [] },
        ],
      },
      "normal",
      [{ target: "publication", filename: "002_add_feed.sql" }],
    ).split("\n");
    const publication = output.indexOf("publication — baseline b2");
    expect(output[publication - 2]).toBe("  ✓ No candidate migrations");
    expect(output[publication + 1]).toBe(
      "  ✓ 002_add_feed.sql — already applied to the current sandbox",
    );
  });
});
