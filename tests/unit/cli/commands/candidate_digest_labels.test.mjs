import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createAndActivateBaseline } from "../../../../dist/src/baseline/artifact.mjs";

const roots = [];
const cli = join(process.cwd(), "dist/src/cli/rehearsal.mjs");
const configuration = pathToFileURL(
  join(process.cwd(), "dist/src/project/configuration.mjs"),
).href;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const historical = "20260101000000_create_widgets.sql";
const policy = JSON.stringify({
  policyVersion: 1,
  migrationCutoff: "20260101000000",
  tables: [
    {
      name: "widgets",
      sourceRows: "STREAM AND SANITIZE",
      columns: [
        {
          name: "id",
          action: "KEEP",
          generated: "NEVER",
          identity: "NO",
          foreignKey: null,
        },
      ],
    },
  ],
});

/** One PostgreSQL target in `folder` with one pending migration and, unless told otherwise, an active baseline. */
const addTarget = async (
  root,
  folder,
  { name, port, candidate, extra = "", baseline = true },
) => {
  const base = folder ? `${folder}/` : "";
  const migrations = join(root, base, "database/migrations");
  await mkdir(migrations, { recursive: true });
  await writeFile(join(root, base, "policy.json"), policy);
  await writeFile(
    join(migrations, historical),
    "create table public.widgets(id integer);\n",
  );
  await writeFile(join(migrations, "20260101000100_change.sql"), candidate);
  if (baseline)
    await createAndActivateBaseline({
      artifactRoot: join(root, base, ".rehearsal"),
      generationId: "20260101T000000Z-aaaaaaaaaaaa",
      records: [{ table: "widgets", row: { id: 1 } }],
      metadata: {
        migrationCutoff: "20260101000000",
        migrationHistorySha256: "a".repeat(64),
        sanitizationPolicySha256: digest(policy),
      },
      expectedTables: ["widgets"],
      migrationFiles: [
        {
          filename: historical,
          content: "create table public.widgets(id integer);\n",
        },
      ],
    });
  return `import {defineRehearsalConfig} from ${JSON.stringify(configuration)};
export default defineRehearsalConfig({schemaVersion:1,project:{name:${JSON.stringify(name)}},${extra}postgresql:{migrationDirectory:"${base}database/migrations",runtimeWorkdir:"${base}.rehearsal/runtime",image:"postgres:17-alpine",database:"postgres",user:"postgres"},baseline:{artifactDirectory:"${base}.rehearsal",sanitizationPolicy:"${base}policy.json"},application:{${folder ? `environmentFile:"${base}.rehearsal/runtime.env",` : ""}startCommand:"node no-start.mjs",proofCommand:"node no-proof.mjs"},runtime:{target:"postgresql",applicationUrl:"http://127.0.0.1:5275",projectId:${JSON.stringify(name)},databasePort:${port}}});`;
};

const project = async ({ dependent, dependentBaseline = true }) => {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-digest-labels-"));
  roots.push(root);
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ name: "synthetic-digests" }),
  );
  if (dependent)
    await writeFile(
      join(root, "publication.config.mjs"),
      await addTarget(root, "publication", {
        name: "synthetic-publication",
        port: 59433,
        candidate: "alter table public.widgets add column label text;\n",
        baseline: dependentBaseline,
      }),
    );
  await writeFile(
    join(root, "rehearsal.config.mjs"),
    await addTarget(root, "", {
      name: "synthetic-digests",
      port: 59432,
      candidate: "alter table public.widgets add column size integer;\n",
      extra: dependent
        ? 'dependentTargets:[{name:"publication",configPath:"publication.config.mjs"}],'
        : "",
    }),
  );
  return root;
};

const launch = (root, ...args) =>
  spawnSync(process.execPath, [cli, ...args], {
    cwd: root,
    env: { ...process.env, PATH: "" },
    encoding: "utf8",
    timeout: 10000,
  });
const rehearsal = (root, ...args) => {
  const result = launch(root, ...args);
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
};
const json = (root, ...args) =>
  JSON.parse(rehearsal(root, ...args, "--json")).data;

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("candidate digest labels", () => {
  it("names the digest run takes in candidates and inspect migrations when a project has dependent targets", async () => {
    const root = await project({ dependent: true });
    const combined = json(root, "candidates").candidateSha256;
    const inspected = json(root, "inspect", "migrations");
    expect(inspected.combinedCandidateSha256).toBe(combined);
    expect(inspected.candidateSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(inspected.candidateSha256).not.toBe(combined);

    expect(rehearsal(root, "candidates", "--plain")).toContain(
      `Combined digest for run --confirm-candidates: ${combined}`,
    );
    const migrations = rehearsal(root, "inspect", "migrations", "--plain");
    expect(migrations).toContain(
      `Primary target candidate digest: ${inspected.candidateSha256}`,
    );
    expect(migrations).toContain(
      `Combined digest for run --confirm-candidates: ${combined}`,
    );
    expect(migrations).not.toMatch(/^Candidate digest:/mu);
  });

  it("still reports the primary target when a dependent target cannot be inspected", async () => {
    const root = await project({ dependent: true, dependentBaseline: false });
    expect(launch(root, "candidates", "--json").status).not.toBe(0);
    const inspected = json(root, "inspect", "migrations");
    expect(inspected.candidateSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(inspected.combinedCandidateSha256).toBeNull();

    const migrations = rehearsal(root, "inspect", "migrations", "--plain");
    expect(migrations).toContain(
      `Primary target candidate digest: ${inspected.candidateSha256}`,
    );
    expect(migrations).toContain(
      "Combined digest for run --confirm-candidates: unavailable until every target can be inspected; run rehearsal candidates to see why",
    );
  });

  it("keeps one candidate digest when the project has one target", async () => {
    const root = await project({ dependent: false });
    const { candidateSha256 } = json(root, "candidates");
    const inspected = json(root, "inspect", "migrations");
    expect(inspected.candidateSha256).toBe(candidateSha256);
    expect(inspected).not.toHaveProperty("combinedCandidateSha256");

    expect(rehearsal(root, "candidates", "--plain")).toContain(
      `Candidate digest: ${candidateSha256}`,
    );
    const migrations = rehearsal(root, "inspect", "migrations", "--plain");
    expect(migrations).toContain(`Candidate digest: ${candidateSha256}`);
    expect(migrations).not.toContain("Combined digest");
  });
});
