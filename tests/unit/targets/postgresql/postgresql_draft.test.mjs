import { afterEach, describe, expect, it, vi } from "vitest";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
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
import { markKnexFailure } from "../../../../dist/src/runtime/migrations/native/knex/knex_failure_diagnostic.mjs";

const database = vi.hoisted(() => ({
  calls: 0,
  supabaseCalls: 0,
  result: null,
  ledger: null,
  migrations: null,
  schemaSql: null,
  runSql: null,
  events: [],
}));
// Knex, TypeORM and Prisma 8 run their own tool against the draft database; these stand in for
// that tool, the restricted role it runs under and the compiled Prisma 8 source.
const tools = vi.hoisted(() => ({
  knex: [],
  prisma8: [],
  roles: [],
  failure: null,
  mutate: null,
  prisma8Source: null,
}));
vi.mock(
  "../../../../dist/src/targets/postgresql/postgresql_draft_database.mjs",
  () => ({
    draftPostgresqlDatabase: async ({ migrations, execution }) => {
      database.calls += 1;
      database.migrations = migrations;
      if (!execution) return database.result;
      database.schemaSql = execution.schemaSql;
      const ledger = await execution.apply(
        {
          containerId: "c".repeat(64),
          databaseUrl: "postgresql://postgres:draft@127.0.0.1:54321/postgres",
          runSql: (sql) => database.runSql(sql),
          assertOwnedTarget: () => "c".repeat(64),
        },
        async () => {
          database.events.push("prepare");
        },
      );
      return { ...database.result, ledger };
    },
  }),
);
vi.mock(
  "../../../../dist/src/targets/native/knex/knex_migration_process.mjs",
  () => ({
    deployIsolatedMigrations: async (options) => {
      database.events.push("deploy");
      const { readdirSync, readFileSync } = await import("node:fs");
      const copied = Object.fromEntries(
        readdirSync(options.directory, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => {
            const path = `${entry.parentPath}/${entry.name}`;
            return [
              path.slice(options.directory.length + 1),
              readFileSync(path, "utf8"),
            ];
          }),
      );
      tools.knex.push({ ...options, copied });
      await tools.mutate?.();
      await options.assertExpectedBaseline();
      if (tools.failure) throw tools.failure;
    },
  }),
);
vi.mock(
  "../../../../dist/src/targets/native/knex/knex_restricted_role.mjs",
  async (importOriginal) => ({
    ...(await importOriginal()),
    withKnexRestrictedRole: async (options) => {
      database.events.push("role");
      tools.roles.push(options);
      expect(await options.verifyTarget()).toBe("c".repeat(64));
      return options.work({ user: "restricted", password: "x" });
    },
  }),
);
vi.mock(
  "../../../../dist/src/runtime/migrations/native/prisma8_source.mjs",
  () => ({
    readConfiguredPrisma8Source: async () => {
      if (!tools.prisma8Source) throw new Error("No compiled Prisma 8 source.");
      return tools.prisma8Source;
    },
  }),
);
vi.mock(
  "../../../../dist/src/runtime/migrations/native/prisma8/prisma8_inventory.mjs",
  async (importOriginal) => ({
    ...(await importOriginal()),
    readPrisma8CompiledFiles: async () => ({}),
    parsePrisma8CompiledBundle: () => ({
      entries: tools.prisma8Source?.entries ?? [],
    }),
  }),
);
vi.mock(
  "../../../../dist/src/targets/native/prisma8_migration_process.mjs",
  () => ({
    deployPrisma8Migrations: async (options) => {
      database.events.push("deploy");
      tools.prisma8.push(options);
      await tools.mutate?.();
      await options.assertExpectedBaseline();
      if (tools.failure) throw tools.failure;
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
const { parseArguments } =
  await import("../../../../dist/src/cli/arguments.mjs");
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
const {
  KNEX_LEDGER_SQL,
  readKnexMigrationInventory,
  verifyKnexMigrationLedger,
} =
  await import("../../../../dist/src/runtime/migrations/native/knex/knex_history.mjs");
const {
  TYPEORM_LEDGER_SQL,
  readTypeormMigrationInventory,
  verifyTypeormMigrationLedger,
} =
  await import("../../../../dist/src/runtime/migrations/native/typeorm/typeorm_history.mjs");
const { PRISMA8_LEDGER_SQL } =
  await import("../../../../dist/src/targets/postgresql/postgresql_prisma8_migrations.mjs");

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
  database.schemaSql = null;
  database.runSql = null;
  database.events = [];
  tools.knex = [];
  tools.prisma8 = [];
  tools.roles = [];
  tools.failure = null;
  tools.mutate = null;
  tools.prisma8Source = null;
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
  rootFiles = {},
} = {}) => {
  const root = await mkdtemp(join(tmpdir(), "postgresql-draft-"));
  roots.push(root);
  for (const [name, text] of Object.entries({
    ...Object.fromEntries(
      Object.entries(files).map(([file, body]) => [
        join(migrationDirectory, file),
        body,
      ]),
    ),
    ...rootFiles,
  })) {
    const path = join(root, name);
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
    // The guide asks before writing, so its preview does not send people to --write.
    const guided = renderBaselineDraft(preview, { guided: true });
    expect(guided).toContain(
      "Nothing has been written yet. Review the files above before you choose below.",
    );
    expect(guided).not.toContain("--write");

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

  it("refuses unknown cutoffs, unreadable native histories and a missing target before starting a database", async () => {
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
    // Plain SQL files are not a Prisma, Knex, TypeORM or compiled Prisma 8 history.
    for (const [kind, hint] of [
      ["prisma", "migration_lock.toml"],
      ["knex", "<name>.cjs"],
      ["typeorm", "<13-digit timestamp>-<Name>.js"],
      ["prisma8", "as Prisma 8 writes them"],
    ]) {
      expect(isDraftable(withTool(kind))).toBe(true);
      const unreadable = await refusal(
        draftPostgresqlBaseline(withTool(kind), {
          through: "20260101000000",
          write: false,
        }),
      );
      expect(unreadable.code).toBe("BASELINE_DRAFT_HISTORY_UNREADABLE");
      expect(unreadable.suggestions[0]).toContain(hint);
    }
    const unsupported = await refusal(
      draftPostgresqlBaseline(
        { ...loaded, config: { ...loaded.config, postgresql: undefined } },
        { through: "20260101000000", write: false },
      ),
    );
    expect(unsupported.code).toBe("BASELINE_DRAFT_TARGET_UNSUPPORTED");
    expect(unsupported.message).toContain(
      "plain SQL, Prisma Migrate 7, Prisma 8, Drizzle, Knex or TypeORM",
    );
    expect(database.calls).toBe(0);
  });

  it("drafts a dependent database's config into a folder of its own, beside the first one's files", async () => {
    const { root, loaded } = await project();
    await writeFile(
      join(root, "rehearsal.publication.config.mjs"),
      `export default {schemaVersion:1,project:{name:'pg-publication'},postgresql:{migrationDirectory:'database/migrations',runtimeWorkdir:'publication/.rehearsal/runtime',image:'postgres:17-alpine',database:'postgres',user:'postgres'},baseline:{artifactDirectory:'publication/.rehearsal',sanitizationPolicy:'rehearsal/publication/sanitization-policy.json'},application:{startCommand:'node app.mjs',proofCommand:'node proof.mjs',environmentFile:'publication/.rehearsal/runtime.env'},runtime:{target:'postgresql',applicationUrl:'http://127.0.0.1:5276',projectId:'pg-publication-rehearsal',databasePort:59423},safety:{hostedAccess:'disabled',outboundNetwork:'deny'}};`,
    );
    const publication = await loadRehearsalConfig({
      projectRoot: root,
      configPath: "rehearsal.publication.config.mjs",
    });
    const first = await draftPostgresqlBaseline(loaded, {
      through: "20260102000000",
      write: true,
    });
    expect(first.nextCommand).toBe(
      "rehearsal baseline create --records=rehearsal/synthetic-data.ndjson --ledger=rehearsal/migration-ledger.json",
    );
    const firstFiles = await Promise.all(
      ["synthetic-data.ndjson", "migration-ledger.json"].map((name) =>
        readFile(join(root, "rehearsal", name), "utf8"),
      ),
    );

    // Nothing is moved aside: the second draft writes only its own files.
    const second = await draftPostgresqlBaseline(publication, {
      through: "20260101000000",
      write: true,
    });
    expect(second).toMatchObject({
      mode: "written",
      records: {
        path: "rehearsal/publication/synthetic-data.ndjson",
        action: "create",
      },
      ledgerFile: {
        path: "rehearsal/publication/migration-ledger.json",
        action: "create",
      },
      policy: {
        path: "rehearsal/publication/sanitization-policy.json",
        action: "create",
      },
      nextCommand:
        "rehearsal baseline create --config=rehearsal.publication.config.mjs --records=rehearsal/publication/synthetic-data.ndjson --ledger=rehearsal/publication/migration-ledger.json",
    });
    expect(
      await Promise.all(
        ["synthetic-data.ndjson", "migration-ledger.json"].map((name) =>
          readFile(join(root, "rehearsal", name), "utf8"),
        ),
      ),
    ).toEqual(firstFiles);
    expect(
      JSON.parse(
        await readFile(
          join(root, "rehearsal/publication/migration-ledger.json"),
          "utf8",
        ),
      ).map((entry) => entry.version),
    ).toEqual(["20260101000000"]);
    // As printed, the command names the dependent's config and its own files.
    const { flags, positionals } = parseArguments(
      second.nextCommand.split(" ").slice(1),
    );
    expect(positionals).toEqual(["baseline", "create"]);
    expect(flags).toMatchObject({
      configPath: "rehearsal.publication.config.mjs",
      recordsPath: "rehearsal/publication/synthetic-data.ndjson",
      ledgerPath: "rehearsal/publication/migration-ledger.json",
    });
    // baseline create reads only project files, so the printed command runs here
    // as a user would run it, and activates the dependent's own baseline.
    const created = await promisify(execFile)(
      process.execPath,
      [
        join(process.cwd(), "dist/src/cli/rehearsal.mjs"),
        ...second.nextCommand.split(" ").slice(1),
        "--json",
      ],
      { cwd: root, env: { ...process.env, REHEARSAL_UPDATE_CHECK: "off" } },
    ).then(
      ({ stdout }) => ({ exitCode: 0, body: JSON.parse(stdout) }),
      (error) => ({ exitCode: error.code, body: JSON.parse(error.stdout) }),
    );
    expect(created.body.error).toBeUndefined();
    expect(created.exitCode).toBe(0);
    expect(created.body.data).toMatchObject({
      migrationCount: 1,
    });
    // The baseline lands in the dependent's artifact folder, not the first config's.
    expect(existsSync(join(root, "publication/.rehearsal/current"))).toBe(true);
    expect(existsSync(join(root, ".rehearsal/current"))).toBe(false);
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

const KNEX_TOOL = {
  kind: "knex",
  version: "3.3.0",
  driver: "pg",
  driverVersion: "8.23.1",
  packageDirectory: "node_modules/knex",
  driverPackageDirectory: "node_modules/pg",
};
// Knex keeps one module per migration at the top of its folder, support files below.
const KNEX_FILES = {
  "001_create_customers.cjs":
    "exports.up=async(knex)=>knex.schema.createTable('customers',()=>{});exports.down=async()=>{};\n",
  "002_create_invoices.cjs":
    "exports.up=async()=>{};exports.down=async()=>{};\n",
  "003_add_notes.cjs": "exports.up=async()=>{};exports.down=async()=>{};\n",
  "support/columns.cjs": "module.exports={};\n",
};
// The installed toolchain Rehearsal inspects and binds; the draft never runs it here.
const KNEX_PACKAGES = {
  "node_modules/knex/package.json": JSON.stringify({
    name: "knex",
    version: "3.3.0",
    main: "knex.js",
    dependencies: { pg: "8.23.1" },
  }),
  "node_modules/knex/knex.js": "throw Error('MUST_NOT_EXECUTE_SDK')",
  "node_modules/pg/package.json": JSON.stringify({
    name: "pg",
    version: "8.23.1",
    main: "index.js",
  }),
  "node_modules/pg/index.js": "throw Error('MUST_NOT_EXECUTE_PG')",
};
const knexRows = (count) =>
  ["001_create_customers.cjs", "002_create_invoices.cjs", "003_add_notes.cjs"]
    .slice(0, count)
    .map((name, index) => ({
      id: index + 1,
      name,
      batch: 1,
      migration_time: "2026-12-13 04:32:46.123+00",
    }));

describe("Knex baseline draft", () => {
  const knex = () =>
    project({
      migrationTool: KNEX_TOOL,
      migrationDirectory: "migrations",
      files: KNEX_FILES,
      rootFiles: KNEX_PACKAGES,
    });
  const runtimeEntries = (root) =>
    readdirSync(join(root, ".rehearsal/runtime"));

  it("runs Knex on exactly the included migrations and drafts the ledger it recorded", async () => {
    const { root, loaded } = await knex();
    expect(isDraftable(loaded)).toBe(true);
    expect(await draftableMigrations(loaded)).toEqual([
      "001_create_customers.cjs",
      "002_create_invoices.cjs",
      "003_add_notes.cjs",
    ]);
    database.runSql = (sql) => {
      expect(sql).toBe(KNEX_LEDGER_SQL);
      return `${JSON.stringify(knexRows(2))}\n`;
    };
    const preview = await draftPostgresqlBaseline(loaded, {
      through: "002_create_invoices",
      write: false,
    });
    expect(preview).toMatchObject({
      mode: "preview",
      target: "postgresql",
      migrationTool: "knex",
      through: "002_create_invoices.cjs",
      ledger: [
        { filename: "001_create_customers.cjs" },
        { filename: "002_create_invoices.cjs" },
      ],
      laterMigrations: ["003_add_notes.cjs"],
      ledgerFile: { path: "rehearsal/migration-ledger.json", action: "create" },
      policy: { action: "create" },
    });
    // As in a rehearsal, prerequisites run inside the restricted worker phase that
    // the deploy then joins: same project, database and private folder.
    expect(database.events).toEqual(["role", "prepare", "deploy"]);
    const [role] = tools.roles;
    const [deploy] = tools.knex;
    expect(role.phase).toBeUndefined();
    expect(role).toMatchObject({
      projectId: "pg-draft-rehearsal",
      database: "postgres",
      runtimeWorkdir: deploy.runtimeWorkdir,
    });
    expect(deploy).toMatchObject({
      projectRoot: root,
      projectId: "pg-draft-rehearsal",
      databaseUrl: "postgresql://postgres:draft@127.0.0.1:54321/postgres",
    });
    expect(
      deploy.runtimeWorkdir.startsWith(
        join(root, ".rehearsal/runtime/baseline-draft-"),
      ),
    ).toBe(true);
    // Knex applies every migration in its folder, so its copy holds only these.
    expect(deploy.copied).toEqual({
      "001_create_customers.cjs": KNEX_FILES["001_create_customers.cjs"],
      "002_create_invoices.cjs": KNEX_FILES["002_create_invoices.cjs"],
      "support/columns.cjs": KNEX_FILES["support/columns.cjs"],
    });
    expect(deploy.entries.map((entry) => entry.filename)).toEqual([
      "001_create_customers.cjs",
      "002_create_invoices.cjs",
    ]);
    expect(deploy.binding).toMatchObject({
      kind: "knex",
      ledger: { schema: "public", table: "knex_migrations" },
    });
    expect(deploy.binding.codeFiles.map((file) => file.filename)).toEqual([
      "001_create_customers.cjs",
      "002_create_invoices.cjs",
      "support/columns.cjs",
    ]);
    // The private folder and the runtime folders the draft created are gone, and
    // Knex's own tables are not drafted as records.
    expect(existsSync(join(root, ".rehearsal"))).toBe(false);
    expect(database.schemaSql).toContain(
      "not in ('public.knex_migrations', 'public.knex_migrations_lock')",
    );
    expect(renderBaselineDraft(preview)).toContain(
      "Knex PostgreSQL baseline draft through 002_create_invoices.cjs (preview)",
    );
    expect(existsSync(join(root, "rehearsal"))).toBe(false);

    // The file name and a path ending in it name the same migration.
    for (const through of [
      "002_create_invoices.cjs",
      "migrations/002_create_invoices.cjs",
    ])
      expect(
        (await draftPostgresqlBaseline(loaded, { through, write: false }))
          .through,
      ).toBe("002_create_invoices.cjs");

    await draftPostgresqlBaseline(loaded, {
      through: "002_create_invoices.cjs",
      write: true,
    });
    const ledger = JSON.parse(
      await readFile(join(root, "rehearsal/migration-ledger.json"), "utf8"),
    );
    expect(ledger).toEqual(knexRows(2));
    // baseline create's own checks: the ledger names the files in order, and the
    // policy cutoff is the last migration it records.
    const { entries } = await readKnexMigrationInventory(
      pathToFileURL(`${join(root, "migrations")}/`),
    );
    expect(verifyKnexMigrationLedger({ rows: ledger, entries })).toHaveLength(
      2,
    );
    const policy = JSON.parse(
      await readFile(join(root, "rehearsal/sanitization-policy.json"), "utf8"),
    );
    expect(policy.migrationCutoff).toEqual({
      kind: "knex",
      name: "002_create_invoices.cjs",
    });
    expect(() => validateRuntimeSanitizationPolicy(policy)).not.toThrow();
    const again = await draftPostgresqlBaseline(loaded, {
      through: "002_create_invoices.cjs",
      write: false,
    });
    expect(again.ledgerFile.action).toBe("unchanged");
  });

  it("keeps a runtime folder that existed before the draft, and what it holds", async () => {
    const { root, loaded } = await knex();
    database.runSql = () => JSON.stringify(knexRows(2));
    await mkdir(join(root, ".rehearsal/runtime/sandbox"), { recursive: true });
    await writeFile(
      join(root, ".rehearsal/runtime/sandbox/state.json"),
      "{}\n",
    );
    await draftPostgresqlBaseline(loaded, {
      through: "002_create_invoices.cjs",
      write: false,
    });
    expect(runtimeEntries(root)).toEqual(["sandbox"]);
    expect(readdirSync(join(root, ".rehearsal/runtime/sandbox"))).toEqual([
      "state.json",
    ]);

    // An empty runtime folder the project already had stays too.
    await rm(join(root, ".rehearsal/runtime/sandbox"), { recursive: true });
    await draftPostgresqlBaseline(loaded, {
      through: "002_create_invoices.cjs",
      write: false,
    });
    expect(runtimeEntries(root)).toEqual([]);
  });

  it("writes nothing when Knex fails, changes or records other migrations, and keeps the runner's folder only when its cleanup is unconfirmed", async () => {
    const { root, loaded } = await knex();
    const draft = (through) =>
      refusal(draftPostgresqlBaseline(loaded, { through, write: true }));
    database.runSql = () => JSON.stringify(knexRows(1));

    tools.failure = new Error(
      "Native migration failed; provider output is withheld.",
    );
    const failed = await draft("001_create_customers.cjs");
    expect(failed.code).toBe("BASELINE_DRAFT_MIGRATION_FAILED");
    expect(failed.message).toContain("Knex could not apply your migrations");
    expect(failed.actual).toBe(
      "Native migration failed; provider output is withheld.",
    );
    expect(existsSync(join(root, ".rehearsal"))).toBe(false);

    // A migration the worker ran and saw fail is named as a baseline replay, as in a
    // rehearsal; the closed failure evidence is kept.
    tools.failure = markKnexFailure(
      new Error(
        "Isolated Knex worker execution or cleanup could not be verified; private output is withheld and the data volume is retained.",
      ),
      {
        phase: "worker",
        stage: "worker-result-nonzero",
        reason: "execution-unconfirmed",
      },
    );
    const reported = await draft("001_create_customers.cjs");
    expect(reported.code).toBe("BASELINE_DRAFT_MIGRATION_FAILED");
    expect(reported.actual).toBe(
      "The baseline native migration failed (Knex migrate, exit 1). SQL, credentials and provider output are withheld.",
    );
    expect(existsSync(join(root, ".rehearsal"))).toBe(false);

    // An engine that cannot see the project is named, as in a rehearsal; no migration ran.
    tools.failure = markKnexFailure(
      new Error(
        "The Docker engine cannot see the project folder, so the isolated Knex worker's inputs could not be mounted; no worker was created.",
      ),
      {
        phase: "worker",
        stage: "worker-create",
        reason: "engine-folder-unshared",
      },
    );
    const unshared = await draft("001_create_customers.cjs");
    expect(unshared).toMatchObject({
      category: "runtime_dependency_failure",
      code: "BASELINE_DRAFT_ENGINE_FOLDER_UNSHARED",
      message: `The Docker engine cannot see ${loaded.projectRoot}, so the isolated Knex worker could not mount this project's migrations. No worker was created.`,
    });
    expect(unshared.suggestions).toEqual([
      expect.stringMatching(
        /^Share .+ with the Docker engine, then run the command again\. On Colima, /u,
      ),
    ]);
    expect(existsSync(join(root, ".rehearsal"))).toBe(false);
    expect(existsSync(join(root, "rehearsal"))).toBe(false);

    tools.failure = null;
    tools.mutate = () =>
      writeFile(join(root, "migrations/001_create_customers.cjs"), "changed\n");
    expect((await draft("001_create_customers.cjs")).code).toBe(
      "BASELINE_DRAFT_MIGRATION_CHANGED",
    );
    tools.mutate = null;
    await writeFile(
      join(root, "migrations/001_create_customers.cjs"),
      KNEX_FILES["001_create_customers.cjs"],
    );

    // One recorded row for two applied migrations is not the draft's history.
    expect((await draft("002_create_invoices.cjs")).code).toBe(
      "BASELINE_DRAFT_LEDGER_MISMATCH",
    );
    expect(existsSync(join(root, "rehearsal"))).toBe(false);

    tools.failure = new AggregateError(
      [new Error("cleanup")],
      "Private native migration execution files could not be removed.",
    );
    const unconfirmed = await draft("001_create_customers.cjs");
    expect(unconfirmed.code).toBe("BASELINE_DRAFT_MIGRATION_FAILED");
    const kept = runtimeEntries(root);
    expect(kept).toEqual([expect.stringMatching(/^baseline-draft-/u)]);
    expect(unconfirmed.refused).toContain(
      `kept the runner's private files in ${join(".rehearsal/runtime", kept[0])}`,
    );
    expect(unconfirmed.suggestions[0]).toContain(
      "docker ps --all --filter label=com.rehearsal-db.project=pg-draft-rehearsal",
    );
    expect(existsSync(join(root, "rehearsal"))).toBe(false);
  });
});

const TYPEORM_TOOL = {
  kind: "typeorm",
  version: "1.1.4",
  driver: "pg",
  driverVersion: "8.23.1",
  packageDirectory: "node_modules/typeorm",
  driverPackageDirectory: "node_modules/pg",
};
const typeormModule = (name) =>
  `"use strict";Object.defineProperty(exports,"__esModule",{value:true});exports.${name}=void 0;class ${name}{async up(){}async down(){}}exports.${name}=${name};\n`;
// What tsc writes: a module per migration, with its source map and declaration beside it.
const TYPEORM_FILES = {
  "1700000000000-CreateCustomers.js": typeormModule(
    "CreateCustomers1700000000000",
  ),
  "1700000000000-CreateCustomers.js.map": "{}\n",
  "1700000000000-CreateCustomers.d.ts": "export {};\n",
  "1700000001000-CreateInvoices.js": typeormModule(
    "CreateInvoices1700000001000",
  ),
  "1700000001000-CreateInvoices.js.map": "{}\n",
  "1700000002000-AddNotes.js": typeormModule("AddNotes1700000002000"),
  "1700000002000-AddNotes.js.map": "{}\n",
  "support/columns.js": "module.exports={};\n",
};
// The installed toolchain Rehearsal inspects and binds; the draft never runs it here.
const TYPEORM_PACKAGES = {
  "node_modules/typeorm/package.json": JSON.stringify({
    name: "typeorm",
    version: "1.1.4",
    main: "index.js",
  }),
  "node_modules/typeorm/index.js": "throw Error('MUST_NOT_EXECUTE_SDK')",
  "node_modules/pg/package.json": JSON.stringify({
    name: "pg",
    version: "8.23.1",
    main: "index.js",
  }),
  "node_modules/pg/index.js": "throw Error('MUST_NOT_EXECUTE_PG')",
};
const typeormRows = (count) =>
  [
    ["1700000000000", "CreateCustomers1700000000000"],
    ["1700000001000", "CreateInvoices1700000001000"],
    ["1700000002000", "AddNotes1700000002000"],
  ]
    .slice(0, count)
    .map(([timestamp, name], index) => ({ id: index + 1, timestamp, name }));

describe("TypeORM baseline draft", () => {
  const typeorm = (files = TYPEORM_FILES) =>
    project({
      migrationTool: TYPEORM_TOOL,
      migrationDirectory: "dist/migrations",
      files,
      rootFiles: TYPEORM_PACKAGES,
    });

  it("runs TypeORM on exactly the included compiled migrations and drafts the ledger it recorded", async () => {
    const { root, loaded } = await typeorm();
    expect(isDraftable(loaded)).toBe(true);
    expect(await draftableMigrations(loaded)).toEqual([
      "1700000000000-CreateCustomers.js",
      "1700000001000-CreateInvoices.js",
      "1700000002000-AddNotes.js",
    ]);
    database.runSql = (sql) => {
      expect(sql).toBe(TYPEORM_LEDGER_SQL);
      return `${JSON.stringify(typeormRows(2))}\n`;
    };
    const preview = await draftPostgresqlBaseline(loaded, {
      through: "1700000001000-CreateInvoices",
      write: false,
    });
    expect(preview).toMatchObject({
      mode: "preview",
      target: "postgresql",
      migrationTool: "typeorm",
      through: "1700000001000-CreateInvoices.js",
      ledger: [
        { filename: "1700000000000-CreateCustomers.js" },
        { filename: "1700000001000-CreateInvoices.js" },
      ],
      laterMigrations: ["1700000002000-AddNotes.js"],
      ledgerFile: { path: "rehearsal/migration-ledger.json", action: "create" },
      policy: { action: "create" },
    });
    expect(database.events).toEqual(["role", "prepare", "deploy"]);
    const [deploy] = tools.knex;
    expect(deploy).toMatchObject({
      projectRoot: root,
      tool: TYPEORM_TOOL,
      projectId: "pg-draft-rehearsal",
    });
    // TypeORM runs every migration in its folder, so its copy holds the included
    // modules with their source maps and declarations, and every support file.
    expect(deploy.copied).toEqual({
      "1700000000000-CreateCustomers.js":
        TYPEORM_FILES["1700000000000-CreateCustomers.js"],
      "1700000000000-CreateCustomers.js.map": "{}\n",
      "1700000000000-CreateCustomers.d.ts": "export {};\n",
      "1700000001000-CreateInvoices.js":
        TYPEORM_FILES["1700000001000-CreateInvoices.js"],
      "1700000001000-CreateInvoices.js.map": "{}\n",
      "support/columns.js": TYPEORM_FILES["support/columns.js"],
    });
    expect(deploy.entries.map((entry) => entry.filename)).toEqual([
      "1700000000000-CreateCustomers.js",
      "1700000001000-CreateInvoices.js",
    ]);
    expect(deploy.binding).toMatchObject({
      kind: "typeorm",
      version: "1.1.4",
      ledger: { schema: "public", table: "migrations" },
    });
    expect(existsSync(join(root, ".rehearsal"))).toBe(false);
    // TypeORM's own history table is not drafted as records.
    expect(database.schemaSql).toContain("not in ('public.migrations')");
    expect(renderBaselineDraft(preview)).toContain(
      "TypeORM PostgreSQL baseline draft through 1700000001000-CreateInvoices.js (preview)",
    );

    await draftPostgresqlBaseline(loaded, {
      through: "dist/migrations/1700000001000-CreateInvoices.js",
      write: true,
    });
    const ledger = JSON.parse(
      await readFile(join(root, "rehearsal/migration-ledger.json"), "utf8"),
    );
    expect(ledger).toEqual(typeormRows(2));
    // baseline create's own checks: the ledger records the first files by
    // timestamp, and the policy cutoff is the last built file it records.
    const { entries } = await readTypeormMigrationInventory(
      pathToFileURL(`${join(root, "dist/migrations")}/`),
    );
    expect(
      verifyTypeormMigrationLedger({ rows: ledger, entries }),
    ).toHaveLength(2);
    const policy = JSON.parse(
      await readFile(join(root, "rehearsal/sanitization-policy.json"), "utf8"),
    );
    expect(policy.migrationCutoff).toEqual({
      kind: "typeorm",
      name: "1700000001000-CreateInvoices.js",
    });
    expect(() => validateRuntimeSanitizationPolicy(policy)).not.toThrow();
    const again = await draftPostgresqlBaseline(loaded, {
      through: "1700000001000-CreateInvoices.js",
      write: false,
    });
    expect(again.ledgerFile.action).toBe("unchanged");
  });

  it("names TypeORM when a migration fails or the folder holds TypeScript, and writes nothing", async () => {
    const { root, loaded } = await typeorm();
    database.runSql = () => JSON.stringify(typeormRows(1));
    const draft = (through) =>
      refusal(draftPostgresqlBaseline(loaded, { through, write: true }));

    tools.failure = markKnexFailure(
      new Error(
        "Isolated TypeORM worker execution or cleanup could not be verified; private output is withheld and the data volume is retained.",
      ),
      {
        phase: "worker",
        stage: "worker-result-nonzero",
        reason: "execution-unconfirmed",
      },
    );
    const failed = await draft("1700000000000-CreateCustomers.js");
    expect(failed.code).toBe("BASELINE_DRAFT_MIGRATION_FAILED");
    expect(failed.message).toContain("TypeORM could not apply your migrations");
    expect(failed.actual).toBe(
      "The baseline native migration failed (TypeORM migration:run, exit 1). SQL, credentials and provider output are withheld.",
    );
    tools.failure = markKnexFailure(
      new Error("The Docker engine cannot see the project folder."),
      {
        phase: "worker",
        stage: "worker-create",
        reason: "engine-folder-unshared",
      },
    );
    expect((await draft("1700000000000-CreateCustomers.js")).message).toBe(
      `The Docker engine cannot see ${loaded.projectRoot}, so the isolated TypeORM worker could not mount this project's migrations. No worker was created.`,
    );
    tools.failure = null;
    // One recorded row for two applied migrations is not the draft's history.
    expect((await draft("1700000001000-CreateInvoices.js")).code).toBe(
      "BASELINE_DRAFT_LEDGER_MISMATCH",
    );
    expect(existsSync(join(root, ".rehearsal"))).toBe(false);
    expect(existsSync(join(root, "rehearsal"))).toBe(false);

    // Source files instead of the build: nothing starts.
    const source = await typeorm({
      "1700000000000-CreateCustomers.ts":
        "export class CreateCustomers1700000000000 {}\n",
    });
    const calls = database.calls;
    const unbuilt = await refusal(
      draftPostgresqlBaseline(source.loaded, {
        through: "1700000000000-CreateCustomers",
        write: false,
      }),
    );
    expect(unbuilt).toMatchObject({
      code: "BASELINE_DRAFT_HISTORY_UNREADABLE",
      message:
        "Rehearsal could not read the compiled TypeORM migrations in dist/migrations.",
    });
    expect(unbuilt.suggestions[0]).toMatch(/^Build your project first/u);
    expect(database.calls).toBe(calls);
  });
});

const hash = (character) => character.repeat(64);
const PRISMA8_TOOL = {
  kind: "prisma8",
  ormVersion: "8.0.0-rc.25",
  packageDirectory: "node_modules/@prisma/orm-toolchain",
  postgresPackageDirectory: "node_modules/@prisma/orm-postgres",
  contractFile: "src/prisma/contract.json",
};
const PRISMA8_ENTRIES = ["a", "b"].map((character, index) => ({
  nativeIdentity: {
    kind: "prisma8",
    migrationHash: hash(character),
    to: hash(character),
  },
  name: `change_${character}`,
  filename: `app/change_${character}`,
  fileSha256: hash(character),
  manifestSha256: hash("1"),
  operationsSha256: hash("2"),
  snapshotSha256: hash("3"),
  fromSnapshotSha256: index ? hash("4") : null,
  review: { from: index ? hash("a") : null },
}));
// As the pinned PostgreSQL writer stores it: the graph's first origin is "empty".
const prisma8Ledger = () => ({
  marker: {
    space: "app",
    core_hash: hash("b"),
    profile_hash: hash("c"),
    invariants: [],
    meta: null,
  },
  ledger: PRISMA8_ENTRIES.map((entry) => ({
    space: "app",
    migration_name: entry.name,
    migration_hash: entry.nativeIdentity.migrationHash,
    origin_core_hash: entry.review.from ?? "empty",
    destination_core_hash: entry.nativeIdentity.to,
  })),
});

describe("Prisma 8 baseline draft", () => {
  const prisma8 = async () => {
    const created = await project({
      migrationTool: PRISMA8_TOOL,
      migrationDirectory: "migrations",
      files: { "app/change_a/migration.json": "{}\n" },
    });
    tools.prisma8Source = {
      entries: PRISMA8_ENTRIES,
      binding: { kind: "prisma8", profileHash: hash("c") },
    };
    return created;
  };

  it("runs the whole compiled graph with Prisma 8 and drafts the ledger it recorded", async () => {
    const { root, loaded } = await prisma8();
    expect(isDraftable(loaded)).toBe(true);
    // Its baseline holds the whole graph, so only the newest migration is a choice.
    expect(await draftableMigrations(loaded)).toEqual(["change_b"]);
    const partial = await refusal(
      draftPostgresqlBaseline(loaded, { through: "change_a", write: false }),
    );
    expect(partial.code).toBe("BASELINE_DRAFT_PRISMA8_PARTIAL");
    expect(partial.message).toContain("its newest migration, change_b");
    expect(database.calls).toBe(0);

    database.runSql = (sql) => {
      expect(sql).toBe(PRISMA8_LEDGER_SQL);
      return `${JSON.stringify(prisma8Ledger())}\n`;
    };
    const preview = await draftPostgresqlBaseline(loaded, {
      through: "app/change_b",
      write: false,
    });
    expect(preview).toMatchObject({
      migrationTool: "prisma8",
      through: "change_b",
      ledger: [{ filename: "change_a" }, { filename: "change_b" }],
      laterMigrations: [],
      ledgerFile: { action: "create" },
    });
    // As in a rehearsal, prerequisites run before the tool, which gets the project's
    // compiled migrations and contract and a private runner folder.
    expect(database.events).toEqual(["prepare", "deploy"]);
    const [deploy] = tools.prisma8;
    expect(deploy).toMatchObject({
      phase: "baseline",
      projectRoot: root,
      directory: join(root, "migrations"),
      contractFile: join(root, "src/prisma/contract.json"),
      entries: PRISMA8_ENTRIES,
      databaseUrl: "postgresql://postgres:draft@127.0.0.1:54321/postgres",
    });
    expect(
      deploy.runtimeWorkdir.startsWith(
        join(root, ".rehearsal/runtime/baseline-draft-"),
      ),
    ).toBe(true);
    expect(existsSync(join(root, ".rehearsal"))).toBe(false);
    expect(database.schemaSql).toContain("'prisma_contract'");
    expect(renderBaselineDraft(preview)).toContain(
      "Prisma 8 PostgreSQL baseline draft through change_b (preview)",
    );

    await draftPostgresqlBaseline(loaded, { through: "change_b", write: true });
    const ledger = JSON.parse(
      await readFile(join(root, "rehearsal/migration-ledger.json"), "utf8"),
    );
    expect(ledger.ledger.map((row) => row.migration_name)).toEqual([
      "change_a",
      "change_b",
    ]);
    expect(ledger.ledger[0].origin_core_hash).toBeNull();
    const policy = JSON.parse(
      await readFile(join(root, "rehearsal/sanitization-policy.json"), "utf8"),
    );
    expect(policy.migrationCutoff).toEqual(PRISMA8_ENTRIES[1].nativeIdentity);
    expect(() => validateRuntimeSanitizationPolicy(policy)).not.toThrow();
    const again = await draftPostgresqlBaseline(loaded, {
      through: "change_b",
      write: false,
    });
    expect(again.ledgerFile.action).toBe("unchanged");
  });

  it("writes nothing when Prisma 8 fails or records less than the whole graph", async () => {
    const { root, loaded } = await prisma8();
    tools.failure = new Error("Prisma 8 compiled migrate failed.");
    const failed = await refusal(
      draftPostgresqlBaseline(loaded, { through: "change_b", write: true }),
    );
    expect(failed.code).toBe("BASELINE_DRAFT_MIGRATION_FAILED");
    expect(failed.message).toContain(
      "Prisma 8 could not apply your migrations",
    );
    tools.failure = null;
    const first = prisma8Ledger();
    database.runSql = () =>
      JSON.stringify({
        marker: { ...first.marker, core_hash: hash("a") },
        ledger: first.ledger.slice(0, 1),
      });
    const partial = await refusal(
      draftPostgresqlBaseline(loaded, { through: "change_b", write: true }),
    );
    expect(partial.code).toBe("BASELINE_DRAFT_LEDGER_MISMATCH");
    expect(existsSync(join(root, ".rehearsal"))).toBe(false);
    expect(existsSync(join(root, "rehearsal"))).toBe(false);
  });
});
