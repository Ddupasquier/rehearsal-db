import { createHash } from "node:crypto";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRunResult } from "../../../../dist/src/cli/results/run_result.mjs";
import { REHEARSAL_EXIT_CODES } from "../../../../dist/src/shared/diagnostics.mjs";
import {
  DEFAULT_EXPLANATION_MODEL,
  MAXIMUM_EXPLAINED_SQL_BYTES,
  buildFailureExplanationRequest,
  buildStoppedRunExplanationRequest,
  explanationModel,
} from "../../../../dist/src/cli/explain/failure_explanation.mjs";
import {
  explainLatestFailure,
  readFailedMigrationSql,
  renderFailureExplanation,
} from "../../../../dist/src/cli/explain/failure_explanation_workflow.mjs";
import {
  ExplanationRequestError,
  requestExplanation,
} from "../../../../dist/src/cli/explain/anthropic_messages.mjs";
import { jsonEnvelope } from "../../../helpers/json_envelope.mjs";

const FILENAME = "20261201120000_add_orders.sql";
const SQL =
  "create table orders (id bigint primary key);\nalter table orders add column total numeric not null;\n";
const sha = (value) => createHash("sha256").update(value).digest("hex");

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
const migrations = async (sql = SQL) => {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-explain-"));
  roots.push(root);
  await writeFile(join(root, FILENAME), sql);
  return root;
};

const failed = ({ sql = SQL, migration } = {}) =>
  createRunResult(
    {
      resultId: "20261205T120000Z-run-0123abcd",
      command: "run",
      outcome: "failed",
      startedAt: "2026-12-05T11:59:00.000Z",
      finishedAt: "2026-12-05T12:00:00.000Z",
      durationMs: 60_000,
      runtimeDurationMs: null,
      operationId: null,
      targets: ["primary"],
      candidateSha256: null,
      migrations: [{ target: "primary", filename: FILENAME, sha256: sha(sql) }],
      proofs: [],
      failure: {
        category: "migration_candidate_failure",
        code: "RUNTIME_RUN_FAILED",
        exitCode: REHEARSAL_EXIT_CODES.migration_candidate_failure,
        diagnosticId: "0123456789ab",
        message: "The local Rehearsal run operation did not complete.",
        suggestions: ["Rerun rehearsal doctor before retrying."],
        migration:
          migration === undefined
            ? {
                target: "primary",
                filename: FILENAME,
                sha256: sha(sql),
                position: 1,
                statement: 2,
                line: null,
              }
            : migration,
      },
    },
    { saved: "saved" },
  );
const passed = () =>
  createRunResult(
    {
      resultId: "20261205T120000Z-run-0123abcd",
      command: "run",
      outcome: "passed",
      startedAt: "2026-12-05T11:59:00.000Z",
      finishedAt: "2026-12-05T12:00:00.000Z",
      durationMs: 60_000,
      runtimeDurationMs: null,
      operationId: null,
      targets: ["primary"],
      candidateSha256: null,
      migrations: [],
      proofs: [],
      failure: null,
    },
    { saved: "saved" },
  );

const neverSend = async () => {
  throw new Error("The request must not be sent.");
};
const explain = async (overrides = {}) => {
  const directory = overrides.directory ?? (await migrations());
  return explainLatestFailure({
    result: failed(),
    migrationDirectoryFor: (target) =>
      target === "primary" ? directory : null,
    confirmation: undefined,
    environment: {},
    send: neverSend,
    ...overrides,
  });
};

describe("failure explanation request", () => {
  it("contains the saved summary and the failed file, and nothing else", () => {
    const request = buildFailureExplanationRequest({
      result: failed(),
      sql: SQL,
      model: DEFAULT_EXPLANATION_MODEL,
    });
    expect(request.text).toContain("RUNTIME_RUN_FAILED");
    expect(request.text).toContain(
      `${FILENAME} at statement 2 (migration 1 of 1 for primary)`,
    );
    expect(request.text).toContain(
      `<migration_sql>\n${SQL.trimEnd()}\n</migration_sql>`,
    );
    expect(request.text).not.toContain("0123456789ab");
    expect(request.digest).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("changes its digest when the text or the model changes", () => {
    const build = (sql, model) =>
      buildFailureExplanationRequest({ result: failed(), sql, model }).digest;
    const base = build(SQL, DEFAULT_EXPLANATION_MODEL);
    expect(build(`${SQL}select 1;\n`, DEFAULT_EXPLANATION_MODEL)).not.toBe(
      base,
    );
    expect(build(SQL, "claude-sonnet-5-5")).not.toBe(base);
    expect(build(SQL, DEFAULT_EXPLANATION_MODEL)).toBe(base);
  });

  it("redacts connection strings and tokens found in the SQL", () => {
    const secret = "postgresql://admin:hunter2@db.example.com:5432/app";
    const request = buildFailureExplanationRequest({
      result: failed(),
      sql: `select dblink_connect('${secret}');\n`,
      model: DEFAULT_EXPLANATION_MODEL,
    });
    expect(request.text).not.toContain("hunter2");
  });

  it("refuses passed results, unnamed files and oversized files", () => {
    const build = (result, sql = SQL) =>
      buildFailureExplanationRequest({
        result,
        sql,
        model: DEFAULT_EXPLANATION_MODEL,
      });
    expect(build(passed())).toEqual({ refusal: "not-failed" });
    expect(build(failed({ migration: null }))).toEqual({
      refusal: "no-failed-migration",
    });
    expect(
      build(failed({ migration: { filename: FILENAME, sha256: sha(SQL) } })),
    ).toEqual({ refusal: "no-failed-migration" });
    expect(
      build(failed(), "x".repeat(MAXIMUM_EXPLAINED_SQL_BYTES + 1)),
    ).toEqual({ refusal: "file-too-large" });
  });

  it("accepts only a model ID from the environment", () => {
    expect(explanationModel({})).toBe(DEFAULT_EXPLANATION_MODEL);
    expect(
      explanationModel({ REHEARSAL_EXPLAIN_MODEL: "claude-haiku-5-5" }),
    ).toBe("claude-haiku-5-5");
    expect(() =>
      explanationModel({ REHEARSAL_EXPLAIN_MODEL: "https://example.com" }),
    ).toThrow(/REHEARSAL_EXPLAIN_MODEL/u);
  });
});

describe("database error line in the request", () => {
  const build = (databaseError) =>
    buildFailureExplanationRequest({
      result: failed(),
      sql: SQL,
      model: DEFAULT_EXPLANATION_MODEL,
      databaseError,
    });

  it("is included with its token and changes the digest", () => {
    const without = build(null);
    const withLine = build({
      message: 'ERROR: column "total" contains null values (SQLSTATE 23502)',
      token: "total",
    });
    expect(without.includesDatabaseError).toBe(false);
    expect(without.text).toContain(
      "Database's first error line: not saved for this run.",
    );
    expect(withLine.includesDatabaseError).toBe(true);
    expect(withLine.text).toContain(
      'Database\'s first error line: ERROR: column "total" contains null values (SQLSTATE 23502)',
    );
    expect(withLine.text).toContain("Token at the error position: total");
    expect(withLine.digest).not.toBe(without.digest);
  });

  it("is masked like the SQL", () => {
    const request = build({
      message: "ERROR: postgresql://admin:hunter2@db.example.com:5432/app",
      token: null,
    });
    expect(request.text).not.toContain("hunter2");
    expect(request.text).not.toContain("Token at the error position");
  });

  it("reaches the preview through the workflow", async () => {
    const seen = [];
    const outcome = await explain({
      databaseErrorFor: async (resultId) => {
        seen.push(resultId);
        return { message: "ERROR: boom (SQLSTATE 42601)", token: null };
      },
    });
    expect(seen).toEqual(["20261205T120000Z-run-0123abcd"]);
    expect(outcome.includesDatabaseError).toBe(true);
    expect(renderFailureExplanation(outcome)).toContain(
      "Database's first error line: ERROR: boom (SQLSTATE 42601)",
    );
  });
});

describe("failed migration file", () => {
  it("is read only while it still matches the run", async () => {
    const migrationDirectory = await migrations();
    const read = (overrides = {}) =>
      readFailedMigrationSql({
        migrationDirectory,
        filename: FILENAME,
        sha256: sha(SQL),
        ...overrides,
      });
    expect(await read()).toBe(SQL);
    expect(await read({ sha256: sha("other") })).toEqual({
      refusal: "file-changed",
    });
    expect(await read({ filename: "20261201120001_missing.sql" })).toEqual({
      refusal: "file-missing",
    });
    expect(await read({ filename: `../${FILENAME}` })).toEqual({
      refusal: "file-missing",
    });
    await symlink(
      join(migrationDirectory, FILENAME),
      join(migrationDirectory, "link.sql"),
    );
    expect(await read({ filename: "link.sql" })).toEqual({
      refusal: "file-missing",
    });
  });
});

describe("explain workflow", () => {
  it("previews the exact text without sending", async () => {
    const outcome = await explain();
    expect(outcome.state).toBe("preview");
    expect(outcome.apiKeyPresent).toBe(false);
    expect(outcome.confirm).toBe(
      `rehearsal result explain --confirm-explain=${outcome.digest}`,
    );
    const rendered = renderFailureExplanation(outcome);
    expect(rendered).toContain("Nothing has been sent.");
    expect(rendered).toContain(outcome.text);
    expect(rendered).toContain("ANTHROPIC_API_KEY is not set");
  });

  it("explains a stopped command that names no file from its summary alone", async () => {
    const base = failed({ migration: null });
    const result = {
      ...base,
      proofs: [
        {
          kind: "application",
          target: "primary",
          command: "node scripts/prove.mjs --token=hunter2",
          outcome: "failed",
          exitCode: 1,
        },
      ],
      failure: {
        ...base.failure,
        message:
          "The proof did not pass; output saved in .rehearsal/results/proof.log for /Users/someone/app.",
        suggestions: [
          "Read .rehearsal/results/proof.log, then run rehearsal run.",
        ],
      },
    };
    const request = buildStoppedRunExplanationRequest({
      result,
      model: DEFAULT_EXPLANATION_MODEL,
    });
    expect(request.filename).toBeNull();
    expect(request.text).toContain("stopped without naming a failed migration");
    expect(request.text).toContain(
      "Proof 1 (application): failed, exit code 1",
    );
    expect(request.text).toContain("output saved in [path] for [path].");
    expect(request.text).toContain("Read [path], then run rehearsal run.");
    expect(request.text).not.toContain("migration_sql");
    expect(request.text).not.toContain("scripts/prove.mjs");
    expect(request.text).not.toContain("someone");
    expect(
      buildStoppedRunExplanationRequest({
        result: passed(),
        model: DEFAULT_EXPLANATION_MODEL,
      }),
    ).toEqual({ refusal: "not-failed" });

    const preview = await explain({ result, send: neverSend });
    expect(preview.state).toBe("preview");
    expect(preview.text).toBe(request.text);
    expect(preview.digest).toBe(request.digest);
    const sent = [];
    const explained = await explain({
      result,
      confirmation: request.digest,
      environment: { ANTHROPIC_API_KEY: "sk-ant-test" },
      send: async (body) => {
        sent.push(body);
        return {
          text: "The proof failed.",
          model: DEFAULT_EXPLANATION_MODEL,
          inputTokens: 1,
          outputTokens: 2,
        };
      },
    });
    expect(explained.state).toBe("explained");
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toBe(request.text);
  });

  it.each([
    [{ result: null }, "no-result"],
    [{ result: passed() }, "not-failed"],
    [{ migrationDirectoryFor: () => null }, "file-missing"],
    [{ result: failed({ sql: "select 2;\n" }) }, "file-changed"],
  ])("is unavailable without sending: %#", async (overrides, reason) => {
    const outcome = await explain({
      confirmation: "a".repeat(64),
      ...overrides,
    });
    expect(outcome).toMatchObject({ state: "unavailable", reason });
    expect(renderFailureExplanation(outcome)).toBe(outcome.message);
  });

  it("sends nothing for a wrong digest or a missing key", async () => {
    const directory = await migrations();
    const { digest } = await explain({ directory });
    await expect(
      explain({
        directory,
        confirmation: "b".repeat(64),
        environment: { ANTHROPIC_API_KEY: "test-key" },
      }),
    ).rejects.toMatchObject({ code: "EXPLANATION_CONFIRMATION_MISMATCH" });
    await expect(
      explain({ directory, confirmation: digest }),
    ).rejects.toMatchObject({ code: "EXPLANATION_API_KEY_MISSING" });
  });

  it("sends the previewed text once confirmed", async () => {
    const directory = await migrations();
    const preview = await explain({ directory });
    const sent = [];
    const outcome = await explain({
      directory,
      confirmation: preview.digest,
      environment: { ANTHROPIC_API_KEY: " test-key " },
      send: async (request) => {
        sent.push(request);
        return {
          text: "The column needs a default.",
          model: "claude-opus-5-5",
          inputTokens: 300,
          outputTokens: 40,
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
      state: "explained",
      explanation: "The column needs a default.",
    });
    expect(renderFailureExplanation(outcome)).toContain(
      "Rehearsal changed nothing.",
    );
  });

  it("keeps the key's presence and the token counts in --json output, never the key", async () => {
    const directory = await migrations();
    const key = "sk-ant-json-canary";
    const notSet = jsonEnvelope("result explain", await explain({ directory }));
    expect(notSet.data).toMatchObject({
      state: "preview",
      apiKeyPresent: false,
    });
    const preview = await explain({
      directory,
      environment: { ANTHROPIC_API_KEY: key },
    });
    const set = jsonEnvelope("result explain", preview);
    expect(set.data).toMatchObject({ state: "preview", apiKeyPresent: true });
    const explained = jsonEnvelope(
      "result explain",
      await explain({
        directory,
        confirmation: preview.digest,
        environment: { ANTHROPIC_API_KEY: key },
        send: async () => ({
          text: "The column needs a default.",
          model: "claude-opus-5-5",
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

  it("reports API failures without the key", async () => {
    const directory = await migrations();
    const { digest } = await explain({ directory });
    await expect(
      explain({
        directory,
        confirmation: digest,
        environment: { ANTHROPIC_API_KEY: "test-key" },
        send: async () => {
          throw new ExplanationRequestError(
            "authentication",
            "Not accepted.",
            401,
          );
        },
      }),
    ).rejects.toMatchObject({
      code: "EXPLANATION_AUTHENTICATION",
      category: "configuration_invalid",
    });
  });
});

describe("Messages API request", () => {
  const respond = (status, body) => async () =>
    new Response(JSON.stringify(body), { status });
  const ask = (fetchImplementation) =>
    requestExplanation({
      apiKey: "test-key",
      model: DEFAULT_EXPLANATION_MODEL,
      system: "instructions",
      text: "question",
      fetchImplementation,
    });

  it("posts one user message and reads the text blocks", async () => {
    const calls = [];
    const answer = await ask(async (url, init) => {
      calls.push({ url, init });
      return new Response(
        JSON.stringify({
          model: "claude-opus-5-5",
          stop_reason: "end_turn",
          content: [
            { type: "thinking", thinking: "" },
            { type: "text", text: "Because." },
          ],
          usage: { input_tokens: 12, output_tokens: 3 },
        }),
      );
    });
    expect(answer).toEqual({
      text: "Because.",
      model: "claude-opus-5-5",
      inputTokens: 12,
      outputTokens: 3,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.anthropic.com/v1/messages");
    expect(calls[0].init.headers["x-api-key"]).toBe("test-key");
    const body = JSON.parse(calls[0].init.body);
    expect(body).toMatchObject({
      model: DEFAULT_EXPLANATION_MODEL,
      system: "instructions",
      messages: [{ role: "user", content: "question" }],
    });
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("thinking");
  });

  it.each([
    [
      respond(401, { error: { message: "invalid x-api-key" } }),
      "authentication",
    ],
    [respond(429, {}), "rate-limited"],
    [respond(400, { error: { message: "bad request" } }), "rejected"],
    [respond(529, {}), "unreachable"],
    [respond(200, { stop_reason: "refusal", content: [] }), "declined"],
    [
      respond(200, {
        stop_reason: "max_tokens",
        content: [{ type: "text", text: "Partial" }],
      }),
      "truncated",
    ],
    [
      respond(200, { stop_reason: "end_turn", content: [] }),
      "unexpected-response",
    ],
    [respond(200, "not an object"), "unexpected-response"],
    [
      async () => {
        throw new TypeError("fetch failed");
      },
      "unreachable",
    ],
  ])("classifies failures: %#", async (fetchImplementation, failure) => {
    const error = await ask(fetchImplementation).catch((caught) => caught);
    expect(error).toBeInstanceOf(ExplanationRequestError);
    expect(error.failure).toBe(failure);
    expect(error.message).not.toContain("test-key");
  });
});
