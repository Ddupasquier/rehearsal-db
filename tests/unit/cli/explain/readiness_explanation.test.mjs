import { describe, expect, it } from "vitest";
import { DEFAULT_EXPLANATION_MODEL } from "../../../../dist/src/cli/explain/failure_explanation.mjs";
import { maskPaths } from "../../../../dist/src/cli/explain/path_masking.mjs";
import { buildReadinessExplanationRequest } from "../../../../dist/src/cli/explain/readiness_explanation.mjs";
import {
  explainReadiness,
  renameEnvironments,
  renderReadinessExplanation,
} from "../../../../dist/src/cli/explain/readiness_explanation_workflow.mjs";
import { jsonEnvelope } from "../../../helpers/json_envelope.mjs";

const neverSend = async () => {
  throw new Error("The request must not be sent.");
};
const facts = (overrides = {}) => ({
  rehearsalVersion: "2.14.0",
  system: { platform: "darwin", architecture: "arm64", node: "24.21.0" },
  tools: {
    npm: { status: "available", version: "12.2.3" },
    supabase: { status: "not_installed" },
    dockerClient: { status: "available", version: "Docker version 29.6.2" },
    dockerServer: { status: "unavailable" },
  },
  packageManager: "pnpm",
  ...renameEnvironments({
    environments: [
      { name: "shop", database: "postgresql", migrationTool: "prisma7" },
      { name: "audit", database: "supabase", migrationTool: "SQL files" },
    ],
    checks: [
      { id: "shop:node", label: "shop: Node.js", status: "pass", detail: "24" },
      {
        id: "shop:migration-toolchain",
        label: "shop: Migration tool install",
        status: "fail",
        detail:
          "prisma is missing from /Users/someone/shop/node_modules; token=postgresql://app:hunter2@db.internal/shop",
        remediation: "Run pnpm add -D prisma@7, then rehearsal doctor again.",
      },
      {
        id: "audit:baseline",
        label: "audit: Baseline integrity",
        status: "fail",
        detail:
          "No baseline has been created yet (.rehearsal/current does not exist).",
        remediation: "Run rehearsal baseline draft --through=<migration>.",
      },
    ],
  }),
  state: "NOT READY",
  ...overrides,
});

describe("path masking", () => {
  it.each([
    ["see /Users/someone/app/file.sql.", "see [path]."],
    ["in ~/projects/app and ./local/x", "in [path] and [path]"],
    [".rehearsal/current does not exist", "[path] does not exist"],
    ["supabase/config.toml is unreadable", "[path] is unreadable"],
    ["a/b/c, then", "[path], then"],
    ["C:\\Users\\someone\\app failed", "[path] failed"],
  ])("masks %s", (input, expected) => {
    expect(maskPaths(input)).toBe(expected);
  });

  it.each([
    "npx @rehearsal-db/core run",
    "open https://ddupasquier.github.io/rehearsal-db/commands/ first",
    "serves http://localhost:5175/auth",
    "use run/verify or Prisma 7/8",
    "pass --through=20261201120000_add_orders.sql",
  ])("leaves %s", (input) => {
    expect(maskPaths(input)).toBe(input);
  });
});

describe("readiness explanation request", () => {
  it("sends renamed findings and detected tools without paths or secrets", () => {
    const request = buildReadinessExplanationRequest({
      facts: facts(),
      model: DEFAULT_EXPLANATION_MODEL,
    });
    expect(request.failedCount).toBe(2);
    expect(request.system).toContain("npx @rehearsal-db/core <command>");
    expect(request.system).toContain(
      "always keep the `@rehearsal-db/core` package name",
    );
    expect(request.text).toContain("reported NOT READY");
    expect(request.text).toContain("- Package manager: pnpm");
    expect(request.text).toContain(
      "- runtime-1: postgresql, migrations with prisma7",
    );
    expect(request.text).toContain(
      "- runtime-2: supabase, migrations with SQL files",
    );
    expect(request.text).toContain("- Supabase CLI: not installed");
    expect(request.text).toContain("1. runtime-1: Migration tool install");
    expect(request.text).toContain(
      "Rehearsal's fix: Run pnpm add -D prisma@7, then rehearsal doctor again.",
    );
    expect(request.text).toContain(
      "Finding: No baseline has been created yet ([path] does not exist).",
    );
    expect(request.text).toContain("Passed checks (1): runtime-1: Node.js");
    for (const leaked of ["shop", "audit", "someone", "hunter2", "db.internal"])
      expect(request.text).not.toContain(leaked);
  });

  it("has nothing to explain when every check passed", () => {
    expect(
      buildReadinessExplanationRequest({
        facts: facts({
          checks: [{ label: "Node.js", status: "pass" }],
          state: "READY",
        }),
        model: DEFAULT_EXPLANATION_MODEL,
      }),
    ).toEqual({ refusal: "ready" });
  });

  it("changes the digest with the findings or the model", () => {
    const digest = (overrides, model = DEFAULT_EXPLANATION_MODEL) =>
      buildReadinessExplanationRequest({ facts: facts(overrides), model })
        .digest;
    expect(digest({})).toBe(digest({}));
    expect(digest({ packageManager: "yarn" })).not.toBe(digest({}));
    expect(digest({}, "claude-sonnet-5-5")).not.toBe(digest({}));
  });
});

describe("doctor explain", () => {
  it("previews without sending and names the confirm command", async () => {
    const outcome = await explainReadiness({
      facts: facts(),
      confirmation: undefined,
      environment: {},
      send: neverSend,
    });
    expect(outcome.state).toBe("preview");
    expect(outcome.apiKeyPresent).toBe(false);
    expect(outcome.confirm).toBe(
      `rehearsal doctor explain --confirm-explain=${outcome.digest}`,
    );
    const rendered = renderReadinessExplanation(outcome);
    expect(rendered).toContain("Nothing has been sent.");
    expect(rendered).toContain(outcome.text);
    expect(rendered).toContain("ANTHROPIC_API_KEY is not set");
  });

  it("is unavailable when doctor reports ready", async () => {
    const outcome = await explainReadiness({
      facts: facts({ checks: [{ label: "Node.js", status: "pass" }] }),
      confirmation: "a".repeat(64),
      environment: { ANTHROPIC_API_KEY: "sk-ant-test" },
      send: neverSend,
    });
    expect(outcome).toMatchObject({ state: "unavailable", reason: "ready" });
  });

  it("refuses a stale digest or a missing key without sending", async () => {
    const preview = await explainReadiness({
      facts: facts(),
      confirmation: undefined,
      environment: {},
      send: neverSend,
    });
    await expect(
      explainReadiness({
        facts: facts({ packageManager: "yarn" }),
        confirmation: preview.digest,
        environment: { ANTHROPIC_API_KEY: "sk-ant-test" },
        send: neverSend,
      }),
    ).rejects.toMatchObject({
      code: "DOCTOR_EXPLANATION_CONFIRMATION_MISMATCH",
    });
    await expect(
      explainReadiness({
        facts: facts(),
        confirmation: preview.digest,
        environment: {},
        send: neverSend,
      }),
    ).rejects.toMatchObject({ code: "DOCTOR_EXPLANATION_API_KEY_MISSING" });
  });

  it("keeps the key's presence and the token counts in --json output, never the key", async () => {
    const key = "sk-ant-json-canary";
    const notSet = jsonEnvelope(
      "doctor explain",
      await explainReadiness({
        facts: facts(),
        confirmation: undefined,
        environment: {},
        send: neverSend,
      }),
    );
    expect(notSet.data).toMatchObject({
      state: "preview",
      apiKeyPresent: false,
    });
    const preview = await explainReadiness({
      facts: facts(),
      confirmation: undefined,
      environment: { ANTHROPIC_API_KEY: key },
      send: neverSend,
    });
    const set = jsonEnvelope("doctor explain", preview);
    expect(set.data).toMatchObject({ state: "preview", apiKeyPresent: true });
    const explained = jsonEnvelope(
      "doctor explain",
      await explainReadiness({
        facts: facts(),
        confirmation: preview.digest,
        environment: { ANTHROPIC_API_KEY: key },
        send: async () => ({
          text: "Install prisma first.",
          model: DEFAULT_EXPLANATION_MODEL,
          inputTokens: 300,
          outputTokens: 40,
        }),
      }),
    );
    expect(explained.data).toMatchObject({
      state: "explained",
      inputTokens: 300,
      outputTokens: 40,
    });
    expect(JSON.stringify([notSet, set, explained])).not.toContain(key);
  });

  it("sends the previewed text once when the digest matches", async () => {
    const preview = await explainReadiness({
      facts: facts(),
      confirmation: undefined,
      environment: {},
      send: neverSend,
    });
    const sent = [];
    const outcome = await explainReadiness({
      facts: facts(),
      confirmation: preview.digest,
      environment: { ANTHROPIC_API_KEY: "sk-ant-test" },
      send: async (request) => {
        sent.push(request);
        return {
          text: "Install prisma first.",
          model: DEFAULT_EXPLANATION_MODEL,
          inputTokens: 300,
          outputTokens: 40,
        };
      },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toBe(preview.text);
    expect(sent[0].system).toBe(preview.instructions);
    expect(outcome.state).toBe("explained");
    expect(renderReadinessExplanation(outcome)).toContain(
      "Rehearsal ran and changed nothing.",
    );
  });
});
