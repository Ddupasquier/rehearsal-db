/** Rules every `baseline draft` target shares: naming the cutoff and reviewing a policy. */
import { basename } from "node:path";
import { RehearsalError } from "../../shared/diagnostics.mjs";

export const DRAFT_LIST_LIMIT = 20;

export type DraftFileAction = "create" | "unchanged" | "exists";
export interface DraftPolicyReview {
  readonly path: string;
  /** `create`: no policy exists, so the draft proposes every column KEEP. */
  readonly action: "create" | "unchanged";
  /** Drafted columns the existing policy does not list, as `table.column`. */
  readonly missing: readonly string[];
  /** Policy entries the drafted schema does not have, as `table` or `table.column`. */
  readonly extra: readonly string[];
  readonly readable: boolean;
}

export const draftError = (
  code: string,
  message: string,
  suggestions: readonly string[],
  refused = "Rehearsal did not write a file.",
) =>
  new RehearsalError({
    category: "configuration_invalid",
    code,
    message,
    refused,
    suggestions: [...suggestions],
  });

/** Accept a migration file name, a path ending in it, or its 14-digit version. */
export const resolveDraftThrough = (
  files: readonly { readonly filename: string; readonly version: string }[],
  through: string,
  migrationDirectory: string,
): number => {
  const name = basename(through.trim().replaceAll("\\", "/"));
  const index = files.findIndex(
    (file) =>
      file.filename === name ||
      file.filename === `${name}.sql` ||
      file.version === name,
  );
  if (index >= 0) return index;
  const known = files.length
    ? `Migrations run from ${files[0]!.filename} to ${files.at(-1)!.filename}.`
    : `${migrationDirectory} has no timestamp_name.sql migrations yet.`;
  throw draftError(
    "BASELINE_DRAFT_MIGRATION_UNKNOWN",
    `No migration in ${migrationDirectory} matches --through=${through}.`,
    [
      known,
      "Pass the last migration your baseline should already include, as its file name or 14-digit version.",
    ],
    "Rehearsal did not run a migration or write a file.",
  );
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Compare an existing policy with the drafted tables, which are named `table`, or
 * `schema.table` outside public. The draft never changes an existing policy.
 */
export const reviewExistingDraftPolicy = (
  path: string,
  policy: unknown,
  tables: readonly {
    readonly name: string;
    readonly columns: readonly string[];
  }[],
): DraftPolicyReview => {
  if (!isRecord(policy) || !Array.isArray(policy.tables))
    return {
      path,
      action: "unchanged",
      missing: [],
      extra: [],
      readable: false,
    };
  const declared = new Map(
    policy.tables
      .filter(
        (table): table is Record<string, unknown> =>
          isRecord(table) && typeof table.name === "string",
      )
      .map((table) => [
        typeof table.schema === "string" && table.schema !== "public"
          ? `${table.schema}.${table.name as string}`
          : (table.name as string),
        new Set(
          (Array.isArray(table.columns) ? table.columns : []).map((column) =>
            isRecord(column) ? column.name : undefined,
          ),
        ),
      ]),
  );
  const drafted = new Map(
    tables.map((table) => [table.name, new Set(table.columns)]),
  );
  const missing: string[] = [];
  const extra: string[] = [];
  for (const table of tables)
    for (const column of table.columns)
      if (!declared.get(table.name)?.has(column))
        missing.push(`${table.name}.${column}`);
  for (const [table, columns] of declared) {
    const draftedColumns = drafted.get(table);
    if (!draftedColumns) extra.push(table);
    else
      for (const column of columns)
        if (typeof column === "string" && !draftedColumns.has(column))
          extra.push(`${table}.${column}`);
  }
  return {
    path,
    action: "unchanged",
    missing: missing.slice(0, DRAFT_LIST_LIMIT),
    extra: extra.slice(0, DRAFT_LIST_LIMIT),
    readable: true,
  };
};
