/**
 * SQLite versions whose node:sqlite binding passed Rehearsal's SQLite worker,
 * manager and migration suites with the authorizer, defensive mode, native
 * backup and memory supervision. Node.js bundles its own SQLite, so a Node.js
 * update can change the version; every other version is refused.
 */
export const QUALIFIED_SQLITE_VERSIONS = ["3.53.4", "3.54.1"] as const;
export type QualifiedSqliteVersion = (typeof QUALIFIED_SQLITE_VERSIONS)[number];
export const isQualifiedSqliteVersion = (
  value: unknown,
): value is QualifiedSqliteVersion =>
  (QUALIFIED_SQLITE_VERSIONS as readonly unknown[]).includes(value);

/** Names the runtime that will run SQLite jobs: the worker uses this executable. */
export const describeSqliteRuntime = (
  versions: Readonly<Record<string, string | undefined>> = process.versions,
) =>
  `Node.js ${versions.node ?? "(unknown version)"} bundles ${
    versions.sqlite ? `SQLite ${versions.sqlite}` : "an unknown SQLite version"
  }`;

export const SQLITE_RUNTIME_REMEDIATION = `Run Rehearsal with a Node.js release that bundles SQLite ${QUALIFIED_SQLITE_VERSIONS.join(
  " or ",
)}, for example Node.js 24.23.0 or 26.13.1. Node.js 22 lacks the SQLite authorizer API. Rehearsal never installs a runtime.`;
