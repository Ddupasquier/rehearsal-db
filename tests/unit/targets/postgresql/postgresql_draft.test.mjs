import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { drizzleTool } from "../../../helpers/drizzle_fixture.mjs";
import {
  buildPostgresqlDraftCountSql,
  buildPostgresqlDraftInsertSql,
  buildPostgresqlDraftRecordsSql,
  checkAllowedValues,
  parsePostgresqlDraftSchema,
  postgresqlInsertionOrder,
  postgresqlValueLiteral,
  withSeededRows,
} from "../../../../dist/src/targets/postgresql/postgresql_draft_rows.mjs";

const database = vi.hoisted(() => ({
  calls: 0,
  supabaseCalls: 0,
  result: null,
  ledger: null,
  migrations: null,
}));
vi.mock(
  "../../../../dist/src/targets/postgresql/postgresql_draft_database.mjs",
  () => ({
    draftPostgresqlDatabase: async ({ migrations }) => {
      database.calls += 1;
      database.migrations = migrations;
      return database.result;
    },
  }),
);
vi.mock(
  "../../../../dist/src/targets/supabase/supabase_draft_database.mjs",
  () => ({
    draftSupabaseDatabase: async () => {
      database.supabaseCalls += 1;
      return { ...database.result, ledger: database.ledger };
    },
  }),
);
const { loadRehearsalConfig } =
  await import("../../../../dist/src/project/configuration.mjs");
const { draftPostgresqlBaseline } =
  await import("../../../../dist/src/baseline/producers/postgresql_draft.mjs");
const { renderBaselineDraft } =
  await import("../../../../dist/src/cli/presentation/baseline_draft_rendering.mjs");
const { draftableMigrations, isDraftable } =
  await import("../../../../dist/src/baseline/producers/draft_choices.mjs");
const { validateRuntimeSanitizationPolicy } =
  await import("../../../../dist/src/baseline/sanitization_policy.mjs");
const { parseDrizzleMigrationIdentity } =
  await import("../../../../dist/src/runtime/migrations/migration_identity.mjs");
const { readPrismaMigrationInventory, verifyPrismaMigrationLedger } =
  await import("../../../../dist/src/runtime/migrations/native/prisma/prisma_history.mjs");
const { readDrizzleMigrationInventory, verifyDrizzleMigrationLedger } =
  await import("../../../../dist/src/runtime/migrations/native/drizzle/drizzle_history.mjs");

const column = (name, type, base, category, options = {}) => ({
  name,
  type,
  base,
  category,
  nullable: true,
  hasDefault: false,
  identity: "",
  generated: false,
  maxLength: null,
  enumValues: [],
  ...options,
});
const table = (name, columns, options = {}) => ({
  schema: "public",
  name,
  seededRows: 0,
  columns,
  primaryKey: [],
  foreignKeys: [],
  checks: [],
  ...options,
});

const customers = table(
  "customers",
  [
    column("id", "bigint", "int8", "N", { identity: "a", nullable: false }),
    column("email", "character varying(12)", "varchar", "S", {
      nullable: false,
      maxLength: 12,
    }),
    column("tier", "text", "text", "S", { nullable: false }),
    column("total_cents", "bigint", "int8", "N", { generated: true }),
    column("created_at", "timestamp with time zone", "timestamptz", "D", {
      nullable: false,
      hasDefault: true,
    }),
  ],
  {
    primaryKey: ["id"],
    checks: ["CHECK ((tier = ANY (ARRAY['free'::text, 'it''s pro'::text])))"],
  },
);
const invoices = table(
  "invoices",
  [
    column("id", "integer", "int4", "N", { nullable: false, hasDefault: true }),
    column("customer_id", "bigint", "int8", "N", { nullable: false }),
    column("status", "billing.invoice_status", "invoice_status", "E", {
      nullable: false,
      enumValues: ["open", "paid"],
    }),
    column("note", "text", "text", "S"),
  ],
  {
    schema: "billing",
    primaryKey: ["id"],
    foreignKeys: [
      {
        columns: ["customer_id"],
        refSchema: "public",
        refTable: "customers",
        refColumns: ["id"],
      },
    ],
  },
);
const countries = table(
  "countries",
  [column("code", "character(2)", "bpchar", "S", { nullable: false })],
  { primaryKey: ["code"], seededRows: 2 },
);

describe("PostgreSQL draft rows", () => {
  it("parses only the expected schema description", () => {
    const parsed = parsePostgresqlDraftSchema(
      JSON.stringify([{ ...customers, seededRows: undefined }]),
    );
    expect(parsed[0].seededRows).toBe(0);
    expect(parsed[0].columns[0]).toEqual(customers.columns[0]);
    for (const bad of [
      "not json",
      "{}",
      JSON.stringify([{ ...customers, columns: [{ name: 1 }] }]),
      JSON.stringify([
        {
          ...invoices,
          foreignKeys: [{ ...invoices.foreignKeys[0], refColumns: [] }],
        },
      ]),
      JSON.stringify([
        { ...customers, columns: [{ ...customers.columns[0], identity: "x" }] },
      ]),
    ])
      expect(() => parsePostgresqlDraftSchema(bad)).toThrow("unexpected form");
  });

  it("counts seeded rows in one bounded VALUES query", () => {
    const sql = buildPostgresqlDraftCountSql([customers, invoices]);
    expect(sql).toContain(
      '(0, (select count(*) from (select 1 from "public"."customers" limit 10001) limited))',
    );
    expect(sql).toContain('"billing"."invoices"');
    expect(sql).not.toContain("json_build_array");
    expect(
      withSeededRows([customers, invoices], "[0, 4]").map(
        (entry) => entry.seededRows,
      ),
    ).toEqual([0, 4]);
    expect(() => withSeededRows([customers], "[0, 4]")).toThrow();
    expect(() => withSeededRows([customers], "[-1]")).toThrow();
  });

  it("reads allowed values from single-column CHECK constraints", () => {
    expect(checkAllowedValues(customers.checks, "tier")).toEqual([
      "free",
      "it's pro",
    ]);
    expect(
      checkAllowedValues(
        [
          "CHECK (((status)::text = ANY ((ARRAY['a'::character varying, 'b'::character varying])::text[])))",
        ],
        "status",
      ),
    ).toEqual(["a", "b"]);
    expect(
      checkAllowedValues(["CHECK ((kind = 'only'::text))"], "kind"),
    ).toEqual(["only"]);
    expect(
      checkAllowedValues(["CHECK ((total >= (0)::numeric))"], "total"),
    ).toEqual([]);
    expect(checkAllowedValues(customers.checks, "other")).toEqual([]);
  });

  it("casts each value to its column type and fits declared lengths", () => {
    const value = (entry, row = 1, owner = customers) =>
      postgresqlValueLiteral(owner, entry, row);
    expect(value(customers.columns[1], 1)).toBe(
      "'user1@examp1'::character varying(12)",
    );
    expect(
      value(column("code", "character(2)", "bpchar", "S", { maxLength: 2 }), 3),
    ).toBe("'c3'::character(2)");
    expect(value(customers.columns[2], 2)).toBe("'it''s pro'::text");
    expect(value(invoices.columns[2], 3, invoices)).toBe(
      "'open'::billing.invoice_status",
    );
    expect(value(column("ok", "boolean", "bool", "B"), 1)).toBe(
      "'true'::boolean",
    );
    expect(value(column("ref", "uuid", "uuid", "U"), 2)).toBe(
      "'00000000-0000-4000-8000-000000000002'::uuid",
    );
    expect(value(column("tags", "text[]", "_text", "A"), 1)).toBe(
      "'{}'::text[]",
    );
    expect(value(column("doc", "jsonb", "jsonb", "U"), 1)).toBe(
      `'{"synthetic":1}'::jsonb`,
    );
    expect(value(column("shape", "point", "point", "G"), 1)).toBeNull();
  });

  it("orders parents first and tolerates cycles", () => {
    const loopA = table("a", [], {
      foreignKeys: [
        {
          columns: ["b_id"],
          refSchema: "public",
          refTable: "b",
          refColumns: ["id"],
        },
      ],
    });
    const loopB = table("b", [], {
      foreignKeys: [
        {
          columns: ["a_id"],
          refSchema: "public",
          refTable: "a",
          refColumns: ["id"],
        },
      ],
    });
    expect(
      postgresqlInsertionOrder([invoices, customers]).map(
        (entry) => entry.name,
      ),
    ).toEqual(["customers", "invoices"]);
    expect(postgresqlInsertionOrder([loopA, loopB])).toHaveLength(2);
  });

  it("inserts rows for unseeded tables only, with a required-columns fallback", () => {
    const sql = buildPostgresqlDraftInsertSql([invoices, customers, countries]);
    const blocks = sql
      .split("end $rehearsal_draft$;")
      .filter((block) => block.trim());
    expect(blocks).toHaveLength(6);
    expect(sql).not.toContain('"countries"');
    expect(sql.indexOf('"public"."customers"')).toBeLessThan(
      sql.indexOf('"billing"."invoices"'),
    );
    const customerInsert = sql.match(
      /insert into "public"\."customers" \(([^)]*)\)/u,
    )[1];
    // Identity, generated and defaulted columns are left to PostgreSQL.
    expect(customerInsert).toBe('"email", "tier"');
    expect(sql).toContain(
      'left join lateral (select "id" from (select "id", row_number() over (order by "id") as rehearsal_row, count(*) over () as rehearsal_rows from "public"."customers" where "id" is not null) candidates where rehearsal_row = (2 % rehearsal_rows) + 1) parent_0 on true',
    );
    // The fallback drops only the nullable note.
    expect(sql).toContain(
      'insert into "billing"."invoices" ("customer_id", "status") select parent_0."id", ',
    );
    expect(sql).toContain("exception when others then null;");
    expect(
      buildPostgresqlDraftInsertSql([
        table("defaults", [
          column("id", "integer", "int4", "N", { hasDefault: true }),
        ]),
      ]),
    ).toContain('insert into "public"."defaults" default values;');
  });

  it("reads records back as NDJSON built by PostgreSQL", () => {
    const sql = buildPostgresqlDraftRecordsSql([
      customers,
      invoices,
      table("plain", []),
    ]);
    expect(sql).toContain(
      `select json_build_object('table', 'customers', 'row', to_jsonb(source) - array['total_cents']::text[])::text from (select * from "public"."customers" order by "id" limit 10000) source;`,
    );
    expect(sql).toContain(
      `'schema', 'billing', 'table', 'invoices', 'row', to_jsonb(source))`,
    );
    expect(sql).toContain(
      'from (select * from "public"."plain" limit 10000) source;',
    );
  });
});

const roots = [];
afterEach(async () => {
  database.calls = 0;
  database.supabaseCalls = 0;
  database.result = null;
  database.ledger = null;
  database.migrations = null;
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

const MIGRATIONS = {
  "20260101000000_create_customers.sql":
    "create table public.customers (id bigint generated always as identity primary key);\n",
  "20260102000000_create_invoices.sql":
    "create schema billing;\ncreate table billing.invoices (id serial primary key);\n",
  "20260103000000_add_notes.sql":
    "alter table billing.invoices add column note text;\n",
};
const PRISMA_TOOL = {
  kind: "prisma",
  version: "7.10.1",
  packageDirectory: "node_modules/prisma",
};
// Prisma Migrate keeps each migration in a <version>_<name> folder beside its lock.
const PRISMA_FILES = {
  "migration_lock.toml":
    '# Please do not edit this file manually\nprovider = "postgresql"\n',
  ...Object.fromEntries(
    Object.entries(MIGRATIONS).map(([name, sql]) => [
      `${name.slice(0, -".sql".length)}/migration.sql`,
      sql,
    ]),
  ),
};
// Drizzle names its SQL files by journal tag; the journal holds their order and time.
const DRIZZLE_TAGS = [
  "0000_create_customers",
  "0001_create_invoices",
  "0002_add_notes",
];
const DRIZZLE_FILES = {
  "meta/_journal.json": JSON.stringify({
    version: "7",
    dialect: "postgresql",
    entries: DRIZZLE_TAGS.map((tag, idx) => ({
      idx,
      version: "7",
      when: 1720000000000 + idx * 1000,
      tag,
      breakpoints: true,
    })),
  }),
  ...Object.fromEntries(
    DRIZZLE_TAGS.map((tag, index) => [
      `${tag}.sql`,
      Object.values(MIGRATIONS)[index],
    ]),
  ),
};
const project = async ({
  policy,
  migrationTool,
  migrationDirectory = "database/migrations",
  files = MIGRATIONS,
} = {}) => {
  const root = await mkdtemp(join(tmpdir(), "postgresql-draft-"));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    const path = join(root, migrationDirectory, name);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, text);
  }
  await writeFile(
    join(root, "rehearsal.config.mjs"),
    `export default {schemaVersion:1,project:{name:'pg-draft'},postgresql:{migrationDirectory:'${migrationDirectory}',runtimeWorkdir:'.rehearsal/runtime',image:'postgres:17-alpine',database:'postgres',user:'postgres'${migrationTool ? `,migrationTool:${JSON.stringify(migrationTool)}` : ""}},baseline:{artifactDirectory:'.rehearsal',sanitizationPolicy:'rehearsal/sanitization-policy.json'},application:{startCommand:'node app.mjs',proofCommand:'node proof.mjs'},runtime:{target:'postgresql',applicationUrl:'http://127.0.0.1:5275',projectId:'pg-draft-rehearsal',databasePort:59422},safety:{hostedAccess:'disabled',outboundNetwork:'deny'}};`,
  );
  if (policy) {
    await mkdir(join(root, "rehearsal"), { recursive: true });
    await writeFile(
      join(root, "rehearsal/sanitization-policy.json"),
      JSON.stringify(policy),
    );
  }
  database.result = {
    schema: [customers, invoices],
    skipped: ["MixedCase"],
    records: [
      '{"table": "customers", "row": {"id": 1, "tier": "free", "email": "user1@example.test"}}',
      '{"schema": "billing", "table": "invoices", "row": {"id": 1, "customer_id": 1}}',
    ],
    tables: [
      {
        name: "customers",
        columns: ["id", "email", "tier", "created_at"],
        rowCount: 1,
        seeded: false,
        rows: [[1, "user1@example.test", "free", null]],
      },
      {
        name: "billing.invoices",
        columns: ["id", "customer_id", "status", "note"],
        rowCount: 1,
        seeded: false,
        rows: [[1, 1, "open", null]],
      },
    ],
  };
  return { root, loaded: await loadRehearsalConfig({ projectRoot: root }) };
};
const refusal = (promise) =>
  promise.then(
    () => {
      throw new Error("expected a refusal");
    },
    (error) => error,
  );

describe("PostgreSQL baseline draft", () => {
  it("previews without writing, then writes the ledger, KEEP policy and records once", async () => {
    const { root, loaded } = await project();
    const preview = await draftPostgresqlBaseline(loaded, {
      through: "20260102000000",
      write: false,
    });
    expect(preview).toMatchObject({
      mode: "preview",
      target: "postgresql",
      through: "20260102000000_create_invoices.sql",
      ledger: [
        { filename: "20260101000000_create_customers.sql" },
        { filename: "20260102000000_create_invoices.sql" },
      ],
      laterMigrations: ["20260103000000_add_notes.sql"],
      records: { path: "rehearsal/synthetic-data.ndjson", action: "create" },
      ledgerFile: { path: "rehearsal/migration-ledger.json", action: "create" },
      policy: { action: "create", path: "rehearsal/sanitization-policy.json" },
      skipped: ["MixedCase"],
      rowCount: 2,
    });
    expect(existsSync(join(root, "rehearsal"))).toBe(false);
    const text = renderBaselineDraft(preview);
    expect(text).toContain(
      "PostgreSQL baseline draft through 20260102000000_create_invoices.sql (preview)",
    );
    expect(text).toContain(
      "billing.invoices (1 row): id, customer_id, status, note",
    );
    expect(text).toContain(
      "Not drafted, because a privacy policy names only lowercase tables and columns: MixedCase",
    );
    expect(text).toContain("Nothing was written. Rerun with --write");

    const written = await draftPostgresqlBaseline(loaded, {
      through: "20260102000000_create_invoices.sql",
      write: true,
    });
    expect(written.mode).toBe("written");
    expect(
      JSON.parse(
        await readFile(join(root, "rehearsal/migration-ledger.json"), "utf8"),
      ),
    ).toEqual([
      {
        version: "20260101000000",
        name: "create_customers",
        statements: [MIGRATIONS["20260101000000_create_customers.sql"]],
      },
      {
        version: "20260102000000",
        name: "create_invoices",
        statements: [MIGRATIONS["20260102000000_create_invoices.sql"]],
      },
    ]);
    expect(
      await readFile(join(root, "rehearsal/synthetic-data.ndjson"), "utf8"),
    ).toBe(`${database.result.records.join("\n")}\n`);
    const policy = JSON.parse(
      await readFile(join(root, "rehearsal/sanitization-policy.json"), "utf8"),
    );
    expect(policy.migrationCutoff).toBe("20260102000000");
    expect(policy.tables[0].columns).toEqual([
      {
        name: "id",
        action: "KEEP",
        generated: "NEVER",
        identity: "YES",
        foreignKey: null,
      },
      {
        name: "email",
        action: "KEEP",
        generated: "NEVER",
        identity: "NO",
        foreignKey: null,
      },
      {
        name: "tier",
        action: "KEEP",
        generated: "NEVER",
        identity: "NO",
        foreignKey: null,
      },
      {
        name: "total_cents",
        action: "KEEP",
        generated: "ALWAYS",
        identity: "NO",
        foreignKey: null,
      },
      {
        name: "created_at",
        action: "KEEP",
        generated: "NEVER",
        identity: "NO",
        foreignKey: null,
      },
    ]);
    expect(policy.tables[1]).toMatchObject({
      schema: "billing",
      name: "invoices",
      sourceRows: "STREAM AND SANITIZE",
    });
    expect(policy.tables[1].columns[1].foreignKey).toEqual({
      schema: "public",
      table: "customers",
      column: "id",
    });

    // The same ledger reads as unchanged; the records file is never replaced.
    const again = await draftPostgresqlBaseline(loaded, {
      through: "20260102000000",
      write: false,
    });
    expect(again.ledgerFile.action).toBe("unchanged");
    expect(again.records.action).toBe("exists");
    expect(again.policy).toMatchObject({
      action: "unchanged",
      missing: [],
      extra: [],
    });
    const exists = await refusal(
      draftPostgresqlBaseline(loaded, {
        through: "20260102000000",
        write: true,
      }),
    );
    expect(exists.code).toBe("BASELINE_DRAFT_FILE_EXISTS");
    expect(database.calls).toBe(3);
  });

  it("reviews an existing policy without changing it", async () => {
    const existing = {
      policyVersion: 1,
      migrationCutoff: "20260102000000",
      tables: [
        { name: "customers", columns: [{ name: "id" }, { name: "legacy" }] },
        { name: "gone", columns: [] },
      ],
    };
    const { root, loaded } = await project({ policy: existing });
    const result = await draftPostgresqlBaseline(loaded, {
      through: "20260102000000",
      write: true,
    });
    expect(result.policy).toMatchObject({
      action: "unchanged",
      readable: true,
    });
    expect(result.policy.missing).toEqual([
      "customers.email",
      "customers.tier",
      "customers.total_cents",
      "customers.created_at",
      "billing.invoices.id",
      "billing.invoices.customer_id",
      "billing.invoices.status",
      "billing.invoices.note",
    ]);
    expect(result.policy.extra).toEqual(["customers.legacy", "gone"]);
    expect(
      JSON.parse(
        await readFile(
          join(root, "rehearsal/sanitization-policy.json"),
          "utf8",
        ),
      ),
    ).toEqual(existing);
  });

  it("refuses unknown cutoffs, Knex and Prisma 8 before starting a database", async () => {
    const { loaded } = await project();
    const unknown = await refusal(
      draftPostgresqlBaseline(loaded, {
        through: "20990101000000",
        write: false,
      }),
    );
    expect(unknown.code).toBe("BASELINE_DRAFT_MIGRATION_UNKNOWN");
    const withTool = (kind) => ({
      ...loaded,
      config: {
        ...loaded.config,
        postgresql: { ...loaded.config.postgresql, migrationTool: { kind } },
      },
    });
    for (const kind of ["knex", "prisma8"]) {
      const native = await refusal(
        draftPostgresqlBaseline(withTool(kind), {
          through: "20260101000000",
          write: false,
        }),
      );
      expect(native.code).toBe("BASELINE_DRAFT_TARGET_UNSUPPORTED");
      expect(native.message).toContain("Prisma Migrate 7 or Drizzle");
      expect(native.suggestions[0]).toContain("Knex and Prisma 8");
      expect(isDraftable(withTool(kind))).toBe(false);
    }
    // Plain SQL files are not a Prisma history.
    const unreadable = await refusal(
      draftPostgresqlBaseline(withTool("prisma"), {
        through: "20260101000000",
        write: false,
      }),
    );
    expect(unreadable.code).toBe("BASELINE_DRAFT_HISTORY_UNREADABLE");
    expect(unreadable.suggestions[0]).toContain("migration_lock.toml");
    expect(database.calls).toBe(0);
  });
});

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

describe("Prisma Migrate baseline draft", () => {
  const prisma = (options = {}) =>
    project({
      migrationTool: PRISMA_TOOL,
      migrationDirectory: "prisma/migrations",
      files: PRISMA_FILES,
      ...options,
    });

  it("drafts the native ledger and cutoff that baseline create checks", async () => {
    const { root, loaded } = await prisma();
    expect(isDraftable(loaded)).toBe(true);
    expect(await draftableMigrations(loaded)).toEqual([
      "20260101000000_create_customers",
      "20260102000000_create_invoices",
      "20260103000000_add_notes",
    ]);
    const preview = await draftPostgresqlBaseline(loaded, {
      through: "20260102000000_create_invoices",
      write: false,
    });
    expect(preview).toMatchObject({
      mode: "preview",
      target: "postgresql",
      migrationTool: "prisma",
      through: "20260102000000_create_invoices",
      ledger: [
        { filename: "20260101000000_create_customers" },
        { filename: "20260102000000_create_invoices" },
      ],
      laterMigrations: ["20260103000000_add_notes"],
      ledgerFile: { path: "rehearsal/migration-ledger.json", action: "create" },
      policy: { action: "create" },
      nextCommand:
        "rehearsal baseline create --records=rehearsal/synthetic-data.ndjson --ledger=rehearsal/migration-ledger.json",
    });
    // The draft database applies each folder's migration.sql, checked by its SHA-256.
    expect(
      database.migrations.map(({ filename, fileSha256 }) => ({
        filename,
        fileSha256,
      })),
    ).toEqual([
      {
        filename: "20260101000000_create_customers/migration.sql",
        fileSha256: sha256(MIGRATIONS["20260101000000_create_customers.sql"]),
      },
      {
        filename: "20260102000000_create_invoices/migration.sql",
        fileSha256: sha256(MIGRATIONS["20260102000000_create_invoices.sql"]),
      },
    ]);
    expect(renderBaselineDraft(preview)).toContain(
      "Prisma Migrate PostgreSQL baseline draft through 20260102000000_create_invoices (preview)",
    );
    expect(existsSync(join(root, "rehearsal"))).toBe(false);

    // The version and the folder's migration.sql path name the same migration.
    for (const through of [
      "20260102000000",
      "prisma/migrations/20260102000000_create_invoices/migration.sql",
    ])
      expect(
        (await draftPostgresqlBaseline(loaded, { through, write: false }))
          .through,
      ).toBe("20260102000000_create_invoices");

    const before = Date.now();
    await draftPostgresqlBaseline(loaded, {
      through: "20260102000000",
      write: true,
    });
    const ledger = JSON.parse(
      await readFile(join(root, "rehearsal/migration-ledger.json"), "utf8"),
    );
    expect(ledger).toEqual([
      {
        migration_name: "20260101000000_create_customers",
        checksum: sha256(MIGRATIONS["20260101000000_create_customers.sql"]),
        finished_at: expect.any(String),
        rolled_back_at: null,
      },
      {
        migration_name: "20260102000000_create_invoices",
        checksum: sha256(MIGRATIONS["20260102000000_create_invoices.sql"]),
        finished_at: ledger[0].finished_at,
        rolled_back_at: null,
      },
    ]);
    expect(Date.parse(ledger[0].finished_at)).toBeGreaterThanOrEqual(
      before - 1000,
    );
    // baseline create's own checks: the ledger matches the files, and the policy
    // cutoff is the last applied migration's version.
    const { entries } = await readPrismaMigrationInventory(
      pathToFileURL(`${join(root, "prisma/migrations")}/`),
    );
    expect(verifyPrismaMigrationLedger({ rows: ledger, entries })).toHaveLength(
      2,
    );
    const policy = JSON.parse(
      await readFile(join(root, "rehearsal/sanitization-policy.json"), "utf8"),
    );
    expect(policy.migrationCutoff).toBe(
      ledger.at(-1).migration_name.slice(0, 14),
    );
    expect(() => validateRuntimeSanitizationPolicy(policy)).not.toThrow();

    // A rerun later still finds the same migrations in the ledger.
    const again = await draftPostgresqlBaseline(loaded, {
      through: "20260102000000",
      write: false,
    });
    expect(again.ledgerFile.action).toBe("unchanged");
    expect(again.records.action).toBe("exists");
  });

  it("never overwrites a ledger that records other migrations", async () => {
    const { root, loaded } = await prisma();
    await mkdir(join(root, "rehearsal"), { recursive: true });
    await writeFile(
      join(root, "rehearsal/migration-ledger.json"),
      JSON.stringify([
        {
          migration_name: "20260101000000_create_customers",
          checksum: sha256(MIGRATIONS["20260101000000_create_customers.sql"]),
          finished_at: "2026-01-01T00:00:00.000Z",
          rolled_back_at: null,
        },
      ]),
    );
    const preview = await draftPostgresqlBaseline(loaded, {
      through: "20260102000000",
      write: false,
    });
    expect(preview.ledgerFile.action).toBe("exists");
    const exists = await refusal(
      draftPostgresqlBaseline(loaded, {
        through: "20260102000000",
        write: true,
      }),
    );
    expect(exists.code).toBe("BASELINE_DRAFT_FILE_EXISTS");
    expect(existsSync(join(root, "rehearsal/synthetic-data.ndjson"))).toBe(
      false,
    );
  });
});

describe("Drizzle baseline draft", () => {
  const drizzle = () =>
    project({
      migrationTool: drizzleTool,
      migrationDirectory: "drizzle",
      files: DRIZZLE_FILES,
    });

  it("drafts the whole journal's native ledger and cutoff that baseline create checks", async () => {
    const { root, loaded } = await drizzle();
    expect(isDraftable(loaded)).toBe(true);
    // The guide offers every journal entry, as it offers every Prisma folder.
    expect(await draftableMigrations(loaded)).toEqual(
      DRIZZLE_TAGS.map((tag) => `${tag}.sql`),
    );
    const preview = await draftPostgresqlBaseline(loaded, {
      through: "0002_add_notes",
      write: false,
    });
    expect(preview).toMatchObject({
      migrationTool: "drizzle",
      through: "0002_add_notes.sql",
      ledger: DRIZZLE_TAGS.map((tag) => ({ filename: `${tag}.sql` })),
      laterMigrations: [],
      ledgerFile: { action: "create" },
    });
    expect(
      database.migrations.map(({ filename, fileSha256 }) => ({
        filename,
        fileSha256,
      })),
    ).toEqual(
      DRIZZLE_TAGS.map((tag, index) => ({
        filename: `${tag}.sql`,
        fileSha256: sha256(Object.values(MIGRATIONS)[index]),
      })),
    );
    expect(renderBaselineDraft(preview)).toContain(
      "Drizzle PostgreSQL baseline draft through 0002_add_notes.sql (preview)",
    );

    await draftPostgresqlBaseline(loaded, {
      through: "0002_add_notes.sql",
      write: true,
    });
    const ledger = JSON.parse(
      await readFile(join(root, "rehearsal/migration-ledger.json"), "utf8"),
    );
    expect(ledger).toEqual(
      DRIZZLE_TAGS.map((tag, index) => ({
        id: index + 1,
        hash: sha256(Object.values(MIGRATIONS)[index]),
        created_at: 1720000000000 + index * 1000,
      })),
    );
    // baseline create's own checks: the applied entries and the exact cutoff.
    const { entries } = await readDrizzleMigrationInventory(
      pathToFileURL(`${join(root, "drizzle")}/`),
    );
    expect(
      verifyDrizzleMigrationLedger({ rows: ledger, entries }),
    ).toHaveLength(3);
    const policy = JSON.parse(
      await readFile(join(root, "rehearsal/sanitization-policy.json"), "utf8"),
    );
    expect(parseDrizzleMigrationIdentity(policy.migrationCutoff)).toEqual({
      kind: "drizzle",
      idx: 2,
      when: 1720000002000,
      tag: "0002_add_notes",
    });
    expect(() => validateRuntimeSanitizationPolicy(policy)).not.toThrow();
    const again = await draftPostgresqlBaseline(loaded, {
      through: "0002_add_notes",
      write: false,
    });
    expect(again.ledgerFile.action).toBe("unchanged");
  });

  it("drafts through an earlier journal entry and leaves the later ones pending", async () => {
    const { root, loaded } = await drizzle();
    const preview = await draftPostgresqlBaseline(loaded, {
      through: "0001_create_invoices",
      write: false,
    });
    expect(preview).toMatchObject({
      migrationTool: "drizzle",
      through: "0001_create_invoices.sql",
      ledger: DRIZZLE_TAGS.slice(0, 2).map((tag) => ({
        filename: `${tag}.sql`,
      })),
      laterMigrations: ["0002_add_notes.sql"],
    });
    expect(database.migrations.map(({ filename }) => filename)).toEqual(
      DRIZZLE_TAGS.slice(0, 2).map((tag) => `${tag}.sql`),
    );
    await draftPostgresqlBaseline(loaded, {
      through: "0001_create_invoices",
      write: true,
    });
    const ledger = JSON.parse(
      await readFile(join(root, "rehearsal/migration-ledger.json"), "utf8"),
    );
    expect(ledger).toEqual(
      DRIZZLE_TAGS.slice(0, 2).map((tag, index) => ({
        id: index + 1,
        hash: sha256(Object.values(MIGRATIONS)[index]),
        created_at: 1720000000000 + index * 1000,
      })),
    );
    // baseline create keeps these two entries; the third stays a candidate.
    const { entries } = await readDrizzleMigrationInventory(
      pathToFileURL(`${join(root, "drizzle")}/`),
    );
    expect(
      verifyDrizzleMigrationLedger({ rows: ledger, entries }),
    ).toHaveLength(2);
    const policy = JSON.parse(
      await readFile(join(root, "rehearsal/sanitization-policy.json"), "utf8"),
    );
    expect(parseDrizzleMigrationIdentity(policy.migrationCutoff)).toEqual({
      kind: "drizzle",
      idx: 1,
      when: 1720000001000,
      tag: "0001_create_invoices",
    });
  });

  it("refuses an unknown journal entry before starting a database", async () => {
    const { loaded } = await drizzle();
    const unknown = await refusal(
      draftPostgresqlBaseline(loaded, {
        through: "0009_missing",
        write: false,
      }),
    );
    expect(unknown.code).toBe("BASELINE_DRAFT_MIGRATION_UNKNOWN");
    expect(unknown.suggestions).toEqual([
      "Migrations run from 0000_create_customers.sql to 0002_add_notes.sql.",
      "Pass the last migration your baseline should already include, as its journal tag or SQL file name.",
    ]);
    expect(database.calls).toBe(0);
  });
});

/** The same migrations in a Supabase project; the CLI splits each file into statements. */
const SUPABASE_LEDGER = [
  {
    version: "20260101000000",
    name: "create_customers",
    statements: [
      "create table public.customers (id bigint generated always as identity primary key)",
    ],
  },
  {
    version: "20260102000000",
    name: "create_invoices",
    statements: [
      "create schema billing",
      "create table billing.invoices (id serial primary key)",
    ],
  },
];
const supabaseProject = async () => {
  const { root } = await project();
  await rm(join(root, "database"), { recursive: true });
  await mkdir(join(root, "supabase/migrations"), { recursive: true });
  for (const [name, sql] of Object.entries(MIGRATIONS))
    await writeFile(join(root, "supabase/migrations", name), sql);
  await writeFile(
    join(root, "supabase/config.toml"),
    'project_id = "sb-draft-rehearsal"\n',
  );
  await writeFile(
    join(root, "rehearsal.config.mjs"),
    `export default {schemaVersion:1,project:{name:'sb-draft'},supabase:{workdir:'.',migrationDirectory:'supabase/migrations',rehearsalConfig:'supabase/config.toml',runtimeWorkdir:'.rehearsal/runtime'},baseline:{artifactDirectory:'.rehearsal',sanitizationPolicy:'rehearsal/sanitization-policy.json'},application:{startCommand:'node app.mjs',proofCommand:'node proof.mjs'},runtime:{target:'supabase',applicationUrl:'http://localhost:5275',projectId:'sb-draft-rehearsal',apiPort:59321,databasePort:59322,studioPort:59323},safety:{hostedAccess:'disabled',outboundNetwork:'deny'}};`,
  );
  database.ledger = SUPABASE_LEDGER;
  return { root, loaded: await loadRehearsalConfig({ projectRoot: root }) };
};

describe("Supabase baseline draft", () => {
  it("writes the statements the Supabase CLI recorded as the ledger", async () => {
    const { root, loaded } = await supabaseProject();
    const preview = await draftPostgresqlBaseline(loaded, {
      through: "20260102000000",
      write: false,
    });
    expect(preview).toMatchObject({
      target: "supabase",
      through: "20260102000000_create_invoices.sql",
      laterMigrations: ["20260103000000_add_notes.sql"],
      ledgerFile: { action: "create" },
      records: { action: "create" },
    });
    expect(database).toMatchObject({ calls: 0, supabaseCalls: 1 });
    expect(existsSync(join(root, "rehearsal"))).toBe(false);
    expect(renderBaselineDraft(preview)).toContain(
      "Supabase baseline draft through 20260102000000_create_invoices.sql (preview)",
    );

    await draftPostgresqlBaseline(loaded, {
      through: "20260102000000",
      write: true,
    });
    expect(
      JSON.parse(
        await readFile(join(root, "rehearsal/migration-ledger.json"), "utf8"),
      ),
    ).toEqual(SUPABASE_LEDGER);
    // The same draft again finds the ledger unchanged but refuses the records.
    const again = await refusal(
      draftPostgresqlBaseline(loaded, {
        through: "20260102000000",
        write: true,
      }),
    );
    expect(again.code).toBe("BASELINE_DRAFT_FILE_EXISTS");
    expect(again.message).toContain("rehearsal/synthetic-data.ndjson");
    expect(database.supabaseCalls).toBe(2);
  });

  it("refuses a CLI history that differs from the applied migrations or an existing ledger", async () => {
    const { root, loaded } = await supabaseProject();
    database.ledger = SUPABASE_LEDGER.slice(0, 1);
    const mismatch = await refusal(
      draftPostgresqlBaseline(loaded, {
        through: "20260102000000",
        write: true,
      }),
    );
    expect(mismatch.code).toBe("BASELINE_DRAFT_LEDGER_MISMATCH");
    expect(existsSync(join(root, "rehearsal"))).toBe(false);

    database.ledger = SUPABASE_LEDGER;
    await mkdir(join(root, "rehearsal"));
    await writeFile(join(root, "rehearsal/migration-ledger.json"), "[]\n");
    const existing = await refusal(
      draftPostgresqlBaseline(loaded, {
        through: "20260102000000",
        write: true,
      }),
    );
    expect(existing.code).toBe("BASELINE_DRAFT_FILE_EXISTS");
    expect(existing.message).toContain("rehearsal/migration-ledger.json");
    expect(existsSync(join(root, "rehearsal/synthetic-data.ndjson"))).toBe(
      false,
    );
    expect(existsSync(join(root, "rehearsal/sanitization-policy.json"))).toBe(
      false,
    );
  });
});
