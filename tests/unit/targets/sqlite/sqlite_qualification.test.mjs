import { describe, expect, it } from "vitest";
import {
  QUALIFIED_SQLITE_VERSIONS,
  SQLITE_RUNTIME_REMEDIATION,
  describeSqliteRuntime,
  isQualifiedSqliteVersion,
} from "../../../../dist/src/targets/sqlite/sqlite_qualification.mjs";

describe("SQLite runtime qualification", () => {
  it("accepts exactly the qualified SQLite versions", () => {
    expect(QUALIFIED_SQLITE_VERSIONS).toEqual(["3.53.4", "3.54.1"]);
    for (const version of QUALIFIED_SQLITE_VERSIONS)
      expect(isQualifiedSqliteVersion(version)).toBe(true);
    for (const version of [
      "3.53.3",
      "3.54.0",
      "3.55.0",
      " 3.54.1",
      "",
      null,
      undefined,
      3.54,
    ])
      expect(isQualifiedSqliteVersion(version)).toBe(false);
  });
  it("names the detected runtime and the Node.js releases to use instead", () => {
    expect(describeSqliteRuntime({ node: "24.24.0", sqlite: "3.55.0" })).toBe(
      "Node.js 24.24.0 bundles SQLite 3.55.0",
    );
    expect(describeSqliteRuntime({ node: "20.19.0" })).toBe(
      "Node.js 20.19.0 bundles an unknown SQLite version",
    );
    expect(describeSqliteRuntime()).toBe(
      `Node.js ${process.versions.node} bundles SQLite ${process.versions.sqlite}`,
    );
    expect(SQLITE_RUNTIME_REMEDIATION).toBe(
      "Run Rehearsal with a Node.js release that bundles SQLite 3.53.4 or 3.54.1, for example Node.js 24.23.0 or 26.13.1. Node.js 22 lacks the SQLite authorizer API. Rehearsal never installs a runtime.",
    );
  });
});
