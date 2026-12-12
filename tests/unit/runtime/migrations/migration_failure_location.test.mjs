import { describe, expect, it } from "vitest";
import {
  migrationFailureFrames,
  parseMigrationFailureLocation,
  providerErrorDetailRequested,
  readMigrationLocationFrame,
  readMigrationProviderErrorFrame,
  readProviderError,
  readPsqlFailureLine,
  readSupabaseFailureLocation,
  renderMigrationLocationFrame,
} from "../../../../dist/src/runtime/migrations/migration_failure_location.mjs";

const failed = "20261208230000_account_data_deletion.sql";
const filenames = [
  "20261201000000_create_accounts.sql",
  "20261205000000_add_profiles.sql",
  failed,
];

// What `supabase migration up --local` prints when the third file fails.
const supabaseStderr = ({
  error = 'ERROR: syntax error at or near "SELEC" (SQLSTATE 42601)',
  detail = [],
  statement = ["At statement: 0", "SELEC PRIVATE_SQL_CANARY;", "^"],
} = {}) =>
  [
    "Connecting to local database...",
    ...filenames.map((file) => `Applying migration ${file}...`),
    error,
    ...detail,
    ...statement,
    "Try rerunning the command with --debug to troubleshoot the error.",
  ].join("\n");

const header =
  "Error: The confirmed candidate Supabase migration failed (exit 1; stderr 2067 bytes). SQL and provider output are withheld.\nMigration SQLSTATE: 42601.";

describe("provider-reported migration failure locations", () => {
  it("names the file the Supabase CLI was applying and its 1-based statement", () => {
    expect(
      readSupabaseFailureLocation({ stderr: supabaseStderr(), filenames }),
    ).toEqual({ schemaVersion: 1, filename: failed, statement: 1, line: null });
  });

  it("reads colored output, detail lines and the older statement form", () => {
    const location = readSupabaseFailureLocation({
      stderr: supabaseStderr({
        error:
          '\u001b[31mERROR: duplicate key value violates unique constraint "accounts_email_key" (SQLSTATE 23505)',
        detail: ["Key (email)=(PRIVATE_ROW_CANARY) already exists."],
        statement: ["At statement 3: INSERT INTO PRIVATE_SQL_CANARY\u001b[39m"],
      }),
      filenames,
    });
    expect(location).toEqual({
      schemaVersion: 1,
      filename: failed,
      statement: 4,
      line: null,
    });
    expect(JSON.stringify(location)).not.toContain("PRIVATE");
  });

  it("keeps the file when the provider reports no statement", () => {
    expect(
      readSupabaseFailureLocation({
        stderr: supabaseStderr({ statement: [] }),
        filenames,
      }),
    ).toMatchObject({ filename: failed, statement: null });
  });

  it.each([
    ["a file this run was not given", supabaseStderr(), filenames.slice(0, 2)],
    [
      "two provider errors",
      `${supabaseStderr()}\nERROR: other (SQLSTATE 23514)`,
      filenames,
    ],
    [
      "no file in progress",
      'ERROR: syntax error at or near "SELEC" (SQLSTATE 42601)\nAt statement: 0',
      filenames,
    ],
    [
      "an error that is not a SQL error",
      "Applying migration 20261201000000_create_accounts.sql...\nfailed to connect to postgres",
      filenames,
    ],
    [
      "oversized output",
      `${supabaseStderr()}\n${"x".repeat(128 * 1024)}`,
      filenames,
    ],
  ])("names nothing for %s", (_case, stderr, given) => {
    expect(
      readSupabaseFailureLocation({ stderr, filenames: given }),
    ).toBeUndefined();
  });

  it("reads psql's line in sqlstate and verbose output", () => {
    expect(readPsqlFailureLine("psql:<stdin>:12: ERROR:  42601")).toBe(12);
    expect(
      readPsqlFailureLine(
        'psql:<stdin>:3: ERROR:  42601: syntax error at or near "SELEC"\nLINE 3: SELEC 1;\n        ^',
      ),
    ).toBe(3);
    expect(readPsqlFailureLine("ERROR:  42601")).toBeNull();
    expect(
      readPsqlFailureLine(
        "psql:<stdin>:3: ERROR:  42601\npsql:<stdin>:9: ERROR:  23514",
      ),
    ).toBeNull();
    expect(readPsqlFailureLine("psql:<stdin>:0: ERROR:  42601")).toBeNull();
  });
});

describe("provider error detail for --debug", () => {
  it("keeps the first Supabase error line and only the token at the caret", () => {
    const detail = readProviderError({
      provider: "supabase",
      stderr: supabaseStderr({
        detail: ["PRIVATE_ROW_CANARY detail"],
        statement: [
          "At statement: 2",
          "CREATE TABLE PRIVATE_SQL_CANARY (",
          "  id integer PRIMARY KEY,",
          "  email txet NOT NULL",
          "        ^",
          ");",
        ],
      }),
    });
    expect(detail).toEqual({
      schemaVersion: 1,
      message: 'ERROR: syntax error at or near "SELEC" (SQLSTATE 42601)',
      token: "txet",
    });
  });

  it("keeps psql's verbose message and the excerpt token, not the excerpt", () => {
    expect(
      readProviderError({
        provider: "postgresql",
        stderr:
          'psql:<stdin>:1: ERROR:  42601: syntax error at or near "SELEC"\nLINE 1: SELEC PRIVATE_SQL_CANARY;\n        ^\nLOCATION:  scanner_yyerror, scan.l:1244',
      }),
    ).toEqual({
      schemaVersion: 1,
      message: 'ERROR: 42601: syntax error at or near "SELEC"',
      token: "SELEC",
    });
  });

  it("redacts secrets, bounds the message and reports no token without a caret", () => {
    const detail = readProviderError({
      provider: "supabase",
      stderr: `Applying migration ${failed}...\nERROR: could not reach postgresql://user:PRIVATE@db.example/app ${"x".repeat(400)} (SQLSTATE 08006)\nAt statement: 0\nSELECT 1`,
    });
    expect(detail.message).toContain("[REDACTED_CONNECTION_STRING]");
    expect(detail.message).not.toContain("PRIVATE");
    expect(detail.message.length).toBeLessThanOrEqual(300);
    expect(detail.token).toBeNull();
  });

  it("is requested only by the CLI's debug variable", () => {
    expect(providerErrorDetailRequested({})).toBe(false);
    expect(
      providerErrorDetailRequested({ REHEARSAL_DEBUG_PROVIDER_ERRORS: "1" }),
    ).toBe(true);
  });
});

describe("manager frames", () => {
  const location = {
    schemaVersion: 1,
    filename: failed,
    statement: 1,
    line: null,
  };
  const providerError = {
    schemaVersion: 1,
    message: 'ERROR: syntax error at or near "SELEC" (SQLSTATE 42601)',
    token: "SELEC",
  };

  it("round-trips both frames after Rehearsal's failure header", () => {
    const output = [
      header,
      ...migrationFailureFrames({ location, providerError }),
    ].join("\n");
    expect(readMigrationLocationFrame(output)).toEqual(location);
    expect(readMigrationProviderErrorFrame(output)).toEqual(providerError);
    expect(
      migrationFailureFrames({ location: undefined, providerError: undefined }),
    ).toEqual([]);
  });

  it("ignores frames that are missing a header, repeated, early or altered", () => {
    const frame = renderMigrationLocationFrame(location);
    const prefix = "Rehearsal migration location v1: ";
    for (const output of [
      frame,
      `${frame}\n${header}`,
      `${header}\n${frame}\n${frame}`,
      `${header}\n${prefix}NOT_CANONICAL!`,
      `${header}\n${prefix}${Buffer.from(JSON.stringify({ ...location, statement: 0 })).toString("base64url")}`,
      `${header}\n${prefix}${Buffer.from(JSON.stringify({ ...location, sql: "PRIVATE" })).toString("base64url")}`,
      `${header}\n${prefix}${Buffer.from(JSON.stringify({ ...location, filename: "../x.sql" })).toString("base64url")}`,
    ])
      expect(readMigrationLocationFrame(output)).toBeUndefined();
  });

  it("rejects locations that are not bounded positions or safe file names", () => {
    for (const invalid of [
      { ...location, statement: 1.5 },
      { ...location, line: -1 },
      { ...location, filename: "a/../x.sql" },
      { ...location, filename: "x\n.sql" },
      { ...location, schemaVersion: 2 },
    ])
      expect(() => parseMigrationFailureLocation(invalid)).toThrow(
        "Invalid migration failure location",
      );
  });
});
