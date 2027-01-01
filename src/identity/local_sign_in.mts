/**
 * Local password sign-in for a copied account's placeholder Auth user.
 *
 * Restore creates a placeholder user for every copied account, with no way to sign in.
 * This gives a chosen placeholder a generated password in the disposable local runtime
 * only, and remembers the choice so a reset applies it again.
 */

import { createHmac } from "node:crypto";
import fs from "node:fs";
import { dirname, join } from "node:path";
import pg from "pg";
import { refusedRequest, type RehearsalError } from "../shared/diagnostics.mjs";

export const LOCAL_SIGN_IN_LIMIT = 32;

/** identity sign-in and identity draft need the sandbox that reset creates. */
export const noLocalSandboxRefusal = (): RehearsalError =>
  refusedRequest({
    code: "IDENTITY_SANDBOX_MISSING",
    message:
      "There is no local sandbox yet. Run rehearsal reset, then try again.",
    suggestion:
      "Run rehearsal reset to create the local sandbox from the baseline, then run this command again.",
  });
export const LOCAL_SIGN_IN_FILE = join("secrets", "local-sign-in.json");
export const LOCAL_SIGN_IN_LIST_LIMIT = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const LOOPBACK_HOSTS = ["127.0.0.1", "::1", "[::1]", "localhost"];

export const normalizeLocalSignInUserId = (value: string): string => {
  const userId = value.trim().toLowerCase();
  if (!UUID.test(userId))
    throw new Error(
      "Local sign-in needs the copied account's user ID as a UUID (--user=<uuid>).",
    );
  return userId;
};

/** The email restore gives a copied account's placeholder user. */
export const placeholderEmail = (userId: string): string =>
  `rehearsal-${userId.replaceAll("-", "")}@rehearsal.invalid`;

/** A stable per-project password for one copied account; never stored itself. */
export const deriveLocalSignInPassword = (
  key: string,
  userId: string,
): string =>
  createHmac("sha256", Buffer.from(key, "hex"))
    .update(`rehearsal-local-sign-in:${userId}`)
    .digest("base64url")
    .slice(0, 32);

export const assertLocalSignInTarget = (connectionString: string): void => {
  let hostname: string;
  try {
    hostname = new URL(connectionString).hostname;
  } catch {
    throw new Error(
      "The local runtime environment has no usable DATABASE_URL.",
    );
  }
  if (!LOOPBACK_HOSTS.includes(hostname))
    throw new Error(
      "Local sign-in may target only the local Rehearsal database.",
    );
};

/** The copied accounts this project chose for local sign-in, oldest choice first. */
export const readLocalSignInUsers = (artifactRoot: string): string[] => {
  const path = join(artifactRoot, LOCAL_SIGN_IN_FILE);
  let details: fs.Stats;
  try {
    details = fs.lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  if (details.isSymbolicLink() || !details.isFile())
    throw new Error(
      "The Rehearsal local sign-in record must be a regular file, not a link.",
    );
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(path, "utf8"));
  } catch {
    parsed = null;
  }
  const userIds = (parsed as { userIds?: unknown } | null)?.userIds;
  if (
    !Array.isArray(userIds) ||
    userIds.length > LOCAL_SIGN_IN_LIMIT ||
    !userIds.every((id) => typeof id === "string" && UUID.test(id))
  )
    throw new Error(
      "The Rehearsal local sign-in record is damaged. Remove it and choose the accounts again.",
    );
  return [...new Set(userIds as string[])];
};

export const writeLocalSignInUsers = (
  artifactRoot: string,
  userIds: readonly string[],
): void => {
  if (userIds.length > LOCAL_SIGN_IN_LIMIT)
    throw new Error(
      `Local sign-in is limited to ${LOCAL_SIGN_IN_LIMIT} copied accounts. Remove one first.`,
    );
  const path = join(artifactRoot, LOCAL_SIGN_IN_FILE);
  fs.mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  fs.writeFileSync(
    temporary,
    `${JSON.stringify({ version: 1, userIds }, null, 2)}\n`,
    { mode: 0o600 },
  );
  fs.renameSync(temporary, path);
};

const literal = (value: string): string => `'${value.replaceAll("'", "''")}'`;

const PLACEHOLDER_MATCH = `placeholder.id = account.id
        and placeholder.email = account.email
        and placeholder.raw_user_meta_data->>'rehearsal' = 'true'`;

/**
 * Give each chosen placeholder a confirmed email and a password hashed by the
 * database's own pgcrypto. Only rows that are still the placeholder restore created are
 * touched. After a reset an account may no longer be in the baseline, so `missing`
 * says whether that is an error or is skipped.
 */
export const buildLocalSignInSql = (
  userIds: readonly string[],
  key: string,
  { missing }: { missing: "refuse" | "skip" },
): string => {
  if (userIds.length === 0) return "";
  const rows = userIds
    .map((value) => {
      const userId = normalizeLocalSignInUserId(value);
      return `(${literal(userId)}::uuid, ${literal(placeholderEmail(userId))}, ${literal(deriveLocalSignInPassword(key, userId))})`;
    })
    .join(",\n    ");
  return `do $rehearsal_local_sign_in$
declare
  crypto_schema text;
  account record;
  password_hash text;
begin
  if to_regclass('auth.users') is null or to_regclass('auth.identities') is null then
    raise exception 'Rehearsal local sign-in needs the local Supabase Auth service';
  end if;
  select n.nspname into crypto_schema
  from pg_extension e join pg_namespace n on n.oid = e.extnamespace
  where e.extname = 'pgcrypto';
  if crypto_schema is null then
    raise exception 'Rehearsal local sign-in needs the pgcrypto extension';
  end if;
  for account in
    select * from (values
    ${rows}
    ) as chosen(id, email, password)
  loop
    if not exists (
      select 1 from auth.users placeholder
      where ${PLACEHOLDER_MATCH}
    ) then
      ${
        missing === "refuse"
          ? "raise exception 'Rehearsal local sign-in: % is not a copied account in this sandbox', account.id;"
          : "continue;"
      }
    end if;
    execute format('select %I.crypt($1, %I.gen_salt(''bf''))', crypto_schema, crypto_schema)
      into password_hash using account.password;
    update auth.users placeholder
    set encrypted_password = password_hash,
        email_confirmed_at = coalesce(placeholder.email_confirmed_at, now()),
        raw_user_meta_data = placeholder.raw_user_meta_data
          || '{"rehearsal_local_sign_in":true}'::jsonb,
        updated_at = now()
    where ${PLACEHOLDER_MATCH};
    insert into auth.identities (
      provider_id, user_id, identity_data, provider, last_sign_in_at, created_at,
      updated_at
    )
    select account.id::text, account.id,
      jsonb_build_object('sub', account.id::text, 'email', account.email,
        'email_verified', true, 'phone_verified', false),
      'email', now(), now(), now()
    where not exists (
      select 1 from auth.identities existing
      where existing.user_id = account.id and existing.provider = 'email'
    );
  end loop;
end
$rehearsal_local_sign_in$;
`;
};

/** Take local sign-in away again: no password, no email identity, no open sessions. */
export const buildLocalSignInRemovalSql = (value: string): string => {
  const userId = normalizeLocalSignInUserId(value);
  return `do $rehearsal_local_sign_in$
declare
  account record;
begin
  if to_regclass('auth.users') is null then return; end if;
  select ${literal(userId)}::uuid as id, ${literal(placeholderEmail(userId))} as email
    into account;
  if not exists (
    select 1 from auth.users placeholder
    where ${PLACEHOLDER_MATCH}
      and placeholder.raw_user_meta_data->>'rehearsal_local_sign_in' = 'true'
  ) then
    return;
  end if;
  delete from auth.sessions where user_id = account.id;
  delete from auth.identities where user_id = account.id and provider = 'email';
  update auth.users placeholder
  set encrypted_password = null,
      email_confirmed_at = null,
      raw_user_meta_data = placeholder.raw_user_meta_data - 'rehearsal_local_sign_in',
      updated_at = now()
  where ${PLACEHOLDER_MATCH};
end
$rehearsal_local_sign_in$;
`;
};

export interface CopiedAccount {
  readonly userId: string;
  /** True when this account can sign in locally right now. */
  readonly signInReady: boolean;
}

interface LocalSignInClient {
  connect(): Promise<unknown>;
  query(sql: string): Promise<{ rows: Record<string, unknown>[] }>;
  end(): Promise<unknown>;
}

const withLocalDatabase = async <Result,>(
  connectionString: string,
  task: (client: LocalSignInClient) => Promise<Result>,
): Promise<Result> => {
  assertLocalSignInTarget(connectionString);
  const client = new pg.Client({
    connectionString,
    application_name: "rehearsal-local-sign-in",
  }) as unknown as LocalSignInClient;
  await client.connect();
  try {
    return await task(client);
  } finally {
    await client.end();
  }
};

/** Placeholder users restore created, with whether each can sign in locally. */
export const listCopiedAccounts = (
  connectionString: string,
): Promise<{ accounts: CopiedAccount[]; more: boolean }> =>
  withLocalDatabase(connectionString, async (client) => {
    const available = await client.query(
      "select to_regclass('auth.users') is not null as present",
    );
    if (available.rows[0]?.present !== true)
      throw new Error(
        "Local sign-in needs the local Supabase Auth service; this runtime has none.",
      );
    const result = await client.query(
      `select placeholder.id::text as id,
         (placeholder.encrypted_password is not null
           and placeholder.raw_user_meta_data->>'rehearsal_local_sign_in' = 'true') as ready
       from auth.users placeholder
       where placeholder.raw_user_meta_data->>'rehearsal' = 'true'
         and placeholder.email = 'rehearsal-' || replace(placeholder.id::text, '-', '')
           || '@rehearsal.invalid'
       order by ready desc, placeholder.id
       limit ${LOCAL_SIGN_IN_LIST_LIMIT + 1}`,
    );
    const accounts = result.rows.map((row) => ({
      userId: String(row.id),
      signInReady: row.ready === true,
    }));
    return {
      accounts: accounts.slice(0, LOCAL_SIGN_IN_LIST_LIMIT),
      more: accounts.length > LOCAL_SIGN_IN_LIST_LIMIT,
    };
  });

export const runLocalSignInSql = (
  connectionString: string,
  sql: string,
): Promise<void> =>
  withLocalDatabase(connectionString, async (client) => {
    await client.query(sql);
  });
