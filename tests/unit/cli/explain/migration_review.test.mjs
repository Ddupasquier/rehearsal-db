import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExplanationRequestError } from "../../../../dist/src/cli/explain/anthropic_messages.mjs";
import { DEFAULT_EXPLANATION_MODEL } from "../../../../dist/src/cli/explain/failure_explanation.mjs";
import { jsonEnvelope } from "../../../helpers/json_envelope.mjs";
import {
  MAXIMUM_REVIEWED_FILES,
  MAXIMUM_REVIEWED_SQL_BYTES,
  buildMigrationReviewRequest,
} from "../../../../dist/src/cli/explain/migration_review.mjs";
import {
  renderMigrationReview,
  reviewCandidateMigrations,
} from "../../../../dist/src/cli/explain/migration_review_workflow.mjs";

const sha = (value) => createHash("sha256").update(value).digest("hex");
const FILES = {
  "20261201120000_add_orders.sql":
    "create table orders (id bigint primary key);\n",
  "20261202120000_index_orders.sql":
    "create index orders_id_idx on orders (id);\n",
};
const candidateSha256 = "c".repeat(64);

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
const project = async (files = FILES) => {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-review-"));
  roots.push(root);
  for (const [filename, sql] of Object.entries(files))
    await writeFile(join(root, filename), sql);
  return root;
};
const candidatesOf = (files = FILES) =>
  Object.entries(files).map(([filename, sql]) => ({
    target: "primary",
    filename,
    sha256: sha(sql),
  }));
const neverSend = async () => {
  throw new Error("The request must not be sent.");
};
const review = async (overrides = {}) => {
  const directory = overrides.directory ?? (await project());
  return reviewCandidateMigrations({
    candidateSha256,
    candidates: candidatesOf(),
    migrationDirectoryFor: (target) =>
      target === "primary" ? directory : null,
    confirmation: undefined,
    environment: {},
    send: neverSend,
    ...overrides,
  });
};

describe("migration review request", () => {
  const migrations = Object.entries(FILES).map(([filename, sql]) => ({
    target: "primary",
    filename,
    sql,
  }));
  const build = (list = migrations, model = DEFAULT_EXPLANATION_MODEL) =>
    buildMigrationReviewRequest({ migrations: list, model });

  it("lists every file in order with its SQL", () => {
    const request = build();
    expect(request.fileCount).toBe(2);
    expect(request.text).toContain("2 pending migrations");
    expect(
      request.text.indexOf("Migration 1 of 2: 20261201120000"),
    ).toBeLessThan(request.text.indexOf("Migration 2 of 2: 20261202120000"));
    expect(request.text).toContain(
      "<migration_sql>\ncreate index orders_id_idx on orders (id);\n</migration_sql>",
    );
    expect(request.text).not.toContain("(target primary)");
    expect(request.digest).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("names targets only when there is more than one", () => {
    const request = build([
      migrations[0],
      { ...migrations[1], target: "reporting" },
    ]);
    expect(request.text).toContain("(target primary)");
    expect(request.text).toContain("(target reporting)");
  });

  it("changes its digest with the files, their order or the model", () => {
    const base = build().digest;
    expect(build([...migrations].reverse()).digest).not.toBe(base);
    expect(build(migrations.slice(0, 1)).digest).not.toBe(base);
    expect(build(migrations, "claude-sonnet-5-5").digest).not.toBe(base);
    expect(build().digest).toBe(base);
  });

  it("masks secrets in the SQL", () => {
    const request = build([
      {
        ...migrations[0],
        sql: "select dblink_connect('postgresql://admin:hunter2@db.example.com:5432/app');\n",
      },
    ]);
    expect(request.text).not.toContain("hunter2");
  });

  it("refuses an empty, oversized or too numerous set", () => {
    expect(build([])).toEqual({ refusal: "no-candidates" });
    expect(
      build([
        { ...migrations[0], sql: "x".repeat(MAXIMUM_REVIEWED_SQL_BYTES + 1) },
      ]),
    ).toEqual({ refusal: "files-too-large" });
    expect(
      build(
        Array.from({ length: MAXIMUM_REVIEWED_FILES + 1 }, () => migrations[0]),
      ),
    ).toEqual({ refusal: "too-many-files" });
  });
});

describe("migration review workflow", () => {
  it("previews the exact text without sending", async () => {
    const outcome = await review();
    expect(outcome).toMatchObject({
      state: "preview",
      candidateSha256,
      fileCount: 2,
      apiKeyPresent: false,
    });
    expect(outcome.confirm).toBe(
      `rehearsal candidates review --confirm-review=${outcome.digest}`,
    );
    const rendered = renderMigrationReview(outcome);
    expect(rendered).toContain("Nothing has been sent.");
    expect(rendered).toContain(outcome.text);
  });

  it("is unavailable without sending when files cannot be reviewed", async () => {
    const cases = [
      [{ candidates: [] }, "no-candidates"],
      [{ migrationDirectoryFor: () => null }, "file-unreadable"],
      [
        {
          candidates: candidatesOf().map((entry) => ({
            ...entry,
            sha256: sha("changed"),
          })),
        },
        "file-unreadable",
      ],
      [
        {
          candidates: [
            { target: "primary", filename: "../escape.sql", sha256: sha("") },
          ],
        },
        "file-unreadable",
      ],
      [
        {
          candidates: Array.from(
            { length: MAXIMUM_REVIEWED_FILES + 1 },
            () => candidatesOf()[0],
          ),
        },
        "too-many-files",
      ],
    ];
    for (const [overrides, reason] of cases) {
      const outcome = await review({
        confirmation: "a".repeat(64),
        ...overrides,
      });
      expect(outcome).toMatchObject({ state: "unavailable", reason });
      expect(renderMigrationReview(outcome)).toBe(outcome.message);
    }
  });

  it("refuses a set that is too large together", async () => {
    const half = "x".repeat(MAXIMUM_REVIEWED_SQL_BYTES / 2 + 1);
    const files = {
      "20261201120000_a.sql": half,
      "20261202120000_b.sql": half,
    };
    const outcome = await review({
      directory: await project(files),
      candidates: candidatesOf(files),
    });
    expect(outcome).toMatchObject({
      state: "unavailable",
      reason: "files-too-large",
    });
  });

  it("sends nothing for a wrong digest or a missing key", async () => {
    const directory = await project();
    const { digest } = await review({ directory });
    await expect(
      review({
        directory,
        confirmation: "b".repeat(64),
        environment: { ANTHROPIC_API_KEY: "test-key" },
      }),
    ).rejects.toMatchObject({ code: "REVIEW_CONFIRMATION_MISMATCH" });
    await expect(
      review({ directory, confirmation: digest }),
    ).rejects.toMatchObject({ code: "REVIEW_API_KEY_MISSING" });
  });

  it("keeps the key's presence and the token counts in --json output, never the key", async () => {
    const directory = await project();
    const key = "sk-ant-json-canary";
    const notSet = jsonEnvelope(
      "candidates review",
      await review({ directory }),
    );
    expect(notSet.data).toMatchObject({
      state: "preview",
      apiKeyPresent: false,
    });
    const preview = await review({
      directory,
      environment: { ANTHROPIC_API_KEY: key },
    });
    const set = jsonEnvelope("candidates review", preview);
    expect(set.data).toMatchObject({ state: "preview", apiKeyPresent: true });
    const reviewed = jsonEnvelope(
      "candidates review",
      await review({
        directory,
        confirmation: preview.digest,
        environment: { ANTHROPIC_API_KEY: key },
        send: async () => ({
          text: "The index build blocks writes.",
          model: "claude-opus-5-5",
          inputTokens: 400,
          outputTokens: 30,
        }),
      }),
    );
    expect(reviewed.data).toMatchObject({
      state: "reviewed",
      inputTokens: 400,
      outputTokens: 30,
    });
    expect(JSON.stringify([notSet, set, reviewed])).not.toContain(key);
  });

  it("sends the previewed text once confirmed", async () => {
    const directory = await project();
    const preview = await review({ directory });
    const sent = [];
    const outcome = await review({
      directory,
      confirmation: preview.digest,
      environment: { ANTHROPIC_API_KEY: "test-key" },
      send: async (request) => {
        sent.push(request);
        return {
          text: "The index build blocks writes.",
          model: "claude-opus-5-5",
          inputTokens: 400,
          outputTokens: 30,
        };
      },
    });
    expect(sent).toEqual([
      {
        apiKey: "test-key",
        model: DEFAULT_EXPLANATION_MODEL,
        system: preview.instructions,
        text: preview.text,
      },
    ]);
    expect(outcome).toMatchObject({
      state: "reviewed",
      candidateSha256,
      review: "The index build blocks writes.",
    });
    expect(renderMigrationReview(outcome)).toContain(
      "Rehearsal changed and blocked nothing.",
    );
  });

  it("reports API failures under review codes", async () => {
    const directory = await project();
    const { digest } = await review({ directory });
    await expect(
      review({
        directory,
        confirmation: digest,
        environment: { ANTHROPIC_API_KEY: "test-key" },
        send: async () => {
          throw new ExplanationRequestError("rate-limited", "Slow down.", 429);
        },
      }),
    ).rejects.toMatchObject({
      code: "REVIEW_RATE_LIMITED",
      category: "runtime_dependency_failure",
    });
  });
});
