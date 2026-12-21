/** Terminal output for local sign-in as a copied account. */

/** Field names here avoid the words JSON output redacts. */
export interface LocalSignInReport {
  readonly mode: "list" | "preview" | "enabled" | "removed" | "cancelled";
  readonly userId?: string;
  readonly email?: string;
  readonly accounts?: readonly Readonly<{
    userId: string;
    signInReady: boolean;
  }>[];
  readonly moreAccounts?: boolean;
  /** Copied accounts a reset will make sign-in ready again. */
  readonly remembered: readonly string[];
}

const WARNING =
  "This signs you in as someone else's copied account, on sanitized local data only.";

export const renderLocalSignIn = (
  report: LocalSignInReport,
  password: string | null,
): string => {
  if (report.mode === "list") {
    const accounts = report.accounts ?? [];
    if (accounts.length === 0)
      return [
        "LOCAL SIGN-IN",
        "This sandbox has no copied accounts.",
        "Restore creates one for each Auth user the baseline's rows refer to.",
      ].join("\n");
    return [
      "LOCAL SIGN-IN",
      "Copied accounts in this sandbox:",
      ...accounts.map(
        (account) =>
          `  ${account.userId}${account.signInReady ? "  (local sign-in on)" : ""}`,
      ),
      ...(report.moreAccounts
        ? ["  More exist; pass the user ID you want with --user=."]
        : []),
      "",
      "Choose one with: rehearsal identity sign-in --user=<user id>",
    ].join("\n");
  }
  if (report.mode === "preview")
    return [
      "LOCAL SIGN-IN PREVIEW",
      `Copied account: ${report.userId}`,
      `Local email: ${report.email}`,
      WARNING,
      "Rehearsal will give this account a generated password in the local sandbox",
      "and apply it again after each reset. Nothing outside the sandbox changes.",
      "",
      `Apply with: rehearsal identity sign-in --user=${report.userId} --confirm-sign-in=${report.userId}`,
    ].join("\n");
  if (report.mode === "cancelled")
    return "LOCAL SIGN-IN CANCELLED\nNothing was changed.";
  if (report.mode === "removed")
    return [
      "LOCAL SIGN-IN REMOVED",
      `Copied account: ${report.userId}`,
      "Its local password, email identity and open sessions are gone, and a reset",
      "will no longer bring them back.",
    ].join("\n");
  return [
    "LOCAL SIGN-IN READY",
    `Copied account: ${report.userId}`,
    `Email: ${report.email}`,
    ...(password
      ? [`Password: ${password}`]
      : ["Run without --json to see the password."]),
    "",
    "Sign in through your app's email and password form.",
    WARNING,
    "The password works only in this project's local sandbox and stays the same",
    "after a reset. Turn it off with --remove.",
  ].join("\n");
};
