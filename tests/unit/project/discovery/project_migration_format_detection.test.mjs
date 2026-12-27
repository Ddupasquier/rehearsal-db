import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  detectedMigrationHistory,
  detectedRuntimeTarget,
  inspectDetectedProject,
  loadRehearsalConfig,
  renderDetectedConfig,
  renderDetectedPostgresqlConfig,
  renderDetectedSqliteConfig,
} from "../../../../dist/src/project/configuration.mjs";
import { discoverProjectProfile } from "../../../../dist/src/project/project_discovery.mjs";
import { detectMigrationFormats } from "../../../../dist/src/project/discovery/project_migration_format_detection.mjs";
import { executePublicCli } from "../../../helpers/public_cli.mjs";

const configurationModuleUrl = pathToFileURL(
  join(process.cwd(), "dist/src/project/configuration.mjs"),
).href;
const roots = [];
const project = async (manifest = {}) => {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-format-detection-"));
  roots.push(root);
  await file(
    root,
    "package.json",
    JSON.stringify({ name: "app", ...manifest }),
  );
  return root;
};
const file = async (root, path, contents = "") => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), contents);
};
const postgresqlBlock = (source) =>
  source.slice(
    source.indexOf("postgresql: {"),
    source.indexOf("runtimeWorkdir"),
  );
const profile = (projectRoot) =>
  discoverProjectProfile({
    projectRoot,
    containerEngineProbe: async () => "unavailable",
  });
/** Write the rendered config and load it through Core's own validation. */
const loads = async (root, source) => {
  await file(
    root,
    "rehearsal.config.mjs",
    source.replace(
      '"@rehearsal-db/core"',
      JSON.stringify(configurationModuleUrl),
    ),
  );
  return loadRehearsalConfig({ projectRoot: root });
};

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

const DBMATE =
  "-- migrate:up\ncreate table a (id int);\n-- migrate:down\ndrop table a;\n";
const dbmateProject = async () => {
  const root = await project();
  await file(root, "db/migrations/20260101000000_create_a.sql", DBMATE);
  return root;
};
const golangProject = async (version = "20260101000000") => {
  const root = await project();
  await file(
    root,
    `migrations/${version}_create_a.up.sql`,
    "create table a (id int);\n",
  );
  await file(
    root,
    `migrations/${version}_create_a.down.sql`,
    "drop table a;\n",
  );
  return root;
};
const flywayProject = async (
  folder = "db/migration",
  name = "V20260101000000__create_a.sql",
) => {
  const root = await project();
  await file(root, `${folder}/${name}`, "create table a (id int);\n");
  return root;
};

describe("migration format detection", () => {
  it("finds each format by its file names or dbmate's marker, with the files as evidence", async () => {
    expect(await detectMigrationFormats(await dbmateProject())).toEqual([
      {
        kind: "dbmate",
        name: "dbmate",
        migrationDirectory: "db/migrations",
        evidence: ["db/migrations/20260101000000_create_a.sql"],
        problem: null,
        sqliteProblem: null,
      },
    ]);
    expect(await detectMigrationFormats(await golangProject())).toEqual([
      {
        kind: "golang-migrate",
        name: "golang-migrate",
        migrationDirectory: "migrations",
        evidence: [
          "migrations/20260101000000_create_a.down.sql",
          "migrations/20260101000000_create_a.up.sql",
        ],
        problem: null,
      },
    ]);
    for (const folder of [
      "db/migration",
      "src/main/resources/db/migration",
      "sql",
    ])
      expect(
        (await detectMigrationFormats(await flywayProject(folder))).map(
          ({ kind, migrationDirectory, problem, sqliteProblem }) => [
            kind,
            migrationDirectory,
            problem,
            sqliteProblem,
          ],
        ),
      ).toEqual([["flyway", folder, null, null]]);
  });

  it("finds nothing in plain SQL, JavaScript migrations or a dbmate marker past the first bytes", async () => {
    const plain = await project();
    await file(
      plain,
      "db/migrations/20260101000000_a.sql",
      "create table a (id int);\n",
    );
    await file(
      plain,
      "migrations/20260101000000_a.cjs",
      "exports.up = () => {};\n",
    );
    await file(plain, "sql/seed.sql", "insert into a values (1);\n");
    await file(
      plain,
      "database/migrations/20260101000000_late.sql",
      `${"select 1;\n".repeat(7000)}-- migrate:up\n`,
    );
    expect(await detectMigrationFormats(plain)).toEqual([]);
    expect(
      detectedMigrationHistory(
        await inspectDetectedProject({ projectRoot: plain }),
      ),
    ).toBe(true);
  });

  it("names the refusal a rehearsal would give, with the folder inside the project", async () => {
    const [sequential] = await detectMigrationFormats(
      await golangProject("000001"),
    );
    expect(sequential.problem).toBe(
      'The golang-migrate folder migrations/ has "000001_create_a.down.sql", which has a version that is not 14 digits; Rehearsal reads only timestamp versions so far.',
    );
    const [flyway] = await detectMigrationFormats(
      await flywayProject("db/migration", "V1__init.sql"),
    );
    expect(flyway.problem).toMatch(
      /^The Flyway folder db\/migration\/ has "V1__init\.sql", which has a version that is not 14 digits/u,
    );
    const repeatable = await flywayProject("db/migration", "R__view.sql");
    expect((await detectMigrationFormats(repeatable))[0].problem).toMatch(
      /repeatable migration/u,
    );
    for (const { problem } of [sequential, flyway])
      expect(problem).not.toContain(tmpdir());
  });

  it("does not follow a linked folder or read a folder too large to sense", async () => {
    const outside = await flywayProject();
    const linked = await project();
    await mkdir(join(linked, "db"));
    await symlink(join(outside, "db/migration"), join(linked, "db/migration"));
    const linkedParent = await project();
    await symlink(join(outside, "db"), join(linkedParent, "db"));
    const large = await project();
    for (let index = 0; index < 501; index++)
      await file(
        large,
        `db/migration/V20260101${String(index).padStart(6, "0")}__m.sql`,
        "select 1;\n",
      );
    for (const root of [linked, linkedParent, large])
      expect(await detectMigrationFormats(root)).toEqual([]);
  });
});

describe("migration format setup", () => {
  it("writes the format's settings and a config Core loads", async () => {
    for (const [root, kind, folder] of [
      [await dbmateProject(), "dbmate", "db/migrations"],
      [await golangProject(), "golang-migrate", "migrations"],
      [await flywayProject(), "flyway", "db/migration"],
    ]) {
      const detected = await inspectDetectedProject({ projectRoot: root });
      expect(detectedRuntimeTarget(detected)).toBe("postgresql");
      expect(detectedMigrationHistory(detected)).toBe(true);
      const source = renderDetectedPostgresqlConfig(detected);
      const block = postgresqlBlock(source);
      expect(block).toContain(`migrationDirectory: "${folder}",`);
      expect(block).toContain(`migrationFormat: { kind: "${kind}" },`);
      expect(block).toContain(`docs/${kind}.md`);
      expect(block).not.toContain("CHECK");
      expect(block.includes("transactionalLock: false")).toBe(
        kind === "flyway",
      );
      const loaded = await loads(root, source);
      expect(loaded.config.postgresql.migrationFormat).toEqual({ kind });
      expect(loaded.paths.migrationDirectory).toBe(join(root, folder));
    }
  });

  it("keeps the settings with a CHECK when a rehearsal would refuse the files", async () => {
    const root = await flywayProject("db/migration", "V1__init.sql");
    const block = postgresqlBlock(
      renderDetectedPostgresqlConfig(
        await inspectDetectedProject({ projectRoot: root }),
      ),
    );
    expect(block).toContain(
      "// CHECK: this project appears to keep Flyway migrations, but a rehearsal refuses them as they are:",
    );
    expect(block).toContain(
      '// The Flyway folder db/migration/ has "V1__init.sql"',
    );
    expect(block).toContain('migrationFormat: { kind: "flyway" },');
  });

  it("guesses nothing when formats or tools compete", async () => {
    const both = await dbmateProject();
    await file(both, "db/migration/V20260101000000__a.sql", "select 1;\n");
    const block = postgresqlBlock(
      renderDetectedPostgresqlConfig(
        await inspectDetectedProject({ projectRoot: both }),
      ),
    );
    expect(block).toContain(
      "// CHECK: found more than one migration tool: dbmate (db/migrations), Flyway (db/migration).",
    );
    expect(block).not.toContain("migrationFormat:");
    const withTool = await flywayProject();
    await file(withTool, "drizzle/meta/_journal.json", "{}");
    const toolBlock = postgresqlBlock(
      renderDetectedPostgresqlConfig(
        await inspectDetectedProject({ projectRoot: withTool }),
      ),
    );
    expect(toolBlock).toContain("Drizzle (drizzle), Flyway (db/migration)");
    expect(toolBlock).not.toContain("migrationFormat:");
    expect(toolBlock).not.toContain("migrationTool: {");
  });

  it("notes a format Supabase does not run", async () => {
    const root = await dbmateProject();
    await file(root, "supabase/config.toml", 'project_id = "app"\n');
    const source = renderDetectedConfig(
      await inspectDetectedProject({ projectRoot: root }),
    );
    expect(source).toContain(
      "// CHECK: found dbmate migrations in db/migrations.",
    );
    expect(source).toContain(
      'dbmate, golang-migrate and Flyway run with runtime.target "postgresql"',
    );
  });

  it("tells people in the setup preview what it did with the format", async () => {
    const preview = async (root) =>
      (
        await executePublicCli(
          process.execPath,
          [
            join(process.cwd(), "dist/src/cli/rehearsal.mjs"),
            "setup",
            "--plain",
          ],
          { cwd: root },
        )
      ).stdout.replace(/\s+/gu, " ");
    expect(await preview(await dbmateProject())).toContain(
      "Migration format: dbmate; settings added",
    );
    expect(await preview(await golangProject("000001"))).toContain(
      'Migration format: golang-migrate; settings added, but a rehearsal refuses these files as they are: The golang-migrate folder migrations/ has "000001_create_a.down.sql"',
    );
  }, 15_000);
});

describe("migration format discovery", () => {
  it("suggests the format and its folder, even one plain SQL projects don't use", async () => {
    const result = await profile(await flywayProject());
    expect(
      result.detected.find(({ id }) => id === "database.flyway"),
    ).toMatchObject({
      value: "db/migration",
      evidence: [
        { kind: "file", source: "db/migration/V20260101000000__create_a.sql" },
      ],
    });
    expect(result.suggested.map(({ id, value }) => [id, value])).toEqual(
      expect.arrayContaining([
        ["database.target", "postgresql"],
        ["database.migrationFormat.settings", "Flyway"],
        ["database.migrationDirectory", "db/migration"],
      ]),
    );
    expect(result.configuration.fields).toContainEqual({
      path: "postgresql.migrationFormat",
      status: "suggested",
      value: "Flyway",
      sourceItemIds: ["database.migrationFormat.settings"],
    });
    expect(result.safety.projectCodeExecuted).toBe(false);
  });

  it("asks instead when the files need a fix or another layout competes", async () => {
    const fix = await profile(await golangProject("000001"));
    expect(
      fix.decisions.find(({ id }) => id === "database.migrationFormat"),
    ).toMatchObject({
      value: "golang-migrate",
      reason: expect.stringContaining("not 14 digits"),
      configPath: "postgresql.migrationFormat",
    });
    expect(
      fix.suggested.find(({ id }) => id === "database.migrationDirectory")
        ?.value,
    ).toBe("migrations");
    const competing = await dbmateProject();
    await file(competing, "drizzle/meta/_journal.json", "{}");
    const both = await profile(competing);
    expect(both.suggested.map(({ id }) => id)).not.toContain(
      "database.migrationFormat.settings",
    );
    expect(both.decisions.map(({ id }) => id)).toEqual(
      expect.arrayContaining([
        "database.migrationFormat",
        "database.migrationTool",
      ]),
    );
    const plain = await project();
    await file(plain, "db/migrations/20260101000000_a.sql", "select 1;\n");
    const none = await profile(plain);
    expect(none.configuration.fields.map(({ path }) => path)).not.toContain(
      "postgresql.migrationFormat",
    );
  });
});

const SQLITE_FILE = "SQLite format 3\0";
const sqliteBlock = (source) =>
  source.slice(source.indexOf("sqlite: {"), source.indexOf("maximumBytes"));
const setupPreview = async (root, ...flags) =>
  (
    await executePublicCli(
      process.execPath,
      [
        join(process.cwd(), "dist/src/cli/rehearsal.mjs"),
        "setup",
        "--plain",
        ...flags,
      ],
      { cwd: root },
    )
  ).stdout.replace(/\s+/gu, " ");

describe("SQLite migration format setup", () => {
  it("targets SQLite and writes a dbmate or Flyway format beside a SQLite file", async () => {
    for (const [root, kind, name, folder] of [
      [await dbmateProject(), "dbmate", "dbmate", "db/migrations"],
      [await flywayProject(), "flyway", "Flyway", "db/migration"],
    ]) {
      await file(root, "db/app.sqlite3", SQLITE_FILE);
      const detected = await inspectDetectedProject({ projectRoot: root });
      expect(detectedRuntimeTarget(detected)).toBe("sqlite");
      const source = renderDetectedSqliteConfig(detected);
      const block = sqliteBlock(source);
      expect(block).toContain(
        `// Detected ${name} migrations. Rehearsal applies their SQL itself and writes ${name}'s own history rows.`,
      );
      expect(block).toContain(`docs/${kind}.md#sqlite-projects`);
      expect(block).toContain(`migrationDirectory: "${folder}",`);
      expect(block).toContain(`migrationFormat: { kind: "${kind}" },`);
      // Only the source file's own CHECK: nothing about the migrations.
      expect(block.match(/CHECK/gu)).toHaveLength(1);
      expect(block).toContain(
        "// CHECK: the local SQLite file Rehearsal snapshots.",
      );
      expect(block).not.toContain("transactionalLock");
      const loaded = await loads(root, source);
      expect(loaded.config.sqlite.migrationFormat).toEqual({ kind });
      expect(loaded.paths.migrationDirectory).toBe(join(root, folder));
    }
  });

  it("checks the names a SQLite baseline keeps, and keeps the settings with a CHECK", async () => {
    const root = await flywayProject(
      "db/migration",
      "V20260101000000__add.a.sql",
    );
    await file(root, "db/app.sqlite3", SQLITE_FILE);
    const [flyway] = await detectMigrationFormats(root);
    // PostgreSQL reads the name; a SQLite baseline keeps letters, digits, _ and -.
    expect(flyway.problem).toBeNull();
    expect(flyway.sqliteProblem).toBe(
      'The migration folder db/migration contains "V20260101000000__add.a.sql": a Flyway migration for SQLite is named VYYYYMMDDHHMMSS__description.sql, with only letters, digits, underscores and hyphens in the description.',
    );
    const block = sqliteBlock(
      renderDetectedSqliteConfig(
        await inspectDetectedProject({ projectRoot: root }),
      ),
    );
    expect(block).toContain(
      "// CHECK: this project appears to keep Flyway migrations, but a rehearsal refuses them as they are:",
    );
    expect(block).toContain('migrationFormat: { kind: "flyway" },');
    const subfolder = await flywayProject();
    await mkdir(join(subfolder, "db/migration/old"));
    const [nested] = await detectMigrationFormats(subfolder);
    expect(nested.sqliteProblem).toMatch(
      /^The Flyway folder db\/migration\/ has "old", which is a subfolder/u,
    );
    expect(nested.sqliteProblem).not.toContain(tmpdir());
  });

  it("keeps golang-migrate on PostgreSQL and guesses nothing between formats", async () => {
    const golang = await golangProject();
    await file(golang, "db/app.sqlite3", SQLITE_FILE);
    const detected = await inspectDetectedProject({ projectRoot: golang });
    expect(detected.migrationFormats[0]).not.toHaveProperty("sqliteProblem");
    expect(detectedRuntimeTarget(detected)).toBe("postgresql");
    // Asked for SQLite anyway, setup names the tool and assumes plain SQL files.
    const forced = renderDetectedSqliteConfig(detected);
    expect(sqliteBlock(forced)).toContain(
      '// CHECK: found golang-migrate migrations in migrations. golang-migrate runs with runtime.target "postgresql"; SQLite reads plain SQL, dbmate, Flyway, D1, Drizzle and Prisma files.',
    );
    expect(forced).not.toContain("migrationFormat:");
    await loads(golang, forced);
    const both = await dbmateProject();
    await file(both, "db/migration/V20260101000000__a.sql", "select 1;\n");
    await file(both, "db/app.sqlite3", SQLITE_FILE);
    const bothDetected = await inspectDetectedProject({ projectRoot: both });
    expect(detectedRuntimeTarget(bothDetected)).toBe("sqlite");
    const block = sqliteBlock(renderDetectedSqliteConfig(bothDetected));
    expect(block).toContain(
      "// CHECK: found more than one migration tool: dbmate (db/migrations), Flyway (db/migration).",
    );
    expect(block).not.toContain("migrationFormat:");
  });

  it("tells people in the setup preview what it did with a SQLite format", async () => {
    const dbmate = await dbmateProject();
    await file(dbmate, "db/app.sqlite3", SQLITE_FILE);
    expect(await setupPreview(dbmate)).toContain(
      "Migration format: dbmate; settings added",
    );
    const flyway = await flywayProject(
      "db/migration",
      "V20260101000000__add.a.sql",
    );
    await file(flyway, "db/app.sqlite3", SQLITE_FILE);
    expect(await setupPreview(flyway)).toContain(
      'Migration format: Flyway; settings added, but a rehearsal refuses these files as they are: The migration folder db/migration contains "V20260101000000__add.a.sql"',
    );
    const golang = await golangProject();
    await file(golang, "db/app.sqlite3", SQLITE_FILE);
    expect(await setupPreview(golang, "--target=sqlite")).toContain(
      "Migration tool: golang-migrate found; it runs only with the PostgreSQL database choice",
    );
  }, 20_000);
});
