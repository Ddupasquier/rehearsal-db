/**
 * Prove `baseline draft` on a disposable Supabase project with the installed package:
 * preview, write, create the baseline, then reset and verify it, which compares the
 * drafted ledger with the statements the Supabase CLI records for the runtime.
 */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { removeBaselineArtifactRoot } from "../../../dist/src/baseline/artifact.mjs";
import { findAvailableRehearsalPorts } from "../../../dist/src/project/setup.mjs";
import { installCandidateArtifact } from "../scenarios/artifact.mjs";
import {
  executeInstalledCli,
  executeInstalledCliOrThrow,
  runScenarioCommand,
} from "../scenarios/process.mjs";

const THROUGH = "20260101000000_create_store.sql";
const LATER = "20260101000100_add_order_notes.sql";
const SCHEMA = `create table public.customers (
  id bigint generated always as identity primary key,
  owner_id uuid references auth.users (id),
  email text not null unique,
  tier text not null default 'free' check (tier in ('free', 'pro'))
);
create table public.plans (code text primary key, name text not null);
insert into public.plans (code, name) values ('basic', 'Basic'), ('team', 'Team');
create table public.orders (
  id uuid primary key default gen_random_uuid(),
  customer_id bigint not null references public.customers (id),
  plan_code text not null references public.plans (code),
  total numeric(10, 2) not null check (total >= 0)
);
insert into storage.buckets (id, name, public)
values ('draft-assets', 'draft-assets', false);
`;

export async function proveSupabaseBaselineDraft({
  artifact,
  fixtureSource,
  temporaryRoot,
  projectId,
}) {
  const cwd = join(temporaryRoot, "draft-project");
  const id = `${projectId}-d`;
  const ports = await findAvailableRehearsalPorts();
  await cp(fixtureSource, cwd, { recursive: true });
  await rm(join(cwd, "rehearsal"), { recursive: true, force: true });
  await rm(join(cwd, "supabase/migrations"), { recursive: true, force: true });
  await mkdir(join(cwd, "supabase/migrations"), { recursive: true });
  await writeFile(join(cwd, "supabase/migrations", THROUGH), SCHEMA);
  await writeFile(
    join(cwd, "supabase/migrations", LATER),
    "alter table public.orders add column notes text;\n",
  );
  const replacements = new Map([
    ["rehearsal-fixture", id],
    ["59320", String(ports.shadow)],
    ["59321", String(ports.api)],
    ["59322", String(ports.database)],
    ["59323", String(ports.studio)],
    ["59324", String(ports.smtp)],
    ["59329", String(ports.pooler)],
  ]);
  for (const path of ["rehearsal.config.mjs", "supabase/config.toml"]) {
    let source = await readFile(join(cwd, path), "utf8");
    for (const [current, replacement] of replacements)
      source = source.replaceAll(current, replacement);
    // A first baseline has no runtime or identity policy yet.
    source = source
      .replace(/^\s*runtimePolicy: .*\n/mu, "")
      .replace(/^\s*identityPolicy: .*\n/mu, "");
    await writeFile(join(cwd, path), source);
  }
  installCandidateArtifact(cwd, artifact);
  const data = (args, label) =>
    JSON.parse(
      executeInstalledCliOrThrow({ cwd, args: [...args, "--json"], label })
        .stdout,
    ).data;
  const draftResources = () =>
    [
      ["ps", "--all", "--format", "{{.Names}}"],
      ["volume", "ls", "--format", "{{.Name}}"],
      ["network", "ls", "--format", "{{.Name}}"],
    ]
      .map((command) =>
        runScenarioCommand(
          "docker",
          [
            ...command,
            "--filter",
            `label=com.supabase.cli.project=${id}-draft`,
          ],
          { cwd },
        ).trim(),
      )
      .filter(Boolean)
      .join("\n");
  let failed = true;
  try {
    const preview = data(
      ["baseline", "draft", "--through=20260101000000"],
      "Supabase baseline draft preview",
    );
    assert.equal(preview.target, "supabase");
    assert.equal(preview.through, THROUGH);
    assert.deepEqual(preview.laterMigrations, [LATER]);
    assert.deepEqual(
      preview.tables.map((table) => [table.name, table.rowCount, table.seeded]),
      [
        ["customers", 3, false],
        ["orders", 3, false],
        ["plans", 2, true],
      ],
    );
    assert.equal(preview.rowCount, 8);
    assert.equal(existsSync(join(cwd, "rehearsal")), false);
    assert.equal(draftResources(), "", "the preview left its stack behind");

    data(
      ["baseline", "draft", "--through=20260101000000", "--write"],
      "Supabase baseline draft write",
    );
    assert.equal(draftResources(), "", "the write left its stack behind");
    const ledger = JSON.parse(
      await readFile(join(cwd, "rehearsal/migration-ledger.json"), "utf8"),
    );
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].version, "20260101000000");
    assert.equal(ledger[0].name, "create_store");
    assert.ok(
      ledger[0].statements.length > 1,
      "the ledger must hold the statements the Supabase CLI recorded",
    );
    const records = (
      await readFile(join(cwd, "rehearsal/synthetic-data.ndjson"), "utf8")
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(records.length, 8);
    assert.ok(
      records
        .filter((record) => record.table === "customers")
        .every((record) => typeof record.row.owner_id === "string"),
      "customers must reference the draft's synthetic Auth users",
    );
    const policy = JSON.parse(
      await readFile(join(cwd, "rehearsal/sanitization-policy.json"), "utf8"),
    );
    assert.deepEqual(
      policy.tables
        .find((table) => table.name === "customers")
        .columns.find((column) => column.name === "owner_id").foreignKey,
      { schema: "auth", table: "users", column: "id" },
    );

    const baseline = data(
      [
        "baseline",
        "create",
        "--records=rehearsal/synthetic-data.ndjson",
        "--ledger=rehearsal/migration-ledger.json",
      ],
      "Supabase baseline create from the draft",
    );
    assert.equal(baseline.rowCount, 8);
    data(["reset"], "reset the drafted Supabase baseline");
    data(["verify"], "verify the drafted Supabase baseline");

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
      ledgerStatements: ledger[0].statements.length,
      baselineRows: baseline.rowCount,
      verified: true,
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
      assert.equal(draftResources(), "", "a draft stack was left behind");
  }
}
