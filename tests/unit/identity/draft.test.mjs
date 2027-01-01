import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  discoverIdentityDraft,
  draftIdentityMatcher,
  mergeIdentityDraft,
} from "../../../dist/src/identity/draft.mjs";
import { createIdentityClaimPlan } from "../../../dist/src/identity/claims/claim_plan.mjs";
import { renderIdentityDraft } from "../../../dist/src/cli/presentation/identity_draft_renderer.mjs";
import { normalizeReportedCliFailure } from "../../../dist/src/cli/presentation/failure_output.mjs";
import {
  RehearsalError,
  redactDiagnosticValue,
} from "../../../dist/src/shared/diagnostics.mjs";
import {
  commandMutatesProject,
  parseArguments,
} from "../../../dist/src/cli/arguments.mjs";

const sha = (value) => createHash("sha256").update(value).digest("hex");
const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const email = "Owner@Example.com";
const environment = { OWNER_EMAIL: ` ${email} `, OWNER_SUBJECT: " 12345 " };
const references = [
  { schema: "public", table: "profiles", column: "id", rows: 1 },
  { schema: "public", table: "projects", column: "owner_id", rows: 7 },
];

describe("drafting an identity matcher", () => {
  it("hashes a trimmed, lower-cased email and keeps only the hash", () => {
    const matcher = draftIdentityMatcher(
      {
        type: "verified-email",
        variable: "OWNER_EMAIL",
        providers: ["Google"],
      },
      environment,
    );
    expect(matcher).toEqual({
      type: "verified-email",
      providers: ["google"],
      emailEnvironmentVariable: "OWNER_EMAIL",
      approvedEmailSha256: sha("owner@example.com"),
    });
    expect(JSON.stringify(matcher).toLowerCase()).not.toContain("example.com");
  });

  it("defaults a verified email to the email provider", () => {
    expect(
      draftIdentityMatcher(
        { type: "verified-email", variable: "OWNER_EMAIL", providers: [] },
        environment,
      ).providers,
    ).toEqual(["email"]);
  });

  it("hashes a provider subject for exactly one non-email provider", () => {
    expect(
      draftIdentityMatcher(
        {
          type: "provider-subject",
          variable: "OWNER_SUBJECT",
          providers: ["github"],
        },
        environment,
      ),
    ).toEqual({
      type: "provider-subject",
      provider: "github",
      subjectEnvironmentVariable: "OWNER_SUBJECT",
      approvedSubjectSha256: sha("12345"),
    });
    for (const providers of [[], ["email"], ["github", "google"]])
      expect(() =>
        draftIdentityMatcher(
          { type: "provider-subject", variable: "OWNER_SUBJECT", providers },
          environment,
        ),
      ).toThrow(/exactly one provider/u);
  });

  it("refuses an unset variable, a bad name, a non-email and an unknown provider without echoing values", () => {
    expect(() =>
      draftIdentityMatcher(
        { type: "verified-email", variable: "MISSING", providers: [] },
        environment,
      ),
    ).toThrow(/MISSING is not set/u);
    expect(() =>
      draftIdentityMatcher(
        {
          type: "verified-email",
          variable: "owner@example.com",
          providers: [],
        },
        environment,
      ),
    ).toThrow(/environment variable name/u);
    let message = "";
    try {
      draftIdentityMatcher(
        { type: "verified-email", variable: "OWNER_SUBJECT", providers: [] },
        environment,
      );
    } catch (error) {
      message = error.message;
    }
    expect(message).toMatch(/does not hold an email/u);
    expect(message).not.toContain("12345");
    expect(() =>
      draftIdentityMatcher(
        {
          type: "verified-email",
          variable: "OWNER_EMAIL",
          providers: ["okta"],
        },
        environment,
      ),
    ).toThrow(/not one of them/u);
  });
});

describe("drafting the policy", () => {
  const matcher = draftIdentityMatcher(
    { type: "verified-email", variable: "OWNER_EMAIL", providers: ["google"] },
    environment,
  );

  it("lists every discovered reference and passes a claim plan unchanged", () => {
    const { policy } = mergeIdentityDraft({
      existing: null,
      name: "owner",
      placeholderUserId: userId,
      matcher,
      references,
    });
    expect(policy.identities[0].references).toEqual([
      {
        schema: "public",
        table: "profiles",
        column: "id",
        required: false,
        strategy: "transfer",
      },
      {
        schema: "public",
        table: "projects",
        column: "owner_id",
        required: false,
        strategy: "transfer",
      },
    ]);
    const plan = createIdentityClaimPlan({
      policy,
      name: "owner",
      environment,
    });
    expect(plan.identity.placeholderUserId).toBe(userId);
    expect(plan.identity.references).toHaveLength(2);
  });

  it("adds to an existing policy and refuses a duplicate name", () => {
    const first = mergeIdentityDraft({
      existing: null,
      name: "owner",
      placeholderUserId: userId,
      matcher,
      references,
    }).policy;
    const second = mergeIdentityDraft({
      existing: first,
      name: "member",
      placeholderUserId: userId.replace(/a$/u, "b"),
      matcher,
      references: [],
    }).policy;
    expect(second.identities.map((identity) => identity.name)).toEqual([
      "owner",
      "member",
    ]);
    expect(() =>
      mergeIdentityDraft({
        existing: first,
        name: "owner",
        placeholderUserId: userId,
        matcher,
        references,
      }),
    ).toThrow(/already declares owner/u);
    expect(() =>
      mergeIdentityDraft({
        existing: { identityVersion: 2, identities: [] },
        name: "owner",
        placeholderUserId: userId,
        matcher,
        references,
      }),
    ).toThrow(/identityVersion 1/u);
  });

  it("renders the draft without the raw value and survives JSON redaction", () => {
    const { policy } = mergeIdentityDraft({
      existing: null,
      name: "owner",
      placeholderUserId: userId,
      matcher,
      references,
    });
    const report = {
      mode: "preview",
      identity: "owner",
      placeholderUserId: userId,
      policyFile: "infrastructure/rehearsal/identity-policy.json",
      configured: false,
      references,
      drafted: policy.identities[0],
    };
    const output = renderIdentityDraft(report, policy);
    expect(output).toContain(
      "public.projects.owner_id  (7 rows for this account)",
    );
    expect(output).toContain("public.profiles.id  (1 row for this account)");
    expect(output).toContain("Nothing was written");
    expect(output).toContain("identityPolicy:");
    expect(output.toLowerCase()).not.toContain("example.com");
    expect(redactDiagnosticValue(report)).toEqual(report);
    expect(
      renderIdentityDraft(
        { ...report, mode: "written", configured: true },
        policy,
      ),
    ).toContain("identity plan --identity=owner");
  });
});

describe("identity draft arguments", () => {
  it("parses its flags and changes the project only with --write", () => {
    const preview = parseArguments([
      "identity",
      "draft",
      `--user=${userId}`,
      "--email-variable=OWNER_EMAIL",
      "--providers=google,github",
    ]);
    expect(preview.positionals.join(" ")).toBe("identity draft");
    expect(preview.flags.emailVariable).toBe("OWNER_EMAIL");
    expect(preview.flags.identityProviders).toBe("google,github");
    expect(
      commandMutatesProject({
        command: "identity draft",
        flags: preview.flags,
      }),
    ).toBe(false);
    const written = parseArguments([
      "identity",
      "draft",
      "--subject-variable=OWNER_SUBJECT",
      "--write",
    ]);
    expect(written.flags.subjectVariable).toBe("OWNER_SUBJECT");
    expect(
      commandMutatesProject({
        command: "identity draft",
        flags: written.flags,
      }),
    ).toBe(true);
  });
});

/** An identity refusal is classified, with its own next step, as the CLI reports it too. */
const expectIdentityRefusal = (error, { code, message, suggestion }) => {
  expect(error).toBeInstanceOf(RehearsalError);
  expect(error.message).toMatch(message);
  for (const failure of [error, normalizeReportedCliFailure(error)])
    expect({
      category: failure.category,
      code: failure.code,
      exitCode: failure.exitCode,
      suggestions: failure.suggestions,
    }).toEqual({
      category: "configuration_invalid",
      code,
      exitCode: 2,
      suggestions: [suggestion],
    });
};
const thrown = (attempt) => {
  try {
    attempt();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe("identity refusals", () => {
  const matcher = draftIdentityMatcher(
    { type: "verified-email", variable: "OWNER_EMAIL", providers: ["google"] },
    environment,
  );
  const subject = draftIdentityMatcher(
    {
      type: "provider-subject",
      variable: "OWNER_SUBJECT",
      providers: ["github"],
    },
    environment,
  );
  const policy = mergeIdentityDraft({
    existing: mergeIdentityDraft({
      existing: null,
      name: "owner",
      placeholderUserId: userId,
      matcher,
      references,
    }).policy,
    name: "member",
    placeholderUserId: userId.replace(/a$/u, "b"),
    matcher: subject,
    references,
  }).policy;

  it("refuses an unset variable as a step to take, not a runtime failure", () => {
    // "Export" once matched the runtime pattern for ports, so this exited 9.
    expectIdentityRefusal(
      thrown(() =>
        draftIdentityMatcher(
          { type: "verified-email", variable: "MISSING", providers: [] },
          environment,
        ),
      ),
      {
        code: "IDENTITY_VARIABLE_UNSET",
        message: /^MISSING is not set\. Export it in this shell/u,
        suggestion:
          "Export MISSING in this shell, then run identity draft again.",
      },
    );
  });

  it("refuses a name the policy already declares", () => {
    expectIdentityRefusal(
      thrown(() =>
        mergeIdentityDraft({
          existing: policy,
          name: "owner",
          placeholderUserId: userId,
          matcher,
          references,
        }),
      ),
      {
        code: "IDENTITY_NAME_TAKEN",
        message: /^The identity policy already declares owner\./u,
        suggestion:
          "Choose another name with --identity=<name>, or edit the owner entry in the identity policy.",
      },
    );
  });

  it("refuses a plan for another email or provider account, or with the variable unset", () => {
    for (const value of [{ OWNER_EMAIL: "someone@example.com" }, {}])
      expectIdentityRefusal(
        thrown(() =>
          createIdentityClaimPlan({
            policy,
            name: "owner",
            environment: value,
          }),
        ),
        {
          code: "IDENTITY_MATCH_MISMATCH",
          message:
            /^Local identity email does not match the reviewed receipt\.$/u,
          suggestion:
            "Set OWNER_EMAIL in this shell to the email the owner identity was drafted for, then run the command again.",
        },
      );
    expectIdentityRefusal(
      thrown(() =>
        createIdentityClaimPlan({
          policy,
          name: "member",
          environment: { OWNER_SUBJECT: "999" },
        }),
      ),
      {
        code: "IDENTITY_MATCH_MISMATCH",
        message:
          /^Local identity provider subject does not match the reviewed receipt\.$/u,
        suggestion:
          "Set OWNER_SUBJECT in this shell to the provider account ID the member identity was drafted for, then run the command again.",
      },
    );
  });

  it("refuses a user that is not an Auth user in the sandbox, after asking only for that user", async () => {
    const asked = [];
    let ended = false;
    const openClient = () => ({
      connect: async () => undefined,
      end: async () => {
        ended = true;
      },
      query: async (sql, parameters) => {
        asked.push(parameters ?? []);
        return sql.includes("to_regclass")
          ? { rows: [{ present: true }] }
          : { rows: [] };
      },
    });
    const error = await discoverIdentityDraft(
      "postgresql://postgres@127.0.0.1:54322/postgres",
      userId,
      openClient,
    ).then(
      () => undefined,
      (caught) => caught,
    );
    expectIdentityRefusal(error, {
      code: "IDENTITY_USER_NOT_FOUND",
      message: new RegExp(
        `^${userId} is not an Auth user in this sandbox\\.`,
        "u",
      ),
      suggestion:
        "Run rehearsal identity sign-in to list the copied accounts, then choose one with --user=<user id>.",
    });
    expect(asked).toEqual([[], [userId]]);
    expect(ended).toBe(true);
  });
});
