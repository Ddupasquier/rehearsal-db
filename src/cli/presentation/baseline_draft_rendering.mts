/** Human output for `baseline draft`. */
import type { PostgresqlDraftResult } from "../../baseline/producers/postgresql_draft.mjs";
import type { SqliteDraftResult } from "../../baseline/producers/sqlite_draft.mjs";
import { formatCount } from "../../shared/human_output.mjs";

const LINE_CHARACTERS = 120;
const shorten = (line: string) =>
  line.length > LINE_CHARACTERS
    ? `${line.slice(0, LINE_CHARACTERS - 1)}…`
    : line;
const cell = (value: string | number | null) =>
  value === null ? "NULL" : String(value);

/** Show long lists by their ends: the first and last five entries. */
const ends = <T,>(items: readonly T[]): (T | null)[] =>
  items.length > 12
    ? [...items.slice(0, 5), null, ...items.slice(-5)]
    : [...items];

/** `guided` replaces the --write advice, since the guide offers to write the files itself. */
export const renderBaselineDraft = (
  result: SqliteDraftResult | PostgresqlDraftResult,
  { guided = false }: { guided?: boolean } = {},
): string => {
  const ledger: readonly { filename: string; sha256?: string }[] =
    result.ledger;
  const tool =
    "migrationTool" in result && result.migrationTool
      ? `${{ prisma: "Prisma Migrate", drizzle: "Drizzle", knex: "Knex", typeorm: "TypeORM", prisma8: "Prisma 8" }[result.migrationTool]} `
      : "";
  const lines = [
    `${tool}${{ sqlite: "SQLite", postgresql: "PostgreSQL", supabase: "Supabase" }[result.target]} baseline draft through ${result.through}${result.mode === "preview" ? " (preview)" : ""}`,
    "",
    `Ledger: ${result.ledgerFile.path} (${result.ledgerFile.action}), ${formatCount(ledger.length, "migration")} the baseline already includes`,
    ...ends(ledger).map((entry) =>
      entry
        ? `  ${entry.filename}${entry.sha256 ? `  ${entry.sha256.slice(0, 12)}…` : ""}`
        : "  …",
    ),
  ];
  if (result.laterMigrations.length)
    lines.push(
      `Later migrations become rehearsal candidates: ${result.laterMigrations.join(", ")}`,
    );
  const tableCount = result.tables.length;
  lines.push(
    "",
    `Synthetic records: ${result.records.path} (${result.records.action}), ${formatCount(result.rowCount, "row")} in ${formatCount(tableCount, "table")}`,
  );
  for (const table of result.tables) {
    lines.push(
      shorten(
        `  ${table.name} (${formatCount(table.rowCount, "row")}${table.seeded ? " from your migrations" : ""}): ${table.columns.join(", ")}`,
      ),
    );
    if (table.rowCount === 0)
      lines.push(
        "    No rows: Rehearsal could not generate values that satisfy this table's constraints. Add rows yourself if your rehearsals need them.",
      );
    for (const row of table.rows)
      lines.push(shorten(`    ${row.map(cell).join(" | ")}`));
  }
  if (result.target !== "sqlite" && result.skipped.length)
    lines.push(
      shorten(
        `  Not drafted, because a privacy policy names only lowercase tables and columns: ${result.skipped.join(", ")}`,
      ),
    );
  const policy = result.policy;
  lines.push("");
  if (policy.action === "create")
    lines.push(
      `Privacy policy: ${policy.path} (create), every column KEEP because every drafted value is synthetic.`,
      "  It covers these synthetic records only. Review it before you use real data, and change sensitive columns to REPLACE.",
    );
  else if (!policy.readable)
    lines.push(
      `Privacy policy: ${policy.path} (unchanged). Rehearsal could not read it, so baseline create will refuse until it is fixed.`,
    );
  else {
    lines.push(`Privacy policy: ${policy.path} (unchanged).`);
    if (policy.missing.length)
      lines.push(
        shorten(
          `  Missing columns, which baseline create refuses: ${policy.missing.join(", ")}`,
        ),
      );
    if (policy.extra.length)
      lines.push(
        shorten(
          `  Entries for tables or columns the draft does not have: ${policy.extra.join(", ")}`,
        ),
      );
  }
  lines.push("");
  const blocked = [result.records, result.ledgerFile].filter(
    (file) => file.action === "exists",
  );
  if (result.mode === "preview") {
    lines.push(
      blocked.length
        ? `Nothing was written. ${blocked.map((file) => file.path).join(" and ")} already exist${blocked.length === 1 ? "s" : ""}, and Rehearsal never overwrites ${blocked.length === 1 ? "it" : "them"}. Delete or rename ${blocked.length === 1 ? "it" : "them"} before ${guided ? "drafting again" : "--write"}.`
        : guided
          ? "Nothing has been written yet. Review the files above before you choose below."
          : "Nothing was written. Rerun with --write to create these files.",
    );
  } else
    lines.push(
      "Wrote the files marked create. Review them, then create the baseline:",
      `  ${result.nextCommand}`,
    );
  return lines.join("\n");
};
