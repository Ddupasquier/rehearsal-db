import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildRuntimeVerificationSql,
  validateRuntimePolicy,
} from "../../../../dist/src/runtime/lifecycle/policy.mjs";
import {
  buildTestAccountSql,
  deriveTestAccountPassword,
  readOrCreateTestAccountKey,
  readTestAccountKey,
  testAccountEmail,
  testAccountEnvironment,
  testAccountEnvironmentNames,
  validateRuntimeTestAccounts,
} from "../../../../dist/src/runtime/lifecycle/test_accounts.mjs";

const admin = {
  name: "qa-admin",
  userId: "AAAAAAAA-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  claims: { app_role: "admin" },
};
const member = {
  name: "qa-member",
  userId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
};
const key = "ab".repeat(32);

const roots = [];
const root = () => {
  const path = mkdtempSync(join(tmpdir(), "rehearsal-test-accounts-"));
  roots.push(path);
  return path;
};
afterEach(() => {
  for (const path of roots.splice(0))
    rmSync(path, { recursive: true, force: true });
});

describe("test account declarations", () => {
  it("normalizes accounts and derives a reserved-domain email", () => {
    const accounts = validateRuntimeTestAccounts([admin, member]);
    expect(accounts).toEqual([
      { ...admin, userId: admin.userId.toLowerCase() },
      { ...member, claims: {} },
    ]);
    expect(testAccountEmail("qa-admin")).toBe("qa-admin@rehearsal.test");
    expect(testAccountEnvironmentNames("qa-admin")).toEqual({
      email: "REHEARSAL_TEST_ACCOUNT_QA_ADMIN_EMAIL",
      password: "REHEARSAL_TEST_ACCOUNT_QA_ADMIN_PASSWORD",
    });
  });

  it.each([
    ["a non-array", {}],
    ["an unknown field", [{ ...admin, email: "someone@example.com" }]],
    ["an uppercase name", [{ ...admin, name: "QA" }]],
    ["a one-letter name", [{ ...admin, name: "q" }]],
    ["a name with an underscore", [{ ...admin, name: "qa_admin" }]],
    ["a repeated name", [admin, { ...member, name: admin.name }]],
    [
      "a repeated user ID in another case",
      [admin, { ...member, userId: admin.userId.toLowerCase() }],
    ],
    ["a malformed user ID", [{ ...admin, userId: "not-a-uuid" }]],
    ["array claims", [{ ...admin, claims: [] }]],
    [
      "a reserved provider claim",
      [{ ...admin, claims: { provider: "google" } }],
    ],
    [
      "a reserved providers claim",
      [{ ...admin, claims: { providers: ["google"] } }],
    ],
    ["oversized claims", [{ ...admin, claims: { note: "x".repeat(5000) } }]],
    [
      "too many accounts",
      Array.from({ length: 33 }, (_, index) => ({
        name: `qa-${index}`,
        userId: `cccccccc-cccc-4ccc-8ccc-${String(index).padStart(12, "0")}`,
      })),
    ],
  ])("refuses %s", (_label, input) => {
    expect(() => validateRuntimeTestAccounts(input)).toThrow();
  });

  it("is part of the runtime policy and absent unless declared", () => {
    expect(
      validateRuntimePolicy({ policyVersion: 1 }).testAccounts,
    ).toBeUndefined();
    expect(
      validateRuntimePolicy({ policyVersion: 1, testAccounts: [member] })
        .testAccounts,
    ).toHaveLength(1);
    expect(() =>
      validateRuntimePolicy({
        policyVersion: 1,
        testAccounts: [{ name: "x" }],
      }),
    ).toThrow(/testAccounts\[0\]/u);
    expect(() =>
      validateRuntimePolicy(
        { policyVersion: 1, testAccounts: [] },
        { localAuth: false },
      ),
    ).toThrow(/plain PostgreSQL has no local Auth/u);
    expect(
      validateRuntimePolicy({ policyVersion: 1 }, { localAuth: false })
        .testAccounts,
    ).toBeUndefined();
  });
});

describe("test account passwords", () => {
  it("derives a stable password per account from the project key", () => {
    const first = deriveTestAccountPassword(key, "qa-admin");
    expect(first).toMatch(/^[A-Za-z0-9_-]{32}$/u);
    expect(deriveTestAccountPassword(key, "qa-admin")).toBe(first);
    expect(deriveTestAccountPassword(key, "qa-member")).not.toBe(first);
    expect(deriveTestAccountPassword("cd".repeat(32), "qa-admin")).not.toBe(
      first,
    );
  });

  it("creates the key once, owner-only, and reads it back", () => {
    const artifactRoot = root();
    expect(readTestAccountKey(artifactRoot)).toBeNull();
    const created = readOrCreateTestAccountKey(artifactRoot);
    expect(created).toMatch(/^[a-f0-9]{64}$/u);
    expect(readOrCreateTestAccountKey(artifactRoot)).toBe(created);
    expect(readTestAccountKey(artifactRoot)).toBe(created);
    const path = join(artifactRoot, "secrets", "test-accounts.key");
    expect(readFileSync(path, "utf8")).toBe(`${created}\n`);
    if (process.platform !== "win32")
      expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("refuses a linked, damaged or group-readable key", () => {
    const linked = root();
    mkdirSync(join(linked, "secrets"));
    writeFileSync(join(linked, "elsewhere"), `${key}\n`, { mode: 0o600 });
    symlinkSync(
      join(linked, "elsewhere"),
      join(linked, "secrets", "test-accounts.key"),
    );
    expect(() => readTestAccountKey(linked)).toThrow(/regular file/u);

    const damaged = root();
    mkdirSync(join(damaged, "secrets"));
    writeFileSync(join(damaged, "secrets", "test-accounts.key"), "short\n", {
      mode: 0o600,
    });
    expect(() => readTestAccountKey(damaged)).toThrow(/damaged/u);

    if (process.platform !== "win32") {
      const open = root();
      mkdirSync(join(open, "secrets"));
      writeFileSync(join(open, "secrets", "test-accounts.key"), `${key}\n`, {
        mode: 0o644,
      });
      expect(() => readTestAccountKey(open)).toThrow(/chmod 600/u);
    }
  });

  it("exposes each account's email and password as runtime variables", () => {
    const accounts = validateRuntimeTestAccounts([admin, member]);
    expect(testAccountEnvironment(accounts, key)).toEqual({
      REHEARSAL_TEST_ACCOUNT_QA_ADMIN_EMAIL: "qa-admin@rehearsal.test",
      REHEARSAL_TEST_ACCOUNT_QA_ADMIN_PASSWORD: deriveTestAccountPassword(
        key,
        "qa-admin",
      ),
      REHEARSAL_TEST_ACCOUNT_QA_MEMBER_EMAIL: "qa-member@rehearsal.test",
      REHEARSAL_TEST_ACCOUNT_QA_MEMBER_PASSWORD: deriveTestAccountPassword(
        key,
        "qa-member",
      ),
    });
  });
});

describe("test account SQL", () => {
  it("is empty without accounts", () => {
    expect(buildTestAccountSql([], key)).toBe("");
  });

  it("creates a confirmed email user with the declared claims and no real address", () => {
    const sql = buildTestAccountSql(validateRuntimeTestAccounts([admin]), key);
    expect(sql).toContain("'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'::uuid");
    expect(sql).toContain("'qa-admin@rehearsal.test'");
    expect(sql).toContain('"app_role":"admin"');
    expect(sql).toContain('"provider":"email"');
    expect(sql).toContain('"rehearsal_test_account":"qa-admin"');
    expect(sql).toContain("insert into auth.users");
    expect(sql).toContain("insert into auth.identities");
    expect(sql).toContain("gen_salt(''bf'')");
    expect(sql).toMatch(/need the local Supabase Auth service/u);
    expect(sql).toMatch(/need the pgcrypto extension/u);
    expect(sql).toMatch(/collides with an existing local user/u);
  });

  it("escapes quotes in declared claim values", () => {
    const sql = buildTestAccountSql(
      validateRuntimeTestAccounts([{ ...admin, claims: { note: "it's" } }]),
      key,
    );
    expect(sql).toContain(`"note":"it''s"`);
  });

  it("adds a verification check per account", () => {
    const sql = buildRuntimeVerificationSql({
      policyVersion: 1,
      testAccounts: [admin, member],
    });
    expect(sql).toContain(
      "Rehearsal test account qa-admin is missing or was changed",
    );
    expect(sql).toContain(
      "Rehearsal test account qa-member is missing or was changed",
    );
    expect(buildRuntimeVerificationSql({ policyVersion: 1 })).not.toContain(
      "test account",
    );
  });
});
