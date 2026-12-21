# Runtime and identity policies

These optional JSON files replace common project-owned Rehearsal adapters. They contain
declarations only: unknown fields, SQL, JavaScript, and unsupported extensions fail.

## Runtime policy

Point `runtimePolicy` in `rehearsal.config.mjs` to a reviewed file:

```json
{
  "policyVersion": 1,
  "prerequisites": {
    "schemas": ["extensions"],
    "extensions": [{ "name": "pgcrypto", "schema": "extensions" }]
  },
  "triggers": [
    {
      "name": "profile_after_auth_insert",
      "table": { "schema": "auth", "name": "users" },
      "timing": "after",
      "events": ["insert"],
      "function": { "schema": "public", "name": "handle_new_user" }
    }
  ],
  "localRows": [
    {
      "table": { "schema": "public", "name": "runtime_settings" },
      "keyColumns": ["name"],
      "values": { "name": "scheduler_enabled", "value": false }
    },
    {
      "table": { "schema": "public", "name": "app_role_assignments" },
      "keyColumns": ["user_id"],
      "values": {
        "user_id": "11111111-1111-4111-8111-111111111111",
        "role": "owner"
      },
      "identityAssociation": {
        "identity": "approved-owner",
        "column": "user_id"
      }
    }
  ],
  "expectations": [
    {
      "table": { "schema": "public", "name": "profiles" },
      "rowLevelSecurity": true,
      "columns": [{ "name": "id", "generated": false, "identity": false }],
      "foreignKeys": [],
      "policies": []
    }
  ]
}
```

Restore order is fixed: Rehearsal creates named schemas and allowlisted extensions
before dependent schema objects, adds declared triggers after their tables and functions
exist, then creates declared test accounts and inserts local-only rows after baseline
data. Application schema remains in
immutable migrations or the verified schema snapshot. Verification checks extensions,
triggers, test accounts, local-only rows, columns, generated/identity behavior, foreign keys, named RLS
policies, RLS state, and unvalidated constraints.

Use `identityAssociation` when a local seed is intentionally transferred by a named
identity policy. Verification accepts the configured placeholder before association and
the exact recorded local identity afterward. Rehearsal stores that mapping only in its
local internal schema; it does not duplicate the old role or weaken the row check.

### Test accounts

Supabase projects can declare made-up accounts, such as an administrator, a member and
a blocked user, that exist in every sandbox. They hold no copied data and need no
provider:

```json
{
  "policyVersion": 1,
  "testAccounts": [
    {
      "name": "qa-admin",
      "userId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "claims": { "app_role": "admin" }
    },
    { "name": "qa-member", "userId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }
  ],
  "localRows": [
    {
      "table": { "schema": "public", "name": "profiles" },
      "keyColumns": ["user_id"],
      "values": {
        "user_id": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        "display_name": "QA member"
      }
    }
  ]
}
```

Each restore and `reset` creates the accounts in local Auth before the local-only rows,
so `localRows` can give an account its profile and role rows by `userId`. An account:

- signs in with the email `<name>@rehearsal.test` and a password. The `.test` domain is
  reserved for testing, so the address can never belong to a real mailbox;
- has a confirmed email and the email provider, like an ordinary password sign-up;
- carries `claims` in its app metadata, where a token hook or policy can read them;
- is marked `rehearsal_test_account` in its user metadata, so it is easy to tell apart
  from a copied account.

Rehearsal generates the passwords. One key is created in `.rehearsal/secrets/` on the
first restore, readable only by you and never committed, and each password is derived
from it. They stay the same across resets and differ between projects and machines.
The ignored runtime environment file receives two variables per account, for example
`REHEARSAL_TEST_ACCOUNT_QA_ADMIN_EMAIL` and `REHEARSAL_TEST_ACCOUNT_QA_ADMIN_PASSWORD`.
Pass them to your application or proof with
[`environmentVariables`](configuration.md#application-proof-and-hands-on-sessions), for
example `"QA_ADMIN_PASSWORD": "primary:REHEARSAL_TEST_ACCOUNT_QA_ADMIN_PASSWORD"`.
[`identity accounts`](commands.md#test-accounts) lists the accounts.

A name is 2 to 40 lowercase letters, digits or hyphens and starts with a letter. Names
and user IDs must be unique, at most 32 accounts are accepted, and `claims` cannot set
`provider` or `providers`. A restore stops if a user ID or email already belongs to
another local user, including a copied account. Verification checks that every declared
account still exists with its email, password and claims. Test accounts need the
Supabase runtime's Auth service and the `pgcrypto` extension, which Supabase installs by
default; plain PostgreSQL refuses the declaration.

### Explicit Data API grants

Supabase's [official announcement](https://supabase.com/changelog/45329-breaking-change-tables-not-exposed-to-data-and-graphql-api-automatically)
sets October 30, 2026 for changing existing projects to opt-in exposure of new
`public` tables. Existing table grants remain; this is not evidence that a particular
project's setting has already changed. Direct PostgreSQL access is a separate contract.

[Grants and RLS](https://supabase.com/docs/guides/api/securing-your-api) answer different
questions: a grant allows an API role to reach an object; an RLS policy decides which
rows that role can use. Passing an administrator SQL query or finding an RLS policy
does not prove that an application's Data API request will work safely.

For every new or recreated API table:

1. Review the exposed schemas and the exact operations needed by `anon`,
   `authenticated`, and `service_role`. An internal table does not need API access.
2. Put explicit, least-privilege grants and RLS in that table's new migration. Remove
   unwanted inherited defaults for the new object; do not blindly grant anonymous CRUD.
   Check its sequences and callable functions separately, including `PUBLIC EXECUTE`.
3. Preserve already-applied migration files. Correct historical objects through a
   separately reviewed forward migration, not by rewriting the baseline's prefix.
4. Test an empty setup and the disposable restore/reset/replay path with both permissive
   and revoked automatic defaults. A schema dump alone is not proof of effective ACLs:
   [Supabase's dump guidance](https://supabase.com/docs/reference/cli/supabase-db-dump#supabase-db-dump)
   warns that target default privileges can broaden restored access.
5. Independently check SQL grants, RLS and actual allowed/denied Data API requests with
   the application's roles. A successful `service_role` request does not prove ordinary
   authenticated access, and an empty RLS-filtered response is not a grant refusal.

For example, a **new read-only authenticated API table**, created by its migration owner,
can deliberately declare its own boundary:

```sql
create table public.api_notes (
  id bigint generated by default as identity primary key,
  owner_id uuid not null,
  body text not null
);
alter table public.api_notes enable row level security;
revoke all on table public.api_notes from public, anon, authenticated, service_role;
revoke all on sequence public.api_notes_id_seq from public, anon, authenticated, service_role;
grant select on table public.api_notes to authenticated;
create policy read_own_notes on public.api_notes
  for select to authenticated using ((select auth.uid()) = owner_id);
```

This example deliberately permits no client inserts, sequence use or service-role
access. Choose a different reviewed boundary when the application needs those operations.
Apply such SQL only through your own authorized migration process; Rehearsal does not
change hosted grants or RLS on your behalf.

### Read-only privilege expectations (core 1.1.0 and newer)

Core 1.1.0 adds the following optional declaration. Earlier releases, including
1.0.2, do not accept `privileges`; install a published release containing this contract
before adding it. A project-owned application proof remains necessary for API/RLS behavior.

Add `privileges` to the same runtime-policy JSON to check required and forbidden
**effective** privileges after restore and migration. These checks issue no `GRANT`,
`REVOKE`, role switch or permission repair. They do not infer grants from RLS.

```json
{
  "policyVersion": 1,
  "privileges": [
    {
      "kind": "schema",
      "schema": "public",
      "role": "authenticated",
      "required": ["USAGE"],
      "forbidden": ["CREATE"]
    },
    {
      "kind": "table",
      "schema": "public",
      "name": "api_notes",
      "role": "authenticated",
      "required": ["SELECT"],
      "forbidden": [
        "INSERT",
        "UPDATE",
        "DELETE",
        "TRUNCATE",
        "REFERENCES",
        "TRIGGER",
        "MAINTAIN"
      ]
    },
    {
      "kind": "table",
      "schema": "public",
      "name": "api_notes",
      "role": "anon",
      "forbidden": [
        "SELECT",
        "INSERT",
        "UPDATE",
        "DELETE",
        "TRUNCATE",
        "REFERENCES",
        "TRIGGER",
        "MAINTAIN"
      ]
    }
  ]
}
```

Existing policy fields and structural/RLS expectations remain independent and compatible.
Omitting `privileges` preserves the previous behavior; an empty array adds no checks.
Each nonempty declaration needs at least one required or forbidden privilege. Omitted
lists mean empty, but explicit `null`, overlapping lists, unknown fields and unsupported
identifiers or privileges are rejected. At most 1,024 declarations are accepted.

| Kind       | Object fields                     | Accepted privileges                                                                     |
| ---------- | --------------------------------- | --------------------------------------------------------------------------------------- |
| `schema`   | `schema`; no `name`               | `USAGE`, `CREATE`                                                                       |
| `table`    | `schema`, `name`                  | `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `REFERENCES`, `TRIGGER`, `MAINTAIN` |
| `sequence` | `schema`, `name`                  | `USAGE`, `SELECT`, `UPDATE`                                                             |
| `function` | `schema`, `name`, `argumentTypes` | `EXECUTE`                                                                               |

Use exact uppercase privilege names and reviewed existing role/object names. Roles must
exist in `pg_roles`; declare an actual application role to check access inherited from
`PUBLIC`, not a standalone `PUBLIC` pseudo-role. Function checks cover ordinary functions,
not procedures, aggregates or window routines. A function declaration must include its
exact input types (including `INOUT`, excluding output-only arguments) as structured
catalog names, for example
`"argumentTypes": [{ "schema": "pg_catalog", "name": "uuid" }]`; `[]` selects a
zero-argument function. At most 32 arguments are supported. SQL signature strings and
non-`pg_catalog` argument types are not accepted; use a project-owned proof for unsupported
signatures rather than changing a function to fit the check.

Effective checks include inherited role permissions and grants through `PUBLIC`.
Required table access means a full-table privilege. Forbidden `SELECT`, `INSERT`,
`UPDATE` and `REFERENCES` also detect a privilege granted on only one column.
`MAINTAIN` is checked on PostgreSQL 17 and newer; below 17 it is unavailable, so a required
check fails and a forbidden check passes. Missing roles, objects, types or exact function
signatures fail rather than being interpreted as a successful denial.

These declarations do not inventory undeclared objects, prove RLS expressions or grant
options, change Data API exposure settings, or make a live HTTP request. Keep your
application's positive and negative API proof alongside them, including fresh setup and
replay coverage. A failed check needs a fresh reviewed migration; it is never an
automatic privilege escalation or a reason to use hosted administrator credentials.

## Identity policy

The identity policy links one verified local Supabase identity to a copied pseudonymous
graph without an application callback patch. `identity draft` writes a first version
from the local sandbox for you to review; see
[Draft the identity policy](commands.md#draft-the-identity-policy). The complete shape:

```json
{
  "identityVersion": 1,
  "identities": [
    {
      "name": "approved-owner",
      "matcher": {
        "type": "verified-email",
        "providers": ["google"],
        "emailEnvironmentVariable": "REHEARSAL_APPROVED_OWNER_EMAIL",
        "approvedEmailSha256": "<sha256 of the lowercase approved email>"
      },
      "placeholderUserId": "11111111-1111-4111-8111-111111111111",
      "references": [
        {
          "schema": "public",
          "table": "profiles",
          "column": "user_id",
          "required": true
        },
        {
          "schema": "public",
          "table": "app_role_assignments",
          "column": "user_id",
          "required": true
        },
        {
          "schema": "public",
          "table": "review_events",
          "column": "reviewed_by",
          "required": true,
          "strategy": "preserve-audit"
        }
      ],
      "jsonReferences": [
        {
          "schema": "public",
          "table": "events",
          "column": "payload",
          "path": ["actor_id"]
        }
      ],
      "signupDefaults": [
        {
          "table": { "schema": "public", "table": "profiles" },
          "identityColumn": "user_id",
          "ignoredColumns": ["created_at", "updated_at"],
          "values": {
            "display_name": {
              "kind": "pattern",
              "pattern": "^User[0-9]{14}$"
            },
            "avatar_path": null
          }
        }
      ],
      "pathReferences": [
        {
          "schema": "public",
          "table": "profiles",
          "column": "avatar_path",
          "valueType": "text"
        }
      ],
      "assets": [
        {
          "bucket": "avatars",
          "prefix": "11111111-1111-4111-8111-111111111111/",
          "rewritePath": true
        }
      ],
      "claims": { "rehearsal_owner": true },
      "tokenHook": {
        "function": {
          "schema": "public",
          "name": "custom_access_token_hook"
        },
        "expectedClaims": { "app_role": "developer" }
      }
    }
  ]
}
```

Authentication has three separate parts:

1. `config.supabase.authentication` can enable a Google or GitHub connection in local
   Supabase and reads its credentials from the ignored owner-only environment file.
   Existing projects may still own that local provider TOML manually. Email sign-in does
   not use an OAuth credential declaration.
2. The application completes the ordinary sign-in and receives a normal Supabase
   session. Rehearsal does not intercept the callback.
3. The identity policy matches that verified local identity and transfers only the
   reviewed copied-account graph.

The email stays in an environment variable; only its reviewed hash is committed. The
guided command keeps the app available for ordinary sign-in, detects the reviewed local
Auth match, presents a redacted preview, and supplies the exact plan fingerprint
internally after one confirmation:

```bash
npx @rehearsal-db/core identity connect
```

It never intercepts provider credentials or reads browser state. After connection it
reopens the app; sign out and sign in once to receive fresh claims. Scripts may retain
the explicit plan and claim sequence:

```bash
npx @rehearsal-db/core identity plan --identity=approved-owner
npx @rehearsal-db/core identity claim --identity=approved-owner \
  --confirm-identity=<full-sha256>
```

Rehearsal requires exactly one verified matching local provider identity. Every
`required` reference must exist after transfer. Declare application role tables as
references; `claims` alone is not a replacement for a database-backed token hook.

### Supported identity matchers

Rehearsal currently supports the Supabase provider values `email`, `google`, and
`github`. Other provider names fail closed until their Auth representation has package
coverage. Two matcher types are supported:

- `verified-email` accepts one or more supported providers. It lowercases the email from
  the named environment variable and compares its SHA-256 receipt before querying Auth.
- `provider-subject` accepts one OAuth provider (`google` or `github`). It compares the
  reviewed SHA-256 to Supabase's stable provider ID/subject without placing the raw
  subject in the policy, baseline, command output, SQL parameters, or receipt.

Google by verified email:

```json
"matcher": {
  "type": "verified-email",
  "providers": ["google"],
  "emailEnvironmentVariable": "REHEARSAL_APPROVED_OWNER_EMAIL",
  "approvedEmailSha256": "<sha256 of the lowercase email>"
}
```

Supabase email/password or magic-link sign-in uses the same matcher with
`"providers": ["email"]`. An account intentionally allowed to use either ordinary
email or Google can declare `"providers": ["email", "google"]`; the claim still refuses
zero or multiple matching identities.

GitHub by stable provider subject:

```json
"matcher": {
  "type": "provider-subject",
  "provider": "github",
  "subjectEnvironmentVariable": "REHEARSAL_APPROVED_OWNER_SUBJECT",
  "approvedSubjectSha256": "<sha256 of the exact GitHub subject>"
}
```

Set the raw value only in the local shell or an ignored environment file. Existing
policies using the older top-level `provider`, `emailEnvironmentVariable`, and
`approvedEmailSha256` fields remain accepted as a single-provider verified-email
matcher. New policies should use the explicit `matcher` object.

References use `"strategy": "transfer"` by default. Use `"preserve-audit"` only for
immutable historical authorship, such as a completed review. Rehearsal leaves that row
and its synthetic Auth actor unchanged, but still transfers the active profile, roles,
and other declared data. Undeclared references still stop the claim.

`signupDefaults` resolves a copied-profile collision only when the local row's complete
non-ignored shape matches. List every remaining column. Use ignored columns only for
server-managed values such as timestamps. An edited value, extra column, ambiguous row,
or unrelated local application data rolls back the entire claim.

`rewritePath` copies approved Storage objects through the local Supabase Storage API,
verifies the destination bytes, updates the declared database paths, and then removes
the old objects. A database failure removes the new copies and leaves the originals
usable. Restored objects may begin with either the placeholder owner or no owner;
another owner is refused. `pathReferences` updates matching text or JSONB pointers. A
configured `tokenHook` must return the declared claim subset before commit. The browser must then
refresh its session or sign in again because Rehearsal cannot rewrite an issued JWT.
Run `rehearsal open` again for that fresh-session check; runtime data is preserved.

After a claim, sign out and sign in again (or otherwise force a full token refresh) before
judging application roles. This preserves normal RLS, account blocks, role checks, and
MFA; identity association is not an authentication bypass.

The transaction does not import production passwords, sessions, refresh tokens,
cookies, MFA secrets, or provider credentials. Local MFA and authorization rules remain
real.

A synthetic test can prove the plumbing and refusal controls. Claim that Google account
selection or callback behavior works only after directly observing that real flow.
