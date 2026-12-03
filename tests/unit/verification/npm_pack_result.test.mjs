import { describe, expect, it } from "vitest";
import { parseSinglePackage } from "../../../scripts/verification/scenarios/npm_pack_result.mjs";

const row = {
  id: "@rehearsal-db/core@2.3.1",
  name: "@rehearsal-db/core",
  version: "2.3.1",
  filename: "rehearsal-db-core-2.3.1.tgz",
  files: [{ path: "README.md", size: 10 }],
  shasum: "1".repeat(40),
  unpackedSize: 10,
};
const errorMessage =
  "npm pack did not return exactly one valid expected package.";

describe("one-package npm pack receipt", () => {
  it("accepts the legacy array receipt without dropping package audit metadata", () => {
    expect(parseSinglePackage(JSON.stringify([row]))).toEqual(row);
  });
  it("accepts npm 12 name-keyed JSON without guessing the first property", () => {
    expect(parseSinglePackage(JSON.stringify({ [row.name]: row }))).toEqual(
      row,
    );
  });
  it("supports an explicitly selected package and prerelease/build metadata", () => {
    const alternative = {
      ...row,
      name: "fixture",
      version: "1.0.0-rc.1+build.2",
      id: "fixture@1.0.0-rc.1+build.2",
    };
    expect(
      parseSinglePackage(JSON.stringify({ fixture: alternative }), "fixture"),
    ).toEqual(alternative);
    expect(() =>
      parseSinglePackage(JSON.stringify({ fixture: alternative })),
    ).toThrow(errorMessage);
  });
  it.each([
    null,
    {},
    [],
    [row, row],
    { error: "PRIVATE_NPM_CANARY" },
    { [row.name]: row, foreign: row },
    { foreign: row },
    row,
    [null],
    [{ ...row, name: "foreign" }],
    [{ ...row, id: "foreign@2.3.1" }],
    [{ ...row, version: "2.3.1/PRIVATE_NPM_CANARY" }],
    [{ ...row, version: "02.3.1", id: "@rehearsal-db/core@02.3.1" }],
    [{ ...row, error: "PRIVATE_NPM_CANARY" }],
    [{ ...row, filename: undefined }],
  ])("refuses ambiguous, error or mismatched receipts", (receipt) => {
    expect(() => parseSinglePackage(JSON.stringify(receipt))).toThrow(
      errorMessage,
    );
  });
  it.each([
    "../candidate.tgz",
    "/candidate.tgz",
    "sub/candidate.tgz",
    "sub\\candidate.tgz",
    "C:\\candidate.tgz",
    ".candidate.tgz",
    "candidate.tgz\n",
    "candidate.zip",
    "candidate.tgz/",
    "%2e%2e.tgz",
  ])("refuses unsafe artifact filename %s", (filename) => {
    expect(() =>
      parseSinglePackage(JSON.stringify([{ ...row, filename }])),
    ).toThrow(errorMessage);
  });
  it("returns a fixed error without echoing rejected private output or retaining its cause", () => {
    const secret = "PRIVATE_NPM_CANARY/token/path";
    for (const input of [
      undefined,
      secret,
      "{",
      JSON.stringify({ error: { code: secret } }),
      "x".repeat(16 * 1024 * 1024 + 1),
    ]) {
      try {
        parseSinglePackage(input);
        throw new Error("Expected refusal");
      } catch (error) {
        expect(error.message).toBe(errorMessage);
        expect(error.cause).toBeUndefined();
        expect(String(error)).not.toContain(secret);
      }
    }
  });
});
