import { describe, expect, it } from "vitest";
import { renderTestAccounts } from "../../../dist/src/cli/presentation/test_account_renderer.mjs";
import { redactDiagnosticValue } from "../../../dist/src/shared/diagnostics.mjs";

const listing = {
  accounts: [
    {
      name: "qa-admin",
      email: "qa-admin@rehearsal.test",
      userId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      claimNames: ["app_role"],
      variables: [
        "REHEARSAL_TEST_ACCOUNT_QA_ADMIN_EMAIL",
        "REHEARSAL_TEST_ACCOUNT_QA_ADMIN_PASSWORD",
      ],
    },
  ],
  signInReady: true,
  runtimeEnvironmentFile: ".rehearsal/runtime.env",
};

describe("identity accounts output", () => {
  it("lists accounts without passwords by default", () => {
    const output = renderTestAccounts(listing, null);
    expect(output).toContain("qa-admin@rehearsal.test");
    expect(output).toContain("REHEARSAL_TEST_ACCOUNT_QA_ADMIN_PASSWORD");
    expect(output).toContain("Add --show-passwords");
    expect(output).not.toContain("Password:");
  });

  it("prints passwords only when they are passed in", () => {
    const output = renderTestAccounts(listing, { "qa-admin": "local-secret" });
    expect(output).toContain("Password: local-secret");
  });

  it("says when sign-in is not ready or nothing is declared", () => {
    expect(
      renderTestAccounts({ ...listing, signInReady: false }, null),
    ).toContain("created by the next rehearsal reset");
    expect(renderTestAccounts({ ...listing, accounts: [] }, null)).toContain(
      "No test accounts are declared.",
    );
  });

  it("keeps every listing field readable in JSON output", () => {
    expect(redactDiagnosticValue(listing)).toEqual(listing);
  });
});
