/** Declared made-up local Supabase Auth accounts: validation, passwords and SQL. */

import { createHmac, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import { dirname, join } from "node:path";

const ACCOUNT_NAME = /^[a-z][a-z0-9-]{1,39}$/u;
const UUID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu;
const KEY = /^[a-f0-9]{64}$/u;
/** Auth writes these two keys itself; a declared claim must not replace them. */
const RESERVED_CLAIMS = new Set(["provider", "providers"]);

export const TEST_ACCOUNT_LIMIT = 32;
export const TEST_ACCOUNT_CLAIM_BYTES = 4_096;
/** `.test` is reserved for testing, so no declared account has a real mailbox. */
export const TEST_ACCOUNT_EMAIL_DOMAIN = "rehearsal.test";
export const TEST_ACCOUNT_KEY_FILE = join("secrets", "test-accounts.key");

export interface RuntimeTestAccount {
  readonly name: string;
  readonly userId: string;
  readonly claims: Readonly<Record<string, unknown>>;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;

export const testAccountEmail = (name: string): string =>
  `${name}@${TEST_ACCOUNT_EMAIL_DOMAIN}`;

export const testAccountEnvironmentNames = (
  name: string,
): Readonly<{ email: string; password: string }> => {
  const stem = `REHEARSAL_TEST_ACCOUNT_${name.replaceAll("-", "_").toUpperCase()}`;
  return Object.freeze({
    email: `${stem}_EMAIL`,
    password: `${stem}_PASSWORD`,
  });
};

export const validateRuntimeTestAccounts = (
  input: unknown,
): readonly RuntimeTestAccount[] => {
  const label = "runtimePolicy.testAccounts";
  if (!Array.isArray(input)) throw new Error(`${label} must be an array.`);
  if (input.length > TEST_ACCOUNT_LIMIT)
    throw new Error(`${label} accepts at most ${TEST_ACCOUNT_LIMIT} accounts.`);
  const names = new Set<string>();
  const userIds = new Set<string>();
  return Object.freeze(
    input.map((entry, index) => {
      const entryLabel = `${label}[${index}]`;
      if (!isPlainObject(entry))
        throw new Error(`${entryLabel} must be an object.`);
      for (const key of Object.keys(entry))
        if (!["name", "userId", "claims"].includes(key))
          throw new Error(`${entryLabel}.${key} is unknown.`);
      const { name, userId } = entry;
      if (typeof name !== "string" || !ACCOUNT_NAME.test(name))
        throw new Error(
          `${entryLabel}.name must be 2 to 40 lowercase letters, digits or hyphens and start with a letter.`,
        );
      if (names.has(name))
        throw new Error(`${entryLabel}.name repeats another test account.`);
      names.add(name);
      if (typeof userId !== "string" || !UUID.test(userId))
        throw new Error(`${entryLabel}.userId must be a UUID.`);
      const normalizedUserId = userId.toLowerCase();
      if (userIds.has(normalizedUserId))
        throw new Error(`${entryLabel}.userId repeats another test account.`);
      userIds.add(normalizedUserId);
      const claims = entry.claims ?? {};
      if (!isPlainObject(claims))
        throw new Error(`${entryLabel}.claims must be an object.`);
      for (const key of Object.keys(claims))
        if (RESERVED_CLAIMS.has(key))
          throw new Error(
            `${entryLabel}.claims.${key} is written by local Auth and cannot be declared.`,
          );
      let encoded: string;
      try {
        encoded = JSON.stringify(claims);
      } catch {
        throw new Error(`${entryLabel}.claims must be plain JSON.`);
      }
      if (Buffer.byteLength(encoded, "utf8") > TEST_ACCOUNT_CLAIM_BYTES)
        throw new Error(
          `${entryLabel}.claims exceeds ${TEST_ACCOUNT_CLAIM_BYTES} bytes.`,
        );
      return Object.freeze({
        name,
        userId: normalizedUserId,
        claims: Object.freeze(JSON.parse(encoded) as Record<string, unknown>),
      });
    }),
  );
};

/**
 * Read the project's test-account key, creating it on first use. The key stays in the
 * ignored artifact directory, so passwords survive a reset without being committed.
 */
export const readOrCreateTestAccountKey = (artifactRoot: string): string => {
  const path = join(artifactRoot, TEST_ACCOUNT_KEY_FILE);
  const existing = readTestAccountKey(artifactRoot);
  if (existing) return existing;
  fs.mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const key = randomBytes(32).toString("hex");
  try {
    fs.writeFileSync(path, `${key}\n`, { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const raced = readTestAccountKey(artifactRoot);
    if (raced) return raced;
    throw error;
  }
  return key;
};

/** The key if this project already has one; null before the first restore. */
export const readTestAccountKey = (artifactRoot: string): string | null => {
  const path = join(artifactRoot, TEST_ACCOUNT_KEY_FILE);
  let details: fs.Stats;
  try {
    details = fs.lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (details.isSymbolicLink() || !details.isFile())
    throw new Error(
      "The Rehearsal test-account key must be a regular file, not a link.",
    );
  if (process.platform !== "win32" && (details.mode & 0o077) !== 0)
    throw new Error(
      "The Rehearsal test-account key must be readable only by its owner (chmod 600).",
    );
  const key = fs.readFileSync(path, "utf8").trim();
  if (!KEY.test(key))
    throw new Error(
      "The Rehearsal test-account key is damaged. Remove it and reset to create new passwords.",
    );
  return key;
};

/** A stable per-project password: 32 URL-safe characters, never stored itself. */
export const deriveTestAccountPassword = (key: string, name: string): string =>
  createHmac("sha256", Buffer.from(key, "hex"))
    .update(`rehearsal-test-account:${name}`)
    .digest("base64url")
    .slice(0, 32);

export const testAccountEnvironment = (
  accounts: readonly RuntimeTestAccount[],
  key: string,
): Readonly<Record<string, string>> => {
  const variables: Record<string, string> = {};
  for (const account of accounts) {
    const names = testAccountEnvironmentNames(account.name);
    variables[names.email] = testAccountEmail(account.name);
    variables[names.password] = deriveTestAccountPassword(key, account.name);
  }
  return Object.freeze(variables);
};

const literal = (value: string): string => `'${value.replaceAll("'", "''")}'`;

/**
 * Create each declared account in local Auth with a confirmed email and a password
 * hashed by the database's own pgcrypto. Runs before local-only rows, so those rows can
 * reference an account's user ID.
 */
export const buildTestAccountSql = (
  accounts: readonly RuntimeTestAccount[],
  key: string,
): string => {
  if (accounts.length === 0) return "";
  const rows = accounts
    .map((account) => {
      const email = testAccountEmail(account.name);
      const appMetadata = JSON.stringify({
        ...account.claims,
        provider: "email",
        providers: ["email"],
      });
      const userMetadata = JSON.stringify({
        rehearsal: true,
        rehearsal_test_account: account.name,
      });
      return `(${literal(account.userId)}::uuid, ${literal(email)}, ${literal(deriveTestAccountPassword(key, account.name))}, ${literal(appMetadata)}::jsonb, ${literal(userMetadata)}::jsonb)`;
    })
    .join(",\n    ");
  return `do $rehearsal_test_accounts$
declare
  crypto_schema text;
  account record;
  password_hash text;
begin
  if to_regclass('auth.users') is null or to_regclass('auth.identities') is null then
    raise exception 'Rehearsal test accounts need the local Supabase Auth service';
  end if;
  select n.nspname into crypto_schema
  from pg_extension e join pg_namespace n on n.oid = e.extnamespace
  where e.extname = 'pgcrypto';
  if crypto_schema is null then
    raise exception 'Rehearsal test accounts need the pgcrypto extension';
  end if;
  for account in
    select * from (values
    ${rows}
    ) as declared(id, email, password, app_metadata, user_metadata)
  loop
    if exists (
      select 1 from auth.users existing
      where existing.id = account.id or lower(existing.email) = account.email
    ) then
      raise exception 'Rehearsal test account % collides with an existing local user', account.email;
    end if;
    execute format('select %I.crypt($1, %I.gen_salt(''bf''))', crypto_schema, crypto_schema)
      into password_hash using account.password;
    insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      confirmation_token, recovery_token, email_change_token_new, email_change,
      email_change_token_current, phone_change, phone_change_token,
      reauthentication_token, raw_app_meta_data, raw_user_meta_data, is_sso_user,
      is_anonymous, created_at, updated_at
    ) values (
      '00000000-0000-0000-0000-000000000000'::uuid, account.id, 'authenticated',
      'authenticated', account.email, password_hash, now(), '', '', '', '', '', '', '',
      '', account.app_metadata, account.user_metadata, false, false, now(), now()
    );
    insert into auth.identities (
      provider_id, user_id, identity_data, provider, last_sign_in_at, created_at,
      updated_at
    ) values (
      account.id::text, account.id,
      jsonb_build_object('sub', account.id::text, 'email', account.email,
        'email_verified', true, 'phone_verified', false),
      'email', now(), now(), now()
    );
  end loop;
end
$rehearsal_test_accounts$;
`;
};

/** PL/pgSQL statements for the runtime verification block. */
export const buildTestAccountVerificationChecks = (
  accounts: readonly RuntimeTestAccount[],
): string[] =>
  accounts.map(
    (account) => `if not exists (
      select 1 from auth.users account
      where account.id = ${literal(account.userId)}::uuid
        and account.email = ${literal(testAccountEmail(account.name))}
        and account.email_confirmed_at is not null
        and account.encrypted_password is not null
        and account.raw_user_meta_data->>'rehearsal_test_account' = ${literal(account.name)}
        and account.raw_app_meta_data @> ${literal(JSON.stringify(account.claims))}::jsonb
    ) then raise exception ${literal(`Rehearsal test account ${account.name} is missing or was changed`)}; end if;`,
  );
