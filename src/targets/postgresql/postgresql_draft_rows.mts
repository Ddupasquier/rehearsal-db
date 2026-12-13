/**
 * Synthetic rows for the PostgreSQL `baseline draft`. Values come from column types,
 * names and a row number; foreign keys point at rows the parent table really has.
 * The SQL runs only in the draft's own throwaway database.
 */
import {
  namedSyntheticText,
  syntheticDay,
} from "../../baseline/synthetic_text.mjs";

export const POSTGRESQL_DRAFT_ROWS_PER_TABLE = 3;
/** Rows a migration may seed into one table before the draft refuses. */
export const POSTGRESQL_DRAFT_SEEDED_ROW_LIMIT = 10_000;

export interface PostgresqlDraftColumn {
  readonly name: string;
  /** format_type() text, usable as a cast. */
  readonly type: string;
  /** The base type's name after resolving a domain, for example int4 or text. */
  readonly base: string;
  /** pg_type.typcategory of the base type. */
  readonly category: string;
  readonly nullable: boolean;
  readonly hasDefault: boolean;
  /** pg_attribute.attidentity: "a" always, "d" by default, "" none. */
  readonly identity: "" | "a" | "d";
  readonly generated: boolean;
  readonly maxLength: number | null;
  readonly enumValues: readonly string[];
}
export interface PostgresqlDraftForeignKey {
  readonly columns: readonly string[];
  readonly refSchema: string;
  readonly refTable: string;
  readonly refColumns: readonly string[];
}
export interface PostgresqlDraftSchemaTable {
  readonly schema: string;
  readonly name: string;
  readonly seededRows: number;
  readonly columns: readonly PostgresqlDraftColumn[];
  readonly primaryKey: readonly string[];
  readonly foreignKeys: readonly PostgresqlDraftForeignKey[];
  readonly checks: readonly string[];
}

/** Schemas the Supabase platform owns; a draft adds rows only to the project's own. */
export const SUPABASE_MANAGED_SCHEMAS = Object.freeze([
  "_analytics",
  "_realtime",
  "_supavisor",
  "auth",
  "cron",
  "extensions",
  "graphql",
  "graphql_public",
  "net",
  "pgbouncer",
  "pgmq",
  "pgsodium",
  "pgsodium_masks",
  "pgtle",
  "realtime",
  "storage",
  "supabase_functions",
  "supabase_migrations",
  "vault",
]);

/**
 * One JSON document describing every user table the migrations created, outside
 * `excludedSchemas` and `excludedTables` (plain lowercase names; tables as
 * `schema.table`). A migration tool's own ledger tables are excluded this way.
 */
export const postgresqlDraftSchemaSql = (
  excludedSchemas: readonly string[] = [],
  excludedTables: readonly string[] = [],
) => {
  if (
    !excludedSchemas.every((schema) => /^[a-z_][a-z0-9_]{0,62}$/u.test(schema))
  )
    throw new Error("A draft schema exclusion is not a plain schema name.");
  if (
    !excludedTables.every((table) =>
      /^[a-z_][a-z0-9_]{0,62}\.[a-z_][a-z0-9_]{0,62}$/u.test(table),
    )
  )
    throw new Error(
      "A draft table exclusion is not a plain schema.table name.",
    );
  const excluded = [
    "pg_catalog",
    "information_schema",
    "rehearsal_internal",
    ...excludedSchemas,
  ]
    .map((schema) => `'${schema}'`)
    .join(", ");
  const tables = excludedTables.length
    ? `\n    and (n.nspname || '.' || c.relname) not in (${excludedTables.map((table) => `'${table}'`).join(", ")})`
    : "";
  return `with rels as (
  select c.oid, n.nspname as schema_name, c.relname as table_name
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p') and not c.relispartition
    and n.nspname not in (${excluded})${tables}
    and n.nspname not like 'pg\\_toast%' and n.nspname not like 'pg\\_temp%'
    and not exists (
      select 1 from pg_catalog.pg_depend d
      where d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass
        and d.objid = c.oid and d.deptype = 'e')
)
select coalesce(json_agg(json_build_object(
  'schema', r.schema_name,
  'name', r.table_name,
  'columns', (select coalesce(json_agg(json_build_object(
      'name', a.attname,
      'type', pg_catalog.format_type(a.atttypid, a.atttypmod),
      'base', bt.typname,
      'category', bt.typcategory,
      'nullable', not a.attnotnull and not coalesce(t.typnotnull, false),
      'hasDefault', a.atthasdef,
      'identity', a.attidentity,
      'generated', a.attgenerated <> '',
      'maxLength', case when bt.typname in ('varchar', 'bpchar') and a.atttypmod > 4
        then a.atttypmod - 4 end,
      'enumValues', (select coalesce(json_agg(e.enumlabel order by e.enumsortorder), '[]')
        from pg_catalog.pg_enum e where e.enumtypid = bt.oid)
    ) order by a.attnum), '[]')
    from pg_catalog.pg_attribute a
    join pg_catalog.pg_type t on t.oid = a.atttypid
    join pg_catalog.pg_type bt on bt.oid = case when t.typtype = 'd' then t.typbasetype else t.oid end
    where a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped),
  'primaryKey', (select coalesce(json_agg(a.attname order by k.ord), '[]')
    from pg_catalog.pg_constraint co
    cross join unnest(co.conkey) with ordinality k(attnum, ord)
    join pg_catalog.pg_attribute a on a.attrelid = co.conrelid and a.attnum = k.attnum
    where co.conrelid = r.oid and co.contype = 'p'),
  'foreignKeys', (select coalesce(json_agg(json_build_object(
      'columns', (select json_agg(a.attname order by k.ord)
        from unnest(co.conkey) with ordinality k(attnum, ord)
        join pg_catalog.pg_attribute a on a.attrelid = co.conrelid and a.attnum = k.attnum),
      'refSchema', rn.nspname,
      'refTable', rc.relname,
      'refColumns', (select json_agg(a.attname order by k.ord)
        from unnest(co.confkey) with ordinality k(attnum, ord)
        join pg_catalog.pg_attribute a on a.attrelid = co.confrelid and a.attnum = k.attnum)
    ) order by co.conname), '[]')
    from pg_catalog.pg_constraint co
    join pg_catalog.pg_class rc on rc.oid = co.confrelid
    join pg_catalog.pg_namespace rn on rn.oid = rc.relnamespace
    where co.conrelid = r.oid and co.contype = 'f'),
  'checks', (select coalesce(json_agg(pg_catalog.pg_get_constraintdef(co.oid) order by co.conname), '[]')
    from pg_catalog.pg_constraint co where co.conrelid = r.oid and co.contype = 'c')
) order by r.schema_name, r.table_name), '[]')::text
from rels r;`;
};
/** The plain PostgreSQL draft's schema query. */
export const POSTGRESQL_DRAFT_SCHEMA_SQL = postgresqlDraftSchemaSql();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const invalidSchema = () =>
  new Error("The draft database described its tables in an unexpected form.");

/** Validate the introspection output field by field; it is ours, but still bounded. */
export const parsePostgresqlDraftSchema = (
  text: string,
): PostgresqlDraftSchemaTable[] => {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw invalidSchema();
  }
  if (!Array.isArray(value) || value.length > 1000) throw invalidSchema();
  return value.map((table): PostgresqlDraftSchemaTable => {
    if (
      !isRecord(table) ||
      typeof table.schema !== "string" ||
      typeof table.name !== "string" ||
      !Array.isArray(table.columns) ||
      table.columns.length > 1600 ||
      !strings(table.primaryKey) ||
      !Array.isArray(table.foreignKeys) ||
      !strings(table.checks)
    )
      throw invalidSchema();
    return {
      schema: table.schema,
      name: table.name,
      seededRows: 0,
      primaryKey: table.primaryKey,
      checks: table.checks,
      columns: table.columns.map((column): PostgresqlDraftColumn => {
        if (
          !isRecord(column) ||
          typeof column.name !== "string" ||
          typeof column.type !== "string" ||
          typeof column.base !== "string" ||
          typeof column.category !== "string" ||
          typeof column.nullable !== "boolean" ||
          typeof column.hasDefault !== "boolean" ||
          !["", "a", "d"].includes(column.identity as string) ||
          typeof column.generated !== "boolean" ||
          !(
            column.maxLength === null || Number.isSafeInteger(column.maxLength)
          ) ||
          !strings(column.enumValues)
        )
          throw invalidSchema();
        return {
          name: column.name,
          type: column.type,
          base: column.base,
          category: column.category,
          nullable: column.nullable,
          hasDefault: column.hasDefault,
          identity: column.identity as "" | "a" | "d",
          generated: column.generated,
          maxLength: column.maxLength as number | null,
          enumValues: column.enumValues,
        };
      }),
      foreignKeys: table.foreignKeys.map((key): PostgresqlDraftForeignKey => {
        if (
          !isRecord(key) ||
          !strings(key.columns) ||
          typeof key.refSchema !== "string" ||
          typeof key.refTable !== "string" ||
          !strings(key.refColumns) ||
          key.columns.length !== key.refColumns.length ||
          key.columns.length === 0
        )
          throw invalidSchema();
        return {
          columns: key.columns,
          refSchema: key.refSchema,
          refTable: key.refTable,
          refColumns: key.refColumns,
        };
      }),
    };
  });
};

export const quoteIdentifier = (value: string) =>
  `"${value.replaceAll('"', '""')}"`;
const quoteLiteral = (value: string) => `'${value.replaceAll("'", "''")}'`;
export const relation = (table: { schema: string; name: string }) =>
  `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`;
export const tableKey = (table: { schema: string; name: string }) =>
  table.schema === "public" ? table.name : `${table.schema}.${table.name}`;

/** Rows the migrations left in each table, counted up to one past the limit. */
export const buildPostgresqlDraftCountSql = (
  tables: readonly PostgresqlDraftSchemaTable[],
) =>
  // VALUES, not json_build_array: a function call takes at most 100 arguments.
  `select coalesce(json_agg(counted.rows order by counted.position), '[]')::text from (values ${tables
    .map(
      (table, index) =>
        `(${index}, (select count(*) from (select 1 from ${relation(table)} limit ${POSTGRESQL_DRAFT_SEEDED_ROW_LIMIT + 1}) limited))`,
    )
    .join(", ")}) counted(position, rows);`;

export const withSeededRows = (
  tables: readonly PostgresqlDraftSchemaTable[],
  text: string,
): PostgresqlDraftSchemaTable[] => {
  let counts: unknown;
  try {
    counts = JSON.parse(text);
  } catch {
    throw invalidSchema();
  }
  if (
    !Array.isArray(counts) ||
    counts.length !== tables.length ||
    !counts.every((count) => Number.isSafeInteger(count) && count >= 0)
  )
    throw invalidSchema();
  return tables.map((table, index) => ({
    ...table,
    seededRows: counts[index] as number,
  }));
};

/** Parents before children; a cycle keeps the remaining tables in name order. */
export const postgresqlInsertionOrder = (
  tables: readonly PostgresqlDraftSchemaTable[],
) => {
  const byKey = new Map(tables.map((table) => [tableKey(table), table]));
  const ordered: PostgresqlDraftSchemaTable[] = [];
  const visited = new Set<string>();
  const visit = (table: PostgresqlDraftSchemaTable) => {
    const key = tableKey(table);
    if (visited.has(key)) return;
    visited.add(key);
    for (const foreignKey of table.foreignKeys) {
      const parent = byKey.get(
        tableKey({ schema: foreignKey.refSchema, name: foreignKey.refTable }),
      );
      if (parent && parent !== table) visit(parent);
    }
    ordered.push(table);
  };
  for (const table of tables) visit(table);
  return ordered;
};

/** Values a single-column CHECK allows, as `col = ANY (ARRAY[...])` or `col = '...'`. */
export const checkAllowedValues = (
  checks: readonly string[],
  column: string,
): string[] => {
  const name = `(?:${column.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}|"${column.replaceAll('"', '""').replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}")`;
  const literal = /'((?:[^']|'')*)'/gu;
  for (const check of checks) {
    const any = new RegExp(
      `^CHECK \\(\\(*${name}\\)?(?:::[a-z ]+)? = ANY \\(\\(?ARRAY\\[(.*)\\]\\)`,
      "u",
    ).exec(check);
    const equal = new RegExp(
      `^CHECK \\(\\(*${name}\\)?(?:::[a-z ]+)? = ('(?:[^']|'')*')`,
      "u",
    ).exec(check);
    const list = any?.[1] ?? equal?.[1];
    if (list)
      return [...list.matchAll(literal)].map((match) =>
        match[1]!.replaceAll("''", "'"),
      );
  }
  return [];
};

/** Shorten text to a declared length; it still ends with the row number, so rows differ. */
const fit = (text: string, maxLength: number | null, row: number) => {
  if (maxLength === null || text.length <= maxLength) return text;
  const suffix = String(row);
  return suffix.length >= maxLength
    ? suffix.slice(-maxLength)
    : `${text.slice(0, maxLength - suffix.length)}${suffix}`;
};

/** A literal for one generated value, cast to the column's type, or null if unknown. */
export const postgresqlValueLiteral = (
  table: PostgresqlDraftSchemaTable,
  column: PostgresqlDraftColumn,
  row: number,
): string | null => {
  const cast = (text: string) => `${quoteLiteral(text)}::${column.type}`;
  const allowed = checkAllowedValues(table.checks, column.name);
  if (allowed.length) return cast(allowed[(row - 1) % allowed.length]!);
  if (column.enumValues.length)
    return cast(column.enumValues[(row - 1) % column.enumValues.length]!);
  if (column.category === "A") return cast("{}");
  switch (column.base) {
    case "int2":
    case "int4":
    case "int8":
    case "numeric":
    case "float4":
    case "float8":
    case "money":
    case "oid":
      return cast(String(row));
    case "bool":
      return cast(row % 2 === 1 ? "true" : "false");
    case "uuid":
      return cast(`00000000-0000-4000-8000-${String(row).padStart(12, "0")}`);
    case "json":
    case "jsonb":
      return cast(JSON.stringify({ synthetic: row }));
    case "date":
      return cast(`2026-01-${syntheticDay(row)}`);
    case "timestamp":
    case "timestamptz":
      return cast(`2026-01-${syntheticDay(row)} 00:00:00+00`);
    case "time":
    case "timetz":
      return cast(`12:${String(row % 60).padStart(2, "0")}:00`);
    case "interval":
      return cast(`${row} days`);
    case "bytea":
      return cast(`\\x${(row % 256).toString(16).padStart(2, "0")}`);
    case "inet":
      return cast(`192.0.2.${row % 256}`);
    case "cidr":
      return cast(`198.51.100.${(row * 8) % 256}/29`);
    case "macaddr":
      return cast(
        `08:00:2b:01:02:${(row % 256).toString(16).padStart(2, "0")}`,
      );
  }
  if (column.category === "S") {
    const named = namedSyntheticText(table.name, column.name, row);
    return cast(fit(named ?? `${column.name} ${row}`, column.maxLength, row));
  }
  return null;
};

/**
 * One DO block per row: the full row first, then only its required columns, and no
 * row when neither satisfies the table's constraints. Each block is its own
 * subtransaction, so a refused row leaves nothing behind.
 */
export const buildPostgresqlDraftInsertSql = (
  tables: readonly PostgresqlDraftSchemaTable[],
  rowsPerTable = POSTGRESQL_DRAFT_ROWS_PER_TABLE,
): string => {
  const statements: string[] = [];
  for (const table of postgresqlInsertionOrder(tables)) {
    if (table.seededRows > 0) continue;
    const referenced = new Map<string, number>();
    table.foreignKeys.forEach((key, index) =>
      key.columns.forEach((column) => referenced.set(column, index)),
    );
    const writable = table.columns.filter(
      (column) =>
        !column.generated &&
        column.identity === "" &&
        (!column.hasDefault || referenced.has(column.name)),
    );
    const required = writable.filter(
      (column) => !column.nullable || table.primaryKey.includes(column.name),
    );
    for (let row = 1; row <= rowsPerTable; row += 1) {
      const insert = (columns: readonly PostgresqlDraftColumn[]) => {
        const keys = [
          ...new Set(
            columns
              .map((column) => referenced.get(column.name))
              .filter((index): index is number => index !== undefined),
          ),
        ];
        const values = columns.map((column) => {
          const index = referenced.get(column.name);
          if (index === undefined)
            return postgresqlValueLiteral(table, column, row) ?? "null";
          const key = table.foreignKeys[index]!;
          return `parent_${index}.${quoteIdentifier(key.refColumns[key.columns.indexOf(column.name)]!)}`;
        });
        const parents = keys.map((index) => {
          const key = table.foreignKeys[index]!;
          const refColumns = key.refColumns.map(quoteIdentifier).join(", ");
          return ` left join lateral (select ${refColumns} from (select ${refColumns}, row_number() over (order by ${refColumns}) as rehearsal_row, count(*) over () as rehearsal_rows from ${relation({ schema: key.refSchema, name: key.refTable })} where ${key.refColumns.map((name) => `${quoteIdentifier(name)} is not null`).join(" and ")}) candidates where rehearsal_row = (${row - 1} % rehearsal_rows) + 1) parent_${index} on true`;
        });
        return columns.length
          ? `insert into ${relation(table)} (${columns.map((column) => quoteIdentifier(column.name)).join(", ")}) select ${values.join(", ")} from (select 1) rehearsal_base${parents.join("")};`
          : `insert into ${relation(table)} default values;`;
      };
      statements.push(`do $rehearsal_draft$ begin
  begin
    ${insert(writable)}
  exception when others then
    begin
      ${insert(required)}
    exception when others then null;
    end;
  end;
end $rehearsal_draft$;`);
    }
  }
  return statements.join("\n");
};

/**
 * One NDJSON record per row, built by PostgreSQL itself so numbers, times and bytes
 * keep their exact text. Generated columns are left out; restore never writes them.
 */
export const buildPostgresqlDraftRecordsSql = (
  tables: readonly PostgresqlDraftSchemaTable[],
) =>
  tables
    .map((table) => {
      const generated = table.columns
        .filter((column) => column.generated)
        .map((column) => quoteLiteral(column.name));
      const order = table.primaryKey.length
        ? ` order by ${table.primaryKey.map(quoteIdentifier).join(", ")}`
        : "";
      const row = generated.length
        ? `to_jsonb(source) - array[${generated.join(", ")}]::text[]`
        : "to_jsonb(source)";
      const head =
        table.schema === "public"
          ? `'table', ${quoteLiteral(table.name)}`
          : `'schema', ${quoteLiteral(table.schema)}, 'table', ${quoteLiteral(table.name)}`;
      return `select json_build_object(${head}, 'row', ${row})::text from (select * from ${relation(table)}${order} limit ${POSTGRESQL_DRAFT_SEEDED_ROW_LIMIT}) source;`;
    })
    .join("\n");
