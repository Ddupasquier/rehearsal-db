/**
 * Draft one identity-policy entry from the local runtime: the foreign keys that point at
 * the Auth user table, a chosen copied account, and a matcher whose hash is computed
 * from an environment variable so the raw email or subject is never written or printed.
 */

import { createHash } from "node:crypto";
import pg from "pg";
import {
  SUPPORTED_IDENTITY_PROVIDERS,
  type IdentityDatabaseClient,
  type IdentityPolicy,
  type IdentityProvider,
} from "./claims/claim_contract.mjs";
import {
  countIdentityRows,
  discoverPublicAuthReferences,
} from "./claims/claim_identity_lookup.mjs";
import { validateIdentityPolicy } from "./claims/claim_policy.mjs";
import { assertLocalSignInTarget } from "./local_sign_in.mjs";
import { refusedRequest } from "../shared/diagnostics.mjs";

const ENVIRONMENT_KEY = /^[A-Z][A-Z0-9_]*$/u;
const hash = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

export type IdentityDraftMatcherInput =
  | { type: "verified-email"; variable: string; providers: readonly string[] }
  | {
      type: "provider-subject";
      variable: string;
      providers: readonly string[];
    };

const providersFor = (
  input: IdentityDraftMatcherInput,
): readonly IdentityProvider[] => {
  const providers = input.providers.map((value) => value.trim().toLowerCase());
  for (const provider of providers)
    if (!SUPPORTED_IDENTITY_PROVIDERS.includes(provider as IdentityProvider))
      throw new Error(
        `--providers accepts ${SUPPORTED_IDENTITY_PROVIDERS.join(", ")}; ${JSON.stringify(provider)} is not one of them.`,
      );
  if (new Set(providers).size !== providers.length)
    throw new Error("--providers must not repeat a provider.");
  return providers as IdentityProvider[];
};

/**
 * Build the matcher. The variable's value is read, normalized exactly as a claim plan
 * normalizes it, hashed, and dropped.
 */
export const draftIdentityMatcher = (
  input: IdentityDraftMatcherInput,
  environment: Readonly<Record<string, string | undefined>> = process.env,
): Record<string, unknown> => {
  if (!ENVIRONMENT_KEY.test(input.variable))
    throw new Error(
      "The matcher variable must be an environment variable name such as REHEARSAL_OWNER_EMAIL.",
    );
  const raw = environment[input.variable]?.trim();
  if (!raw)
    throw refusedRequest({
      code: "IDENTITY_VARIABLE_UNSET",
      message: `${input.variable} is not set. Export it in this shell so the draft can hash it; the value itself is never written or printed.`,
      suggestion: `Export ${input.variable} in this shell, then run identity draft again.`,
    });
  const providers = providersFor(input);
  if (input.type === "verified-email") {
    if (!raw.includes("@"))
      throw new Error(`${input.variable} does not hold an email address.`);
    return {
      type: "verified-email",
      providers: providers.length > 0 ? providers : ["email"],
      emailEnvironmentVariable: input.variable,
      approvedEmailSha256: hash(raw.toLowerCase()),
    };
  }
  if (providers.length !== 1 || providers[0] === "email")
    throw new Error(
      "A provider subject needs exactly one provider that is not email, for example --providers=github.",
    );
  return {
    type: "provider-subject",
    provider: providers[0],
    subjectEnvironmentVariable: input.variable,
    approvedSubjectSha256: hash(raw),
  };
};

export interface DiscoveredIdentityReference {
  readonly schema: string;
  readonly table: string;
  readonly column: string;
  /** Rows that belong to the chosen copied account. */
  readonly rows: number;
}

/** Add the drafted identity to the existing policy, or start a new one. */
export const mergeIdentityDraft = ({
  existing,
  name,
  placeholderUserId,
  matcher,
  references,
}: {
  existing: unknown;
  name: string;
  placeholderUserId: string;
  matcher: Record<string, unknown>;
  references: readonly DiscoveredIdentityReference[];
}): { policy: Record<string, unknown>; normalized: IdentityPolicy } => {
  const current =
    existing === null || existing === undefined
      ? { identityVersion: 1, identities: [] as unknown[] }
      : (existing as { identityVersion: unknown; identities: unknown[] });
  if (existing !== null && existing !== undefined) {
    const declared = validateIdentityPolicy(existing);
    if (declared.identities.some((identity) => identity.name === name))
      throw refusedRequest({
        code: "IDENTITY_NAME_TAKEN",
        message: `The identity policy already declares ${name}. Choose another name with --identity=<name> or edit that entry.`,
        suggestion: `Choose another name with --identity=<name>, or edit the ${name} entry in the identity policy.`,
      });
  }
  const policy = {
    identityVersion: 1,
    identities: [
      ...current.identities,
      {
        name,
        matcher,
        placeholderUserId,
        references: references.map(({ schema, table, column }) => ({
          schema,
          table,
          column,
          required: false,
          strategy: "transfer",
        })),
      },
    ],
  };
  return { policy, normalized: validateIdentityPolicy(policy) };
};

type IdentityDraftClient = IdentityDatabaseClient & {
  connect(): Promise<unknown>;
  end(): Promise<unknown>;
};

/**
 * Foreign keys to the Auth user table, with the chosen account's row counts. Tests pass
 * `openClient` to answer the queries without a database.
 */
export const discoverIdentityDraft = async (
  connectionString: string,
  placeholderUserId: string,
  openClient: (connectionString: string) => IdentityDraftClient = (value) =>
    new pg.Client({
      connectionString: value,
      application_name: "rehearsal-identity-draft",
    }) as unknown as IdentityDraftClient,
): Promise<DiscoveredIdentityReference[]> => {
  assertLocalSignInTarget(connectionString);
  const client = openClient(connectionString);
  await client.connect();
  try {
    const available = await client.query<{ present: unknown }>(
      "select to_regclass('auth.users') is not null as present",
    );
    if (available.rows[0]?.present !== true)
      throw new Error(
        "An identity policy needs the local Supabase Auth service; this runtime has none.",
      );
    const account = await client.query<{ id: unknown }>(
      "select id from auth.users where id = $1::uuid",
      [placeholderUserId],
    );
    if (account.rows.length === 0)
      throw refusedRequest({
        code: "IDENTITY_USER_NOT_FOUND",
        message: `${placeholderUserId} is not an Auth user in this sandbox. Run rehearsal identity sign-in to list the copied accounts.`,
        suggestion:
          "Run rehearsal identity sign-in to list the copied accounts, then choose one with --user=<user id>.",
      });
    const references = await discoverPublicAuthReferences(client);
    const drafted: DiscoveredIdentityReference[] = [];
    for (const reference of references)
      drafted.push({
        schema: reference.schema,
        table: reference.table,
        column: reference.column,
        rows: await countIdentityRows({
          client,
          reference,
          userId: placeholderUserId,
        }),
      });
    return drafted.sort((left, right) =>
      `${left.schema}.${left.table}.${left.column}`.localeCompare(
        `${right.schema}.${right.table}.${right.column}`,
      ),
    );
  } finally {
    await client.end();
  }
};
