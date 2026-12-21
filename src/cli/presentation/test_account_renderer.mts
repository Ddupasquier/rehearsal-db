/** Terminal output for the declared local test accounts. */

export interface TestAccountListing {
  readonly accounts: readonly Readonly<{
    name: string;
    email: string;
    userId: string;
    claimNames: readonly string[];
    /** Runtime variable names for the email and the sign-in secret, in that order. */
    variables: readonly [string, string];
  }>[];
  /**
   * False until the first restore makes the accounts usable. These field names avoid
   * the words JSON output redacts.
   */
  readonly signInReady: boolean;
  readonly runtimeEnvironmentFile: string;
}

export const renderTestAccounts = (
  listing: TestAccountListing,
  passwords: Readonly<Record<string, string>> | null,
): string => {
  if (listing.accounts.length === 0)
    return [
      "TEST ACCOUNTS",
      "No test accounts are declared.",
      "Add testAccounts to the runtime policy, then run rehearsal reset.",
    ].join("\n");
  const lines = ["TEST ACCOUNTS", "Made-up local accounts; no copied data."];
  for (const account of listing.accounts) {
    lines.push(
      "",
      account.name,
      `  Email: ${account.email}`,
      `  User ID: ${account.userId}`,
      `  Claims: ${account.claimNames.length ? account.claimNames.join(", ") : "none"}`,
      `  Variables: ${account.variables.join(", ")}`,
      ...(passwords ? [`  Password: ${passwords[account.name]}`] : []),
    );
  }
  lines.push(
    "",
    listing.signInReady
      ? passwords
        ? "These passwords work only in this project's local sandbox."
        : `Passwords are in ${listing.runtimeEnvironmentFile} after a reset. Add --show-passwords to print them here.`
      : "Passwords are created by the next rehearsal reset.",
  );
  return lines.join("\n");
};
