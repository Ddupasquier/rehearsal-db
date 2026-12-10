/**
 * Prove `baseline draft` on a disposable plain PostgreSQL project with the installed
 * package: preview, write, create the baseline and restore it into a real runtime.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { removeBaselineArtifactRoot } from "../../../dist/src/baseline/artifact.mjs";
import { installCandidateArtifact } from "../scenarios/artifact.mjs";
import {
  executeInstalledCli,
  executeInstalledCliOrThrow,
  runScenarioCommand,
} from "../scenarios/process.mjs";

const THROUGH = "20260101000000_create_store.sql";
const LATER = "20260101000100_add_order_notes.sql";
const SCHEMA = `create type public.order_status as enum ('pending', 'paid', 'shipped');
create table public.customers (
  id bigint generated always as identity primary key,
  email varchar(120) not null unique,
  full_name text not null,
  tier text not null default 'free' check (tier in ('free', 'pro')),
  created_at timestamptz not null default now()
);
create table public.countries (code char(2) primary key, name text not null);
insert into public.countries (code, name) values ('US', 'United States'), ('CA', 'Canada');
create table public.orders (
  id uuid primary key,
  customer_id bigint not null references public.customers (id),
  country_code char(2) references public.countries (code),
  status public.order_status not null,
  total numeric(10, 2) not null check (total >= 0),
  metadata jsonb,
  total_cents bigint generated always as ((total * 100)::bigint) stored,
  placed_on date not null
);
create schema billing;
create table billing.invoices (
  id serial primary key,
  order_id uuid not null references public.orders (id),
  amount numeric(10, 2) not null
);
create table public."LegacyImport" (id integer primary key);
`;

export async function provePostgresqlBaselineDraft({
  artifact,
  fixtureSource,
  temporaryRoot,
  projectId,
  databasePort,
}) {
  const cwd = join(temporaryRoot, "draft-project");
  const id = `${projectId}-draft`;
  await cp(fixtureSource, cwd, { recursive: true });
  await rm(join(cwd, "rehearsal"), { recursive: true, force: true });
  await rm(join(cwd, "database/migrations"), { recursive: true, force: true });
  await mkdir(join(cwd, "database/migrations"), { recursive: true });
  await writeFile(join(cwd, "database/migrations", THROUGH), SCHEMA);
  await writeFile(
    join(cwd, "database/migrations", LATER),
    "alter table public.orders add column notes text;\n",
  );
  const configPath = join(cwd, "rehearsal.config.mjs");
  await writeFile(
    configPath,
    (await readFile(configPath, "utf8"))
      .replaceAll("rehearsal-postgresql-fixture", id)
      .replace("databasePort: 59422", `databasePort: ${databasePort}`),
  );
  installCandidateArtifact(cwd, artifact);
  const data = (args, label) =>
    JSON.parse(
      executeInstalledCliOrThrow({ cwd, args: [...args, "--json"], label })
        .stdout,
    ).data;
  const draftContainers = () =>
    runScenarioCommand(
      "docker",
      [
        "ps",
        "--all",
        "--filter",
        `label=com.rehearsal-db.project=${id}`,
        "--filter",
        "label=com.rehearsal-db.purpose=baseline-draft",
        "--format",
        "{{.Names}}",
      ],
      { cwd },
    ).trim();
  let failed = true;
  try {
    const preview = data(
      ["baseline", "draft", "--through=20260101000000"],
      "baseline draft preview",
    );
    assert.equal(preview.mode, "preview");
    assert.equal(preview.through, THROUGH);
    assert.deepEqual(preview.laterMigrations, [LATER]);
    assert.deepEqual(preview.skipped, ["LegacyImport"]);
    assert.deepEqual(
      preview.tables.map((table) => [table.name, table.rowCount, table.seeded]),
      [
        ["billing.invoices", 3, false],
        ["countries", 2, true],
        ["customers", 3, false],
        ["orders", 3, false],
      ],
    );
    assert.equal(preview.rowCount, 11);
    assert.equal(existsSync(join(cwd, "rehearsal")), false);
    assert.equal(draftContainers(), "", "the preview left its database behind");

    const written = data(
      ["baseline", "draft", "--through=20260101000000", "--write"],
      "baseline draft write",
    );
    assert.equal(written.mode, "written");
    assert.equal(draftContainers(), "", "the write left its database behind");
    const ledger = JSON.parse(
      await readFile(join(cwd, "rehearsal/migration-ledger.json"), "utf8"),
    );
    assert.deepEqual(ledger, [
      { version: "20260101000000", name: "create_store", statements: [SCHEMA] },
    ]);
    const records = (
      await readFile(join(cwd, "rehearsal/synthetic-data.ndjson"), "utf8")
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(records.length, 11);
    assert.ok(
      records
        .filter((record) => record.table === "orders")
        .every((record) => !("total_cents" in record.row)),
      "records must leave generated columns out",
    );
    const policy = JSON.parse(
      await readFile(join(cwd, "rehearsal/sanitization-policy.json"), "utf8"),
    );
    assert.equal(policy.migrationCutoff, "20260101000000");
    const orders = policy.tables.find((table) => table.name === "orders");
    assert.deepEqual(
      orders.columns.find((column) => column.name === "customer_id").foreignKey,
      { schema: "public", table: "customers", column: "id" },
    );
    assert.equal(
      orders.columns.find((column) => column.name === "total_cents").generated,
      "ALWAYS",
    );

    const baseline = data(
      [
        "baseline",
        "create",
        "--records=rehearsal/synthetic-data.ndjson",
        "--ledger=rehearsal/migration-ledger.json",
      ],
      "baseline create from the draft",
    );
    assert.equal(baseline.rowCount, 11);
    assert.equal(baseline.tableCount, 4);
    assert.equal(baseline.migrationCount, 1);
    data(["reset"], "reset from the drafted baseline");
    data(["verify"], "verify the drafted baseline");

    const again = executeInstalledCli({
      cwd,
      args: [
        "baseline",
        "draft",
        "--through=20260101000000",
        "--write",
        "--json",
      ],
    });
    assert.equal(again.status, 2);
    assert.equal(
      JSON.parse(again.stdout).error.code,
      "BASELINE_DRAFT_FILE_EXISTS",
    );
    failed = false;
    return {
      through: THROUGH,
      tables: preview.tables.length,
      rows: preview.rowCount,
      skipped: preview.skipped,
      baselineRows: baseline.rowCount,
      restored: true,
    };
  } finally {
    executeInstalledCli({ cwd, args: ["discard", "--json"] });
    // Baseline generations are read-only, so the caller's recursive rm cannot remove them.
    await removeBaselineArtifactRoot({
      artifactRoot: join(cwd, ".rehearsal"),
    }).catch((error) => {
      if (!failed) throw error;
    });
    // Report leftovers without hiding the failure that ended the proof.
    if (!failed)
      assert.equal(draftContainers(), "", "a draft database was left behind");
  }
}
