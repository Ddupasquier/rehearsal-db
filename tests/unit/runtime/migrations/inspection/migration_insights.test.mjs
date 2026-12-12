import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createAndActivateBaseline } from "../../../../../dist/src/baseline/artifact.mjs";
import {
  createMigrationInsightsInput,
  MIGRATION_INSIGHTS_LIMITS,
} from "../../../../../dist/src/runtime/migrations/inspection/migration_insights_input.mjs";
import {
  inspectMigrationInsights,
  renderMigrationInsights,
} from "../../../../../dist/src/runtime/migrations/inspection/migration_insights.mjs";
import { inspectMigrationReviewPlan } from "../../../../../dist/src/runtime/migrations/migration_plan.mjs";

const roots = [];
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const cli = join(process.cwd(), "dist/src/cli/rehearsal.mjs");
const configuration = pathToFileURL(
  join(process.cwd(), "dist/src/project/configuration.mjs"),
).href;
const makeWritable = async (path) => {
  await chmod(path, 0o700).catch(() => {});
  for (const entry of await readdir(path, { withFileTypes: true }).catch(
    () => [],
  )) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) await makeWritable(child);
    else if (!entry.isSymbolicLink()) await chmod(child, 0o600);
  }
};
const historical = {
  filename: "20260101000000_create_widgets.sql",
  content: "create table public.widgets(id integer);\n",
};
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
const activate = (artifactRoot, generationId, migrationFiles = [historical]) =>
  createAndActivateBaseline({
    artifactRoot,
    generationId,
    records: [{ table: "widgets", row: { id: 1 } }],
    metadata: {
      migrationCutoff: "20260101000000",
      migrationHistorySha256: "a".repeat(64),
      sanitizationPolicySha256: digest(policy),
    },
    expectedTables: ["widgets"],
    migrationFiles,
  });
const fixture = async (sql = "DROP TABLE public.widgets;") => {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-insights-"));
  roots.push(root);
  await mkdir(join(root, "database/migrations"), { recursive: true });
  await writeFile(join(root, "policy.json"), policy);
  await writeFile(
    join(root, "database/migrations", historical.filename),
    historical.content,
  );
  await writeFile(
    join(root, "database/migrations/20260101000100_change.sql"),
    sql,
  );
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ name: "synthetic-insights" }),
  );
  await writeFile(
    join(root, "rehearsal.config.mjs"),
    `import {defineRehearsalConfig} from ${JSON.stringify(configuration)};
export default defineRehearsalConfig({schemaVersion:1,project:{name:"synthetic-insights"},postgresql:{migrationDirectory:"database/migrations",runtimeWorkdir:".rehearsal/runtime",image:"postgres:17-alpine",database:"postgres",user:"postgres"},baseline:{artifactDirectory:".rehearsal",sanitizationPolicy:"policy.json"},application:{startCommand:"node no-start.mjs",proofCommand:"node no-proof.mjs"},runtime:{target:"postgresql",applicationUrl:"http://127.0.0.1:5275",projectId:"synthetic-insights",databasePort:59422}});`,
  );
  await activate(join(root, ".rehearsal"), "20260101T000000Z-aaaaaaaaaaaa");
  return root;
};
/** Adds a `publication` dependent target whose own project lives in publication/. */
const addDependent = async (
  root,
  sql,
  migrationDirectory = "publication/database/migrations",
) => {
  const dependent = await fixture(sql);
  const dependentConfig = (
    await readFile(join(dependent, "rehearsal.config.mjs"), "utf8")
  )
    .replaceAll('"database/migrations"', JSON.stringify(migrationDirectory))
    .replaceAll('".rehearsal/runtime"', '"publication/.rehearsal/runtime"')
    .replaceAll('".rehearsal"', '"publication/.rehearsal"')
    .replaceAll('"policy.json"', '"publication/policy.json"')
    .replaceAll('"synthetic-insights"', '"synthetic-publication"')
    .replace(
      "application:{",
      'application:{environmentFile:"publication/.rehearsal/runtime.env",',
    )
    .replace("databasePort:59422", "databasePort:59423");
  await rename(dependent, join(root, "publication"));
  await writeFile(join(root, "publication.config.mjs"), dependentConfig);
  const primary = await readFile(join(root, "rehearsal.config.mjs"), "utf8");
  await writeFile(
    join(root, "rehearsal.config.mjs"),
    primary.replace(
      "postgresql:",
      'dependentTargets:[{name:"publication",configPath:"publication.config.mjs"}],postgresql:',
    ),
  );
};
const refusal = async (pending) => {
  try {
    await pending;
  } catch (error) {
    return error;
  }
  throw new Error("Expected Migration Insights to refuse its input.");
};
const aliasReason =
  "it is or passes through a symbolic link, and Insights follows only Rehearsal's own .rehearsal/current link";
const change = "database/migrations/20260101000100_change.sql";
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await makeWritable(root);
    await rm(root, { recursive: true, force: true });
  }
});

describe("exact bounded Migration Insights inspection", () => {
  it("binds findings to the complete plan and exact source without changing plan v1", async () => {
    const root = await fixture(
      "-- PRIVATE_SQL_CANARY\nDROP TABLE public.PRIVATE_IDENTIFIER;",
    );
    const before = await inspectMigrationReviewPlan({ projectRoot: root });
    const report = await inspectMigrationInsights({ projectRoot: root });
    expect(report.candidateSha256).toBe(before.candidateSha256);
    expect(report).toMatchObject({
      schemaVersion: 1,
      candidateCount: 1,
      verdict: "static_warnings",
      summary: { findingCount: 1, unknownCount: 0 },
      safety: {
        readsSqlBodies: true,
        executesSql: false,
        startsEngine: false,
        contactsDatabase: false,
        includesSqlOrRowValues: false,
      },
    });
    expect(report.targets[0].entries[0]).toMatchObject({
      version: "20260101000100",
      filename: "20260101000100_change.sql",
      workspaceRelativePath: "database/migrations/20260101000100_change.sql",
      findings: [{ rule: "drop_table", line: 2, column: 1 }],
    });
    expect(JSON.stringify(report)).not.toContain("PRIVATE_");
    expect(renderMigrationInsights(report)).toContain(
      "not a safety or syntax-validity verdict",
    );
    expect(await inspectMigrationReviewPlan({ projectRoot: root })).toEqual(
      before,
    );
    expect(before.safety.readsSqlBodiesForSafety).toBe(false);
  });
  it("keeps unsupported SQL unknown even when it also contains a recognized warning", async () => {
    const root = await fixture(
      "SELECT 'DROP TABLE hidden;'; DROP TABLE widgets;",
    );
    const report = await inspectMigrationInsights({ projectRoot: root });
    expect(report.verdict).toBe("unknown");
    expect(report.targets[0].entries[0]).toMatchObject({
      coverage: "incomplete",
      unknownReasons: ["unsupported_sql"],
      findings: [{ rule: "drop_table" }],
    });
  });
  it("does not confuse no detected warning with database verification", async () => {
    const root = await fixture("UPDATE widgets SET id=2 WHERE id=1;");
    const report = await inspectMigrationInsights({ projectRoot: root });
    expect(report.verdict).toBe("no_detected_warning");
    expect(report.summary.findingCount).toBe(0);
    expect(report.limitation).toContain("not measured");
  });
  it("changes source hashes and exact approval digest when a pending file changes", async () => {
    const root = await fixture();
    const first = await inspectMigrationInsights({ projectRoot: root });
    await writeFile(
      join(root, "database/migrations/20260101000100_change.sql"),
      "TRUNCATE widgets;",
    );
    const second = await inspectMigrationInsights({ projectRoot: root });
    expect(second.candidateSha256).not.toBe(first.candidateSha256);
    expect(second.targets[0].entries[0].sha256).not.toBe(
      first.targets[0].entries[0].sha256,
    );
    expect(second.targets[0].entries[0].findings[0].rule).toBe("truncate");
  });
  it("binds raw BOM bytes while reporting decoded UTF-16 positions across mixed line endings", async () => {
    const sql =
      "\uFEFFDROP TABLE widgets;\r\nUPDATE widgets SET id=2;\rDELETE FROM widgets;\n";
    const root = await fixture(sql);
    const report = await inspectMigrationInsights({ projectRoot: root });
    const entry = report.targets[0].entries[0];
    expect(entry.sha256).toBe(digest(sql));
    expect(
      entry.findings.map(({ rule, line, column }) => ({ rule, line, column })),
    ).toEqual([
      { rule: "drop_table", line: 1, column: 1 },
      { rule: "broad_update", line: 2, column: 1 },
      { rule: "broad_delete", line: 3, column: 1 },
    ]);
    expect(
      await readFile(join(root, entry.workspaceRelativePath), "utf8"),
    ).toBe(sql);
  });
  it("binds every dependent target to the existing complete ordered topology digest", async () => {
    const root = await fixture("DROP TABLE widgets;");
    await addDependent(root, "DELETE FROM widgets;");
    const plan = await inspectMigrationReviewPlan({ projectRoot: root });
    const report = await inspectMigrationInsights({ projectRoot: root });
    expect(report.candidateSha256).toBe(plan.candidateSha256);
    expect(report.candidateCount).toBe(2);
    expect(report.targets.map((target) => target.name)).toEqual([
      "primary",
      "publication",
    ]);
    expect(report.targets[0].entries[0].findings[0].rule).toBe("drop_table");
    expect(report.targets[1].entries[0]).toMatchObject({
      workspaceRelativePath:
        "publication/database/migrations/20260101000100_change.sql",
      findings: [{ rule: "broad_delete" }],
    });
    expect(report.targets[0].candidateSha256).not.toBe(
      report.targets[1].candidateSha256,
    );
    expect(await inspectMigrationReviewPlan({ projectRoot: root })).toEqual(
      plan,
    );
    await writeFile(join(root, "publication", change), Buffer.from([0xc3]));
    const refused = await refusal(
      inspectMigrationInsights({ projectRoot: root }),
    );
    expect(refused).toMatchObject({
      code: "CONFIGURATION_INVALID",
      message: `Migration Insights cannot read publication/${change} for target publication: it is not valid UTF-8.`,
      context: {
        target: "publication",
        rule: "not_utf8",
        path: `publication/${change}`,
      },
    });
  });
  it("reads a dependent target's migrations through Rehearsal's own current link", async () => {
    const root = await fixture("DROP TABLE widgets;");
    const linked =
      "publication/.rehearsal-source/.rehearsal/current/migrations";
    await addDependent(root, "SELECT 1;", linked);
    await activate(
      join(root, "publication/.rehearsal-source/.rehearsal"),
      "20260102T000000Z-bbbbbbbbbbbb",
      [
        historical,
        {
          filename: "20260101000100_change.sql",
          content: "DELETE FROM widgets;",
        },
      ],
    );
    const plan = await inspectMigrationReviewPlan({ projectRoot: root });
    const report = await inspectMigrationInsights({ projectRoot: root });
    expect(report.candidateSha256).toBe(plan.candidateSha256);
    expect(report.candidateCount).toBe(2);
    expect(report.targets[1]).toMatchObject({
      name: "publication",
      entries: [
        {
          workspaceRelativePath: `${linked}/20260101000100_change.sql`,
          sha256: digest("DELETE FROM widgets;"),
          findings: [{ rule: "broad_delete" }],
        },
      ],
    });
  });
  it("follows only a current link shaped like Rehearsal's and names the check that failed", async () => {
    const root = await fixture();
    const generationId = "20260102T000000Z-bbbbbbbbbbbb";
    const other = "20260103T000000Z-cccccccccccc";
    await activate(join(root, "source/.rehearsal"), generationId);
    const read = createMigrationInsightsInput(root).readerFor("publication");
    const folder = (path) => pathToFileURL(`${join(root, path)}/`);
    expect(
      await read(folder("source/.rehearsal/current/migrations")),
    ).toMatchObject([{ filename: historical.filename }]);
    const generation = async (base, manifest) => {
      const artifact = join(root, base, ".rehearsal");
      await mkdir(join(artifact, "generations", other, "migrations"), {
        recursive: true,
      });
      if (manifest !== undefined)
        await writeFile(
          join(artifact, "generations", other, "baseline-manifest.json"),
          manifest,
        );
      await symlink(join("generations", other), join(artifact, "current"));
    };
    const generations = join(root, "source/.rehearsal/generations");
    await symlink(join(generations, generationId), join(root, "latest"));
    await mkdir(join(root, "unhidden/generations"), { recursive: true });
    await symlink(generations, join(root, "unhidden/generations/linked"));
    await symlink(
      join("generations", "linked", generationId),
      join(root, "unhidden/current"),
    );
    await mkdir(join(root, "pointing/.rehearsal"), { recursive: true });
    await symlink(
      join(generations, generationId),
      join(root, "pointing/.rehearsal/current"),
    );
    await mkdir(join(root, "borrowed/.rehearsal"), { recursive: true });
    await symlink(generations, join(root, "borrowed/.rehearsal/generations"));
    await symlink(
      join("generations", generationId),
      join(root, "borrowed/.rehearsal/current"),
    );
    await generation("mismatched", JSON.stringify({ generationId }));
    await generation("garbled", "PRIVATE_ROW");
    await generation("twice", JSON.stringify({ generationId: other }));
    const twice = join(
      root,
      "twice/.rehearsal/generations",
      other,
      "migrations",
    );
    await rm(twice, { recursive: true });
    await symlink(join(root, "database/migrations"), twice);
    const manifest = (base) =>
      `${base}/.rehearsal/generations/${other}/baseline-manifest.json`;
    for (const [path, check] of [
      [
        "latest/migrations",
        "latest is a symbolic link other than Rehearsal's .rehearsal/current link",
      ],
      [
        "unhidden/current/migrations",
        "unhidden/current is a symbolic link other than Rehearsal's .rehearsal/current link",
      ],
      [
        "pointing/.rehearsal/current/migrations",
        "pointing/.rehearsal/current does not point to generations/<generation id>",
      ],
      [
        "borrowed/.rehearsal/current/migrations",
        "borrowed/.rehearsal/generations is not a real folder",
      ],
      [
        "mismatched/.rehearsal/current/migrations",
        `${manifest("mismatched")} does not name generation ${other}`,
      ],
      [
        "garbled/.rehearsal/current/migrations",
        `${manifest("garbled")} is not a baseline manifest`,
      ],
      [
        "twice/.rehearsal/current/migrations",
        "twice/.rehearsal/current/migrations is a second symbolic link in the path",
      ],
    ]) {
      const error = await refusal(read(folder(path)));
      expect(error, path).toMatchObject({
        code: "CONFIGURATION_INVALID",
        message: `Migration Insights cannot read ${path} for target publication: ${aliasReason}.`,
        context: { target: "publication", rule: "path_alias", path },
      });
      expect(error.cause.message, path).toBe(check);
    }
    await generation("unmarked");
    expect(
      await refusal(read(folder("unmarked/.rehearsal/current/migrations"))),
    ).toMatchObject({
      context: {
        rule: "path_alias",
        path: "unmarked/.rehearsal/current/migrations",
      },
      cause: { code: "ENOENT" },
    });
    expect(await refusal(read(folder("absent")))).toMatchObject({
      message:
        "Migration Insights cannot read absent for target publication: it does not exist.",
      context: {
        target: "publication",
        rule: "missing",
        path: "absent",
        errno: "ENOENT",
      },
    });
    await writeFile(join(root, "plain"), "");
    expect(await refusal(read(folder("plain")))).toMatchObject({
      context: { rule: "not_a_folder", path: "plain" },
    });
    // A name that only starts with two dots is still inside the project.
    await mkdir(join(root, "..data"));
    expect(await read(folder("..data"))).toEqual([]);
    const outside = await mkdtemp(
      join(tmpdir(), "rehearsal-insights-outside-"),
    );
    roots.push(outside);
    const away = await refusal(read(pathToFileURL(`${outside}/`)));
    expect(away).toMatchObject({ context: { rule: "outside_project" } });
    expect(away.context.path).toMatch(/^\.\.\//u);
  });
  it("shows the refused rule and path, and the failed check only with --debug", async () => {
    const root = await fixture();
    const path = join(root, change);
    const sentinel = join(root, "PRIVATE_SENTINEL");
    await writeFile(sentinel, "PRIVATE_ROW");
    await rm(path);
    await symlink(sentinel, path);
    const run = (...flags) => {
      const result = spawnSync(
        process.execPath,
        [cli, "inspect", "insights", ...flags],
        {
          cwd: root,
          env: { ...process.env, PATH: "" },
          encoding: "utf8",
          timeout: 10000,
        },
      );
      expect(result.status).not.toBe(0);
      return `${result.stdout}${result.stderr}`;
    };
    const plain = run();
    expect(plain).toContain(
      `Rehearsal stopped: Migration Insights cannot read ${change} for target primary: ${aliasReason}.`,
    );
    expect(plain).toContain(
      `Context: {"target":"primary","rule":"path_alias","path":"${change}"}`,
    );
    expect(plain).not.toContain("Cause:");
    const debug = run("--debug");
    expect(debug).toContain("Cause: the file itself is a symbolic link");
    const envelope = JSON.parse(run("--json", "--debug"));
    expect(envelope.error).toMatchObject({
      context: { target: "primary", rule: "path_alias", path: change },
      cause: "the file itself is a symbolic link",
    });
    for (const output of [plain, debug])
      expect(output).not.toContain("PRIVATE");
  });
  it("exposes one public JSON envelope without starting application or infrastructure tools", async () => {
    const root = await fixture();
    const before = await readFile(join(root, "rehearsal.config.mjs"));
    const result = spawnSync(
      process.execPath,
      [cli, "inspect", "insights", "--json"],
      {
        cwd: root,
        env: { ...process.env, PATH: "" },
        encoding: "utf8",
        timeout: 10000,
      },
    );
    expect(result.status, result.stderr).toBe(0);
    const envelope = JSON.parse(result.stdout);
    expect(envelope).toMatchObject({
      schemaVersion: 1,
      command: "inspect insights",
      status: "success",
      data: { candidateCount: 1, verdict: "static_warnings" },
    });
    expect(await readFile(join(root, "rehearsal.config.mjs"))).toEqual(before);
  });
  it("refuses symlinked and oversized inputs without exposing their contents", async () => {
    const root = await fixture();
    const path = join(root, "database/migrations/20260101000100_change.sql");
    const sentinel = join(root, "PRIVATE_SENTINEL");
    await writeFile(sentinel, "PRIVATE_ROW");
    await rm(path);
    await symlink(sentinel, path);
    const linked = await refusal(
      inspectMigrationInsights({ projectRoot: root }),
    );
    expect(linked).toMatchObject({
      code: "CONFIGURATION_INVALID",
      message: `Migration Insights cannot read ${change} for target primary: ${aliasReason}.`,
      context: { target: "primary", rule: "path_alias", path: change },
    });
    expect(linked.cause.message).toBe("the file itself is a symbolic link");
    expect(await readFile(sentinel, "utf8")).toBe("PRIVATE_ROW");
    await rm(path);
    await writeFile(
      path,
      " ".repeat(MIGRATION_INSIGHTS_LIMITS.maximumFileBytes + 1),
    );
    expect(
      await refusal(inspectMigrationInsights({ projectRoot: root })),
    ).toMatchObject({
      message: `Migration Insights cannot read ${change} for target primary: it is larger than 2 MiB.`,
      context: { target: "primary", rule: "file_size_limit", path: change },
    });
  });
  it("refuses a symlinked directory and unsafe URL-like filenames", async () => {
    const root = await fixture();
    const outside = await mkdtemp(
      join(tmpdir(), "rehearsal-insights-outside-"),
    );
    roots.push(outside);
    await writeFile(join(outside, "20260101000100_change.sql"), "PRIVATE_ROW");
    const linked = join(root, "linked");
    await symlink(outside, linked);
    const aliased = await refusal(
      createMigrationInsightsInput(root).readInventory(
        pathToFileURL(`${linked}/`),
      ),
    );
    expect(aliased).toMatchObject({
      code: "CONFIGURATION_INVALID",
      message: `Migration Insights cannot read linked: ${aliasReason}.`,
      context: { rule: "path_alias", path: "linked" },
    });
    expect(aliased.context).not.toHaveProperty("target");
    const directory = join(root, "database/migrations");
    await writeFile(
      join(directory, "20260101000200_bad%23name.sql"),
      "PRIVATE_ROW",
    );
    expect(
      await refusal(inspectMigrationInsights({ projectRoot: root })),
    ).toMatchObject({
      context: {
        target: "primary",
        rule: "unsafe_filename",
        path: "database/migrations/20260101000200_bad%23name.sql",
      },
    });
  });
  it("refuses invalid UTF-8 and non-regular SQL without changing private inputs", async () => {
    const root = await fixture();
    const file = join(root, "database/migrations/20260101000100_change.sql");
    const invalid = Buffer.from([0xc3, 0x28]);
    await writeFile(file, invalid, { mode: 0o600 });
    const before = await stat(file);
    expect(
      await refusal(inspectMigrationInsights({ projectRoot: root })),
    ).toMatchObject({
      code: "CONFIGURATION_INVALID",
      context: { target: "primary", rule: "not_utf8", path: change },
    });
    expect(await readFile(file)).toEqual(invalid);
    const after = await stat(file);
    expect([after.ino, after.mode, after.size, after.mtimeMs]).toEqual([
      before.ino,
      before.mode,
      before.size,
      before.mtimeMs,
    ]);
    await rm(file);
    await mkdir(file);
    expect(
      await refusal(inspectMigrationInsights({ projectRoot: root })),
    ).toMatchObject({
      message: `Migration Insights cannot read ${change} for target primary: it is not a regular file.`,
      context: { target: "primary", rule: "not_regular_file", path: change },
    });
  });
  it("refuses a changed shared-directory input instead of pairing old hashes with later SQL", async () => {
    const root = await fixture("DROP TABLE widgets;");
    const directory = join(root, "database/migrations");
    const file = join(directory, "20260101000100_change.sql");
    const input = createMigrationInsightsInput(root);
    const first = await input.readInventory(pathToFileURL(`${directory}/`));
    const original = first.find(
      (entry) => entry.filename === "20260101000100_change.sql",
    );
    expect(input.sourceFor(file, original.fileSha256)).toBe(
      "DROP TABLE widgets;",
    );
    await writeFile(file, "TRUNCATE widgets;");
    const changed = await refusal(
      input.readInventory(pathToFileURL(`${directory}/`)),
    );
    expect(changed).toMatchObject({
      code: "CONFIGURATION_INVALID",
      context: { rule: "changed_during_read", path: change },
    });
    expect(changed.cause.message).toBe(
      "its bytes differ from an earlier read in this inspection",
    );
    expect(input.sourceFor(file, digest("TRUNCATE widgets;"))).toBeUndefined();
    expect(input.sourceFor(file, original.fileSha256)).toBe(
      "DROP TABLE widgets;",
    );
    expect(await readFile(file, "utf8")).toBe("TRUNCATE widgets;");
  });
  it("bounds total SQL bytes across inventory reads, not separately per file or target", async () => {
    const root = await fixture();
    const input = createMigrationInsightsInput(root);
    const size = MIGRATION_INSIGHTS_LIMITS.maximumFileBytes;
    // Eight exact-size files exhaust the shared 16 MiB budget. A second inventory
    // cannot start a new budget merely because it belongs to another target.
    const first = join(root, "bounded-first");
    const second = join(root, "bounded-second");
    await mkdir(first);
    await mkdir(second);
    const bytes = Buffer.alloc(size, 32);
    for (let index = 0; index < 8; index++)
      await writeFile(join(first, `2026010100000${index}_bounded.sql`), bytes);
    await writeFile(join(second, "20260101000009_beyond.sql"), " ");
    const inventory = await input.readInventory(pathToFileURL(`${first}/`));
    expect(inventory).toHaveLength(8);
    expect(inventory.every((entry) => entry.fileSha256 === digest(bytes))).toBe(
      true,
    );
    expect(
      await refusal(input.readInventory(pathToFileURL(`${second}/`))),
    ).toMatchObject({
      code: "CONFIGURATION_INVALID",
      context: {
        rule: "total_size_limit",
        path: "bounded-second/20260101000009_beyond.sql",
      },
    });
  });
  it("caps aggregate findings and reports remaining coverage as unknown, never safe", async () => {
    const root = await fixture("DROP TABLE widgets;\n".repeat(1000));
    for (let index = 2; index <= 6; index++)
      await writeFile(
        join(
          root,
          `database/migrations/20260101000${String(index).padStart(3, "0")}_change.sql`,
        ),
        "DROP TABLE widgets;\n".repeat(1000),
      );
    const report = await inspectMigrationInsights({ projectRoot: root });
    expect(report.candidateCount).toBe(6);
    expect(report.summary.findingCount).toBe(
      MIGRATION_INSIGHTS_LIMITS.maximumFindings,
    );
    expect(report.verdict).toBe("unknown");
    expect(report.summary.unknownCount).toBeGreaterThan(0);
    expect(report.targets[0].entries.at(-1)).toMatchObject({
      verdict: "unknown",
      coverage: "incomplete",
      unknownReasons: ["input_limit"],
      findings: [],
    });
    expect(JSON.stringify(report)).not.toContain('"safe"');
  });
});
