import {
  mkdtempSync,
  mkdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LOCAL_SIGN_IN_FILE,
  LOCAL_SIGN_IN_LIMIT,
  assertLocalSignInTarget,
  buildLocalSignInRemovalSql,
  buildLocalSignInSql,
  deriveLocalSignInPassword,
  normalizeLocalSignInUserId,
  placeholderEmail,
  readLocalSignInUsers,
  writeLocalSignInUsers,
} from "../../../dist/src/identity/local_sign_in.mjs";
import { deriveTestAccountPassword } from "../../../dist/src/runtime/lifecycle/test_accounts.mjs";
import { renderLocalSignIn } from "../../../dist/src/cli/presentation/local_sign_in_renderer.mjs";
import { redactDiagnosticValue } from "../../../dist/src/shared/diagnostics.mjs";
import {
  commandMutatesProject,
  parseArguments,
} from "../../../dist/src/cli/arguments.mjs";

const key = "ab".repeat(32);
const userId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const root = () => mkdtempSync(join(tmpdir(), "rehearsal-local-sign-in-"));

describe("local sign-in as a copied account", () => {
  it("uses the placeholder email restore creates", () => {
    expect(placeholderEmail(userId)).toBe(
      "rehearsal-aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa@rehearsal.invalid",
    );
  });

  it("normalizes user IDs and refuses anything else", () => {
    expect(normalizeLocalSignInUserId(` ${userId.toUpperCase()} `)).toBe(
      userId,
    );
    expect(() => normalizeLocalSignInUserId("someone@example.com")).toThrow(
      /UUID/u,
    );
    expect(() => normalizeLocalSignInUserId(`${userId}'; drop`)).toThrow();
  });

  it("derives a stable password that differs per account and from test accounts", () => {
    const password = deriveLocalSignInPassword(key, userId);
    expect(password).toMatch(/^[A-Za-z0-9_-]{32}$/u);
    expect(deriveLocalSignInPassword(key, userId)).toBe(password);
    expect(deriveLocalSignInPassword(key, userId.replace(/a$/u, "b"))).not.toBe(
      password,
    );
    expect(deriveTestAccountPassword(key, userId)).not.toBe(password);
  });

  it("accepts loopback databases only", () => {
    for (const host of ["127.0.0.1", "localhost", "[::1]"])
      expect(() =>
        assertLocalSignInTarget(
          `postgresql://postgres:x@${host}:54322/postgres`,
        ),
      ).not.toThrow();
    expect(() =>
      assertLocalSignInTarget(
        "postgresql://postgres:x@db.example.com/postgres",
      ),
    ).toThrow(/only the local Rehearsal database/u);
    expect(() => assertLocalSignInTarget("not a url")).toThrow(/DATABASE_URL/u);
  });

  it("touches only rows that are still restore's placeholder", () => {
    const sql = buildLocalSignInSql([userId], key, { missing: "refuse" });
    expect(sql).toContain(`'${placeholderEmail(userId)}'`);
    expect(sql).toContain(
      "placeholder.raw_user_meta_data->>'rehearsal' = 'true'",
    );
    expect(sql).toContain("is not a copied account in this sandbox");
    expect(sql).toContain("gen_salt(''bf'')");
    expect(sql).toContain('"rehearsal_local_sign_in":true');
    expect(sql).not.toMatch(/insert into auth\.users/u);
    expect(buildLocalSignInSql([], key, { missing: "refuse" })).toBe("");
  });

  it("skips accounts a new baseline no longer has when reapplied after reset", () => {
    const sql = buildLocalSignInSql([userId], key, { missing: "skip" });
    expect(sql).toContain("continue;");
    expect(sql).not.toContain("is not a copied account");
  });

  it("removes the password, identity and sessions only where it added them", () => {
    const sql = buildLocalSignInRemovalSql(userId);
    expect(sql).toContain(
      "raw_user_meta_data->>'rehearsal_local_sign_in' = 'true'",
    );
    expect(sql).toContain("delete from auth.sessions");
    expect(sql).toContain("encrypted_password = null");
    expect(() => buildLocalSignInRemovalSql("x")).toThrow();
  });

  it("remembers chosen accounts in an owner-only file", () => {
    const directory = root();
    expect(readLocalSignInUsers(directory)).toEqual([]);
    writeLocalSignInUsers(directory, [userId]);
    expect(readLocalSignInUsers(directory)).toEqual([userId]);
    if (process.platform !== "win32")
      expect(statSync(join(directory, LOCAL_SIGN_IN_FILE)).mode & 0o077).toBe(
        0,
      );
    writeLocalSignInUsers(directory, []);
    expect(readLocalSignInUsers(directory)).toEqual([]);
  });

  it("refuses a damaged, linked or oversized record", () => {
    const damaged = root();
    mkdirSync(join(damaged, "secrets"));
    writeFileSync(join(damaged, LOCAL_SIGN_IN_FILE), '{"userIds":["nope"]}');
    expect(() => readLocalSignInUsers(damaged)).toThrow(/damaged/u);
    if (process.platform !== "win32") {
      const linked = root();
      mkdirSync(join(linked, "secrets"));
      symlinkSync(
        join(damaged, LOCAL_SIGN_IN_FILE),
        join(linked, LOCAL_SIGN_IN_FILE),
      );
      expect(() => readLocalSignInUsers(linked)).toThrow(/not a link/u);
    }
    expect(() =>
      writeLocalSignInUsers(
        root(),
        Array.from({ length: LOCAL_SIGN_IN_LIMIT + 1 }, () => userId),
      ),
    ).toThrow(/limited to/u);
  });
});

describe("identity sign-in output", () => {
  const remembered = [userId];
  const email = placeholderEmail(userId);

  it("previews with the exact confirmation command and a warning", () => {
    const output = renderLocalSignIn(
      { mode: "preview", userId, email, remembered: [] },
      null,
    );
    expect(output).toContain(`--confirm-sign-in=${userId}`);
    expect(output).toContain("someone else's copied account");
  });

  it("prints the password only in terminal output", () => {
    const data = { mode: "enabled", userId, email, remembered };
    expect(renderLocalSignIn(data, "local-secret")).toContain(
      "Password: local-secret",
    );
    expect(renderLocalSignIn(data, null)).toContain("Run without --json");
    expect(JSON.stringify(data)).not.toContain("local-secret");
    expect(redactDiagnosticValue(data)).toEqual(data);
  });

  it("lists copied accounts and marks the ones that can sign in", () => {
    const data = {
      mode: "list",
      accounts: [
        { userId, signInReady: true },
        { userId: userId.replace(/a$/u, "b"), signInReady: false },
      ],
      moreAccounts: true,
      remembered,
    };
    const output = renderLocalSignIn(data, null);
    expect(output).toContain(`${userId}  (local sign-in on)`);
    expect(output).toContain("More exist");
    expect(redactDiagnosticValue(data)).toEqual(data);
    expect(
      renderLocalSignIn({ mode: "list", accounts: [], remembered: [] }, null),
    ).toContain("no copied accounts");
  });
});

describe("identity sign-in arguments", () => {
  it("parses the user, confirmation and removal flags", () => {
    const { positionals, flags } = parseArguments([
      "identity",
      "sign-in",
      `--user=${userId}`,
      `--confirm-sign-in=${userId}`,
    ]);
    const command = positionals.join(" ");
    expect(command).toBe("identity sign-in");
    expect(flags.signInUser).toBe(userId);
    expect(flags.signInConfirmation).toBe(userId);
    expect(commandMutatesProject({ command, flags })).toBe(true);
  });

  it("holds the project lock, because a terminal confirms while it runs", () => {
    expect(
      commandMutatesProject({
        command: "identity sign-in",
        flags: parseArguments(["identity", "sign-in"]).flags,
      }),
    ).toBe(true);
    const removal = parseArguments([
      "identity",
      "sign-in",
      `--user=${userId}`,
      "--remove",
    ]);
    expect(removal.flags.signInRemove).toBe(true);
  });
});
