import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { executePublicCli } from "../../helpers/public_cli.mjs";
import {
  detectedMigrationHistory,
  detectedRuntimeTarget,
  inspectDetectedProject,
  loadRehearsalConfig,
  renderDetectedSqliteConfig,
} from "../../../dist/src/project/configuration.mjs";
import {
  applyRehearsalSetup,
  planRehearsalSetup,
  summarizeRehearsalSetup,
} from "../../../dist/src/project/setup.mjs";

const roots = [];
const cliPath = join(process.cwd(), "dist/src/cli/rehearsal.mjs");
const configurationModuleUrl = pathToFileURL(
  join(process.cwd(), "dist/src/project/configuration.mjs"),
).href;
const SQLITE_FILE = Buffer.concat([
  Buffer.from("SQLite format 3\0", "latin1"),
  Buffer.alloc(84),
]);

const makeProject = async (files = {}) => {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-sqlite-setup-"));
  roots.push(root);
  await writeFile(
    join(root, "package.json"),
    `${JSON.stringify({
      name: "SQLite Fixture",
      scripts: { dev: "node app.mjs", test: "node --test" },
    })}\n`,
  );
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    if (content === null) await mkdir(join(root, path), { recursive: true });
    else await writeFile(join(root, path), content);
  }
  return root;
};

const loadWrittenConfig = async (root) => {
  const path = join(root, "rehearsal.config.mjs");
  await writeFile(
    path,
    (await readFile(path, "utf8")).replace(
      '"@rehearsal-db/core"',
      JSON.stringify(configurationModuleUrl),
    ),
  );
  return loadRehearsalConfig({ projectRoot: root });
};

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("SQLite project detection", () => {
  it("finds SQLite files by header and a plain SQL migration folder", async () => {
    const root = await makeProject({
      "data/development.sqlite": SQLITE_FILE,
      "data/notes.db": "not a database",
      "migrations/20260101000000_create.sql": "CREATE TABLE a (id INTEGER);",
    });
    await symlink(
      join(root, "data/development.sqlite"),
      join(root, "data/link.sqlite"),
    );
    const detected = await inspectDetectedProject({ projectRoot: root });
    expect(detected).toMatchObject({
      sqliteDatabases: ["data/development.sqlite"],
      sqliteTools: [],
      postgresqlTools: [],
      hasPostgresqlMigrations: true,
      postgresqlMigrationDirectory: "migrations",
    });
    expect(detectedRuntimeTarget(detected)).toBe("sqlite");
    expect(detectedMigrationHistory(detected)).toBe(true);
  });

  it("reads Prisma and Drizzle configuration as text without running it", async () => {
    const prisma = await makeProject({
      "prisma/schema.prisma": [
        '// provider = "postgresql" in a comment is ignored',
        'datasource db {\n  provider = "sqlite"\n  url      = "file:./dev.db"\n}',
      ].join("\n"),
      "prisma/migrations": null,
    });
    expect(await inspectDetectedProject({ projectRoot: prisma })).toMatchObject(
      {
        sqliteTools: ["prisma"],
        sqliteDatabases: ["prisma/dev.db"],
        prismaMigrationDirectory: "prisma/migrations",
      },
    );

    const drizzle = await makeProject({
      "drizzle.config.ts":
        'export default { dialect: "sqlite", out: "./drizzle/sql" };',
      "drizzle/sql": null,
    });
    const drizzleDetected = await inspectDetectedProject({
      projectRoot: drizzle,
    });
    expect(drizzleDetected).toMatchObject({
      sqliteTools: ["drizzle"],
      drizzleMigrationDirectory: "drizzle/sql",
    });
    expect(detectedRuntimeTarget(drizzleDetected)).toBe("sqlite");
    expect(detectedMigrationHistory(drizzleDetected)).toBe(true);

    const escaping = await makeProject({
      "drizzle.config.mjs":
        'export default { dialect: "sqlite", out: "../outside" };',
    });
    expect(
      (await inspectDetectedProject({ projectRoot: escaping }))
        .drizzleMigrationDirectory,
    ).toBeNull();
  });

  it("keeps PostgreSQL and Supabase projects on their container targets", async () => {
    const postgresql = await makeProject({
      "prisma/schema.prisma": 'datasource db {\n  provider = "postgresql"\n}',
      "data/fixture.sqlite": SQLITE_FILE,
    });
    expect(
      detectedRuntimeTarget(
        await inspectDetectedProject({ projectRoot: postgresql }),
      ),
    ).toBe("postgresql");
    const supabase = await makeProject({
      "supabase/config.toml": 'project_id = "x"\n',
      "data/development.sqlite": SQLITE_FILE,
    });
    expect(
      detectedRuntimeTarget(
        await inspectDetectedProject({ projectRoot: supabase }),
      ),
    ).toBe("supabase");
  });
});

describe("SQLite starter configuration", () => {
  it("renders the Prisma file and folder a SQLite schema names", async () => {
    const root = await makeProject({
      "data/development.sqlite": SQLITE_FILE,
      "data/backup.sqlite": SQLITE_FILE,
      "migrations/20260101000000_create.sql": "CREATE TABLE a (id INTEGER);",
      "prisma/schema.prisma":
        'datasource db {\n  provider = "sqlite"\n  url = "file:../data/development.sqlite"\n}',
      "prisma/migrations": null,
    });
    const source = renderDetectedSqliteConfig(
      await inspectDetectedProject({ projectRoot: root }),
    );
    expect(source).toContain("Other SQLite files found: data/backup.sqlite.");
    expect(source).toContain(
      "// Detected Prisma migrations from prisma/schema.prisma. Rehearsal applies each folder's migration.sql itself, as prisma migrate deploy does, and writes Prisma's own _prisma_migrations rows.",
    );
    await writeFile(join(root, "rehearsal.config.mjs"), source);
    expect((await loadWrittenConfig(root)).config.sqlite).toMatchObject({
      sourceDatabase: "data/development.sqlite",
      migrationDirectory: "prisma/migrations",
      migrationFormat: { kind: "prisma" },
    });
  });

  it("renders a loadable config that names its choices and the unsupported ORM layout", async () => {
    const root = await makeProject({
      "data/development.sqlite": SQLITE_FILE,
      "data/backup.sqlite": SQLITE_FILE,
      "migrations/20260101000000_create.sql": "CREATE TABLE a (id INTEGER);",
      // A Prisma folder whose schema names no database.
      "prisma/schema.prisma": "model A {\n  id Int @id\n}\n",
      "prisma/migrations": null,
    });
    const source = renderDetectedSqliteConfig(
      await inspectDetectedProject({ projectRoot: root }),
    );
    expect(source).toContain(
      "Other SQLite files found: data/development.sqlite.",
    );
    expect(source).toContain(
      "prisma/migrations use a Prisma or Drizzle layout whose configuration doesn't name SQLite, so SQLite rehearsals do not read it.",
    );
    expect(source).toContain(
      '// environmentVariables: { DATABASE_PATH: "primary:SQLITE_DATABASE_PATH" },',
    );
    await writeFile(join(root, "rehearsal.config.mjs"), source);
    const loaded = await loadWrittenConfig(root);
    expect(loaded.config.runtime.target).toBe("sqlite");
    expect(loaded.config.sqlite).toMatchObject({
      sourceDatabase: "data/backup.sqlite",
      migrationDirectory: "migrations",
      maximumBytes: 64 * 1024 * 1024,
    });
  });

  it("marks a missing source file and migration folder for review", async () => {
    const root = await makeProject({
      "drizzle.config.ts": 'export default { dialect: "sqlite" };',
    });
    const source = renderDetectedSqliteConfig(
      await inspectDetectedProject({ projectRoot: root }),
    );
    expect(source).toContain("no SQLite file was found.");
    expect(source).toContain('sourceDatabase: "data/development.sqlite"');
    expect(source).toContain("No plain SQL migration folder was found.");
    expect(source).toContain('migrationDirectory: "migrations"');
  });
});

describe("rehearsal setup for SQLite", () => {
  it("defaults a detected SQLite project to a SQLite plan with no ports", async () => {
    const root = await makeProject({
      "data/development.sqlite": SQLITE_FILE,
      "migrations/20260101000000_create.sql": "CREATE TABLE a (id INTEGER);",
    });
    const plan = await planRehearsalSetup({ projectRoot: root });
    expect(plan).toMatchObject({
      target: "sqlite",
      ports: {},
      requiresAvailablePorts: false,
    });
    expect(plan.files.map(({ path, action }) => ({ path, action }))).toEqual([
      { path: "rehearsal.config.mjs", action: "create" },
      { path: ".gitignore", action: "create" },
    ]);
    expect(summarizeRehearsalSetup(plan, { mode: "preview" }).ports).toEqual(
      {},
    );
    await applyRehearsalSetup(plan);
    expect((await loadWrittenConfig(root)).config.runtime.target).toBe(
      "sqlite",
    );
    const again = await planRehearsalSetup({ projectRoot: root });
    expect(again.files.every(({ action }) => action === "unchanged")).toBe(
      true,
    );
  });

  it("accepts --target=sqlite and refuses to switch an existing SQLite config", async () => {
    const root = await makeProject({ "data/development.sqlite": SQLITE_FILE });
    const preview = JSON.parse(
      (
        await executePublicCli(
          process.execPath,
          [cliPath, "setup", "--target=sqlite", "--json"],
          { cwd: root },
        )
      ).stdout,
    );
    expect(preview.data).toMatchObject({
      mode: "preview",
      target: "sqlite",
      ports: {},
      configurationAction: "create",
    });
    expect(preview.data).not.toHaveProperty("containerEngines");
    const text = (
      await executePublicCli(
        process.execPath,
        [cliPath, "setup", "--target=sqlite", "--plain"],
        { cwd: root },
      )
    ).stdout;
    expect(text).toContain("Database: SQLite");
    expect(text).toContain("Detected SQLite: data/development.sqlite");
    expect(text).toContain(
      "Runtime: inside Node.js; no ports, container engine, or VM",
    );
    await applyRehearsalSetup(
      await planRehearsalSetup({ projectRoot: root, target: "sqlite" }),
    );
    // Resolve the written config's import from this checkout, not an installed package.
    await loadWrittenConfig(root);
    await expect(
      planRehearsalSetup({ projectRoot: root, target: "postgresql" }),
    ).rejects.toThrow(
      "The existing Rehearsal configuration targets sqlite; setup will not replace it with postgresql.",
    );
    const refused = await promisify(execFile)(
      process.execPath,
      [cliPath, "setup", "--target=percona", "--json"],
      { cwd: root, encoding: "utf8" },
    ).catch((error) => error);
    expect(refused.code).not.toBe(0);
    expect(refused.stdout).toContain(
      "--target must be supabase, postgresql, sqlite, mysql or mariadb.",
    );
    await expect(
      planRehearsalSetup({ projectRoot: root, target: "mysql" }),
    ).rejects.toThrow(
      "The existing Rehearsal configuration targets sqlite; setup will not replace it with mysql.",
    );
  });
});

describe("rehearsal init for SQLite", () => {
  it("previews the SQLite template and reports every detected migration layout", async () => {
    const root = await makeProject({
      "data/development.sqlite": SQLITE_FILE,
      "migrations/20260101000000_create.sql": "CREATE TABLE a (id INTEGER);",
    });
    const preview = JSON.parse(
      (
        await executePublicCli(process.execPath, [cliPath, "init", "--json"], {
          cwd: root,
        })
      ).stdout,
    );
    expect(preview.data.source).toContain('target: "sqlite"');
    expect(preview.data.detected).toMatchObject({
      hasMigrations: false,
      migrationHistory: true,
      sqliteDatabases: ["data/development.sqlite"],
    });
    const text = (
      await executePublicCli(process.execPath, [cliPath, "init", "--plain"], {
        cwd: root,
      })
    ).stdout;
    expect(text).toContain("Detected SQLite: data/development.sqlite");
    expect(text).toContain("Detected migrations: yes");
  });
});
