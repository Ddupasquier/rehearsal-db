/** Terminal output for a drafted identity policy. */

/** Field names here avoid the words JSON output redacts. */
export interface IdentityDraftReport {
  readonly mode: "preview" | "written";
  readonly identity: string;
  readonly placeholderUserId: string;
  /** Project-relative policy file. */
  readonly policyFile: string;
  /** False when the configuration does not point at the policy file yet. */
  readonly configured: boolean;
  readonly references: readonly Readonly<{
    schema: string;
    table: string;
    column: string;
    rows: number;
  }>[];
  /** The drafted identity alone. The whole file is shown in the terminal only. */
  readonly drafted: Record<string, unknown>;
}

export const renderIdentityDraft = (
  report: IdentityDraftReport,
  policy: Record<string, unknown>,
): string => {
  const lines = [
    report.mode === "written"
      ? "IDENTITY POLICY WRITTEN"
      : "IDENTITY POLICY DRAFT",
    `Identity: ${report.identity}`,
    `Copied account: ${report.placeholderUserId}`,
    `Policy file: ${report.policyFile}`,
    "",
    report.references.length > 0
      ? "References to the Auth user table found in the public schema:"
      : "No foreign key in the public schema points at the Auth user table.",
    ...report.references.map(
      (reference) =>
        `  ${reference.schema}.${reference.table}.${reference.column}  (${reference.rows} ${reference.rows === 1 ? "row" : "rows"} for this account)`,
    ),
    "",
    "Review before use. Rehearsal cannot discover these, so add them by hand if",
    "your project has them: user IDs inside JSON columns, file paths, Storage",
    "assets, role claims, signup-created rows, a token hook, references outside",
    "the public schema, and references that must be kept for audit.",
    "The matcher holds only a hash; the email or subject itself is not in it.",
    "",
    JSON.stringify(policy, null, 2),
    "",
  ];
  if (report.mode === "preview")
    lines.push("Nothing was written. Add --write to save this policy.");
  if (!report.configured)
    lines.push(
      `Then set identityPolicy: ${JSON.stringify(report.policyFile)} in the Rehearsal configuration.`,
    );
  if (report.mode === "written" && report.configured)
    lines.push(
      `Check it with: rehearsal identity plan --identity=${report.identity}`,
    );
  return lines.join("\n");
};
