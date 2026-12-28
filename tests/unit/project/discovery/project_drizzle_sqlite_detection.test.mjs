import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  detectedRuntimeTarget,
  inspectDetectedProject,
  loadRehearsalConfig,
  renderDetectedPostgresqlConfig,
  renderDetectedSqliteConfig,
} from "../../../../dist/src/project/configuration.mjs";
import { executePublicCli } from "../../../helpers/public_cli.mjs";

const configurationModuleUrl = pathToFileURL(
  join(process.cwd(), "dist/src/project/configuration.mjs"),
).href;
const SQLITE_FILE = Buffer.concat([
  Buffer.from("SQLite format 3\0", "latin1"),
  Buffer.alloc(84),
]);
// drizzle-kit 0.31.11's output for a books table.
const MIGRATION =
  "CREATE TABLE `books` (\n\t`id` integer PRIMARY KEY NOT NULL,\n\t`title` text NOT NULL\n);\n";
const JOURNAL = JSON.stringify({
  version: "7",
  dialect: "sqlite",
  entries: [
    {
      idx: 0,
      version: "6",
      when: 1798326992204,
      tag: "0000_create_books",
      breakpoints: true,
    },
  ],
});
const CONFIG = (body) => `import { defineConfig } from "drizzle-kit";

export default defineConfig({
${body}
});
`;
const SQLITE_CONFIG = CONFIG(`  // dialect: "postgresql",
  dialect: "sqlite",
  schema: "./src/schema.ts",
  dbCredentials: { url: "file:./data/app.db" },`);
const roots = [];
const file = async (root, path, contents = "") => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), contents);
};
const project = async (files) => {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-drizzle-detection-"));
  roots.push(root);
  await file(
    root,
    "package.json",
    JSON.stringify({
      name: "library",
      scripts: { dev: "node server.js", test: "node --test" },
    }),
  );
  for (const [path, contents] of Object.entries(files))
    await file(root, path, contents);
  return root;
};
const migrations = (folder = "drizzle") => ({
  [`${folder}/0000_create_books.sql`]: MIGRATION,
  [`${folder}/meta/_journal.json`]: JOURNAL,
  [`${folder}/meta/0000_snapshot.json`]: "{}",
});
const drizzleFormat = async (root) =>
  (await inspectDetectedProject({ projectRoot: root })).migrationFormats.find(
    ({ kind }) => kind === "drizzle",
  ) ?? null;
const loadWrittenConfig = async (root, source) => {
  const path = join(root, "rehearsal.config.mjs");
  await writeFile(
    path,
    source.replace(
      '"@rehearsal-db/core"',
      JSON.stringify(configurationModuleUrl),
    ),
  );
  return loadRehearsalConfig({ projectRoot: root });
};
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

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("Drizzle on SQLite setup detection", () => {
  it("targets SQLite and writes the Drizzle format and the file the configuration names", async () => {
    const root = await project({
      "drizzle.config.ts": SQLITE_CONFIG,
      ...migrations(),
      "data/app.db": SQLITE_FILE,
      "data/fixture.sqlite": SQLITE_FILE,
    });
    const detected = await inspectDetectedProject({ projectRoot: root });
    expect(detectedRuntimeTarget(detected)).toBe("sqlite");
    expect(detected.migrationFormats).toEqual([
      {
        kind: "drizzle",
        name: "Drizzle",
        migrationDirectory: "drizzle",
        evidence: ["drizzle.config.ts", "drizzle/meta/_journal.json"],
        problem:
          "drizzle.config.ts sets a SQLite dialect, so these Drizzle migrations rehearse only with the SQLite database choice.",
        sqliteProblem: null,
      },
    ]);
    // The file the configuration names comes first, ahead of the others found.
    expect(detected.sqliteDatabases).toEqual([
      "data/app.db",
      "data/fixture.sqlite",
    ]);
    expect(detected.remoteSqliteConfig).toBeUndefined();
    const source = renderDetectedSqliteConfig(detected);
    expect(source).toContain(
      "// Detected Drizzle migrations from drizzle.config.ts. Rehearsal applies each section of their SQL itself, as drizzle-orm's migrator does, and writes Drizzle's own __drizzle_migrations rows.",
    );
    expect(source).toContain("docs/drizzle.md#sqlite-projects");
    expect(source).not.toContain("use a Prisma or Drizzle layout");
    expect(await setupPreview(root)).toContain(
      "Migration format: Drizzle; settings added",
    );
    const loaded = await loadWrittenConfig(root, source);
    expect(loaded.config.runtime.target).toBe("sqlite");
    expect(loaded.config.sqlite).toMatchObject({
      sourceDatabase: "data/app.db",
      migrationDirectory: "drizzle",
      migrationFormat: { kind: "drizzle" },
    });
  }, 20_000);

  it("reads out and a plain path, and names the file before it exists", async () => {
    const root = await project({
      "drizzle.config.mjs": CONFIG(`  dialect: "turso",
  out: "./db/migrations",
  dbCredentials: { url: "local.db?mode=rwc" },`),
      ...migrations("db/migrations"),
    });
    const detected = await inspectDetectedProject({ projectRoot: root });
    expect(await drizzleFormat(root)).toMatchObject({
      migrationDirectory: "db/migrations",
      evidence: ["drizzle.config.mjs", "db/migrations/meta/_journal.json"],
      sqliteProblem: null,
    });
    expect(detected.sqliteDatabases).toEqual(["local.db"]);
    expect(renderDetectedSqliteConfig(detected)).toContain(
      'sourceDatabase: "local.db",',
    );
  });

  it("never reads a remote libSQL or Turso database, and keeps no part of its URL", async () => {
    for (const url of [
      "libsql://library-owner.turso.io",
      "https://library-owner.turso.io",
      "wss://library-owner.turso.io",
    ]) {
      const root = await project({
        "drizzle.config.ts": CONFIG(`  dialect: "turso",
  dbCredentials: { url: "${url}", authToken: process.env.TURSO_AUTH_TOKEN },`),
        ...migrations(),
      });
      const detected = await inspectDetectedProject({ projectRoot: root });
      expect(detected.remoteSqliteConfig).toBe("drizzle.config.ts");
      expect(detected.sqliteDatabases).toEqual([]);
      const source = renderDetectedSqliteConfig(detected);
      expect(source).toContain(
        "// CHECK: drizzle.config.ts points Drizzle at a remote libSQL or Turso database, which Rehearsal never reads; no SQLite file was found. Set the local development file Rehearsal should snapshot.",
      );
      expect(source).not.toContain("turso.io");
      expect(JSON.stringify(detected)).not.toContain("turso.io");
    }
    // A path outside the project, or one read from the environment, is not proposed.
    for (const url of [
      '"file:../shared/app.db"',
      '"file:///var/app.db"',
      '":memory:"',
      "process.env.DB_FILE_NAME",
    ]) {
      const root = await project({
        "drizzle.config.ts": CONFIG(`  dialect: "sqlite",
  dbCredentials: { url: ${url} },`),
        ...migrations(),
      });
      const detected = await inspectDetectedProject({ projectRoot: root });
      expect(detected.sqliteDatabases, url).toEqual([]);
      expect(detected.remoteSqliteConfig, url).toBeUndefined();
    }
  });

  it("proposes the better-sqlite3 driver when drizzle-kit would apply the files with it", async () => {
    const withPackages = async (packages, config = SQLITE_CONFIG) => {
      const root = await project({
        "drizzle.config.ts": config,
        ...migrations(),
      });
      await writeFile(
        join(root, "package.json"),
        JSON.stringify({ name: "library", ...packages }),
      );
      return {
        root,
        detected: await inspectDetectedProject({ projectRoot: root }),
      };
    };
    for (const packages of [
      { dependencies: { "better-sqlite3": "13.2.0", "drizzle-orm": "0.45.4" } },
      {
        dependencies: { "drizzle-orm": "0.45.4" },
        devDependencies: { "better-sqlite3": "13.2.0" },
      },
    ]) {
      const { root, detected } = await withPackages(packages);
      expect(detected.migrationFormats[0]).toMatchObject({
        sqliteDriver: "better-sqlite3",
        sqliteNote:
          'package.json has better-sqlite3 and not @libsql/client, so Drizzle applies these files with foreign keys on, and driver: "better-sqlite3" makes Rehearsal do the same. Remove driver if this project turns foreign keys off around migrate(), or applies its migrations with @libsql/client.',
      });
      const source = renderDetectedSqliteConfig(detected);
      expect(source).toContain(
        '    // CHECK: package.json has better-sqlite3 and not @libsql/client, so Drizzle applies these files with foreign keys on, and driver: "better-sqlite3" makes Rehearsal do the same.\n    // Remove driver if this project turns foreign keys off around migrate(), or applies its migrations with @libsql/client.\n    migrationDirectory: "drizzle",\n    migrationFormat: { kind: "drizzle", driver: "better-sqlite3" },',
      );
      expect(
        (await loadWrittenConfig(root, source)).config.sqlite.migrationFormat,
      ).toEqual({ kind: "drizzle", driver: "better-sqlite3" });
    }
    expect(
      await setupPreview(
        (
          await withPackages({
            dependencies: { "better-sqlite3": "13.2.0" },
          })
        ).root,
      ),
    ).toContain(
      "Migration format: Drizzle with the better-sqlite3 driver; settings added",
    );
    // With both installed drizzle-kit migrate uses @libsql/client: libsql stays,
    // and the note says how to choose the other.
    const both = await withPackages({
      dependencies: { "@libsql/client": "0.18.0", "better-sqlite3": "13.2.0" },
    });
    expect(both.detected.migrationFormats[0]).not.toHaveProperty(
      "sqliteDriver",
    );
    const bothSource = renderDetectedSqliteConfig(both.detected);
    expect(bothSource).toContain(
      '    // CHECK: package.json has both @libsql/client and better-sqlite3.\n    // drizzle-kit migrate uses @libsql/client, with foreign keys off while migrations run, and Rehearsal does the same.\n    // If this project applies them with drizzle-orm\'s better-sqlite3 migrator instead, add driver: "better-sqlite3" to migrationFormat.\n    migrationDirectory: "drizzle",\n    migrationFormat: { kind: "drizzle" },',
    );
    expect(await setupPreview(both.root)).toContain(
      "Migration format: Drizzle; settings added",
    );
    expect(
      (await loadWrittenConfig(both.root, bothSource)).config.sqlite
        .migrationFormat,
    ).toEqual({ kind: "drizzle" });
    // libsql alone, neither package, the turso dialect and a driver the
    // configuration names itself all keep libsql, with nothing to confirm.
    for (const [packages, config] of [
      [{ dependencies: { "@libsql/client": "0.18.0" } }, SQLITE_CONFIG],
      [{ dependencies: { "drizzle-orm": "0.45.4" } }, SQLITE_CONFIG],
      [
        { dependencies: { "better-sqlite3": "13.2.0" } },
        SQLITE_CONFIG.replace('dialect: "sqlite"', 'dialect: "turso"'),
      ],
      [
        { dependencies: { "better-sqlite3": "13.2.0" } },
        SQLITE_CONFIG.replace(
          'dialect: "sqlite",',
          'dialect: "sqlite",\n  driver: "expo",',
        ),
      ],
    ]) {
      const { detected } = await withPackages(packages, config);
      const [format] = detected.migrationFormats;
      expect(format, config).toMatchObject({ kind: "drizzle" });
      expect(format, config).not.toHaveProperty("sqliteNote");
      expect(format, config).not.toHaveProperty("sqliteDriver");
      expect(renderDetectedSqliteConfig(detected)).toContain(
        'migrationFormat: { kind: "drizzle" },',
      );
    }
  }, 30_000);

  it("leaves D1 projects to wrangler, which applies their Drizzle files", async () => {
    const d1 = CONFIG(`  dialect: "sqlite",
  driver: "d1-http",
  out: "migrations",`);
    const root = await project({
      "drizzle.config.ts": d1,
      ...migrations("migrations"),
    });
    expect(await drizzleFormat(root)).toBeNull();
    const withWrangler = await project({
      "drizzle.config.ts": SQLITE_CONFIG.replace(
        "dbCredentials",
        'out: "migrations",\n  dbCredentials',
      ),
      "wrangler.toml": '[[d1_databases]]\nbinding = "DB"\n',
      "migrations/0001_create_books.sql": MIGRATION,
    });
    const detected = await inspectDetectedProject({
      projectRoot: withWrangler,
    });
    expect(detected.migrationFormats.map(({ kind }) => kind)).toEqual(["d1"]);
  });

  it("keeps the settings with a CHECK when a rehearsal would refuse the folder", async () => {
    const problem = async (files) =>
      (await drizzleFormat(await project(files))).sqliteProblem;
    expect(
      await problem({
        "drizzle.config.ts": SQLITE_CONFIG,
        "drizzle/0000_create_books.sql": MIGRATION,
      }),
    ).toBe(
      "The Drizzle migrations folder drizzle/ has no meta/_journal.json, which Drizzle reads to find its migrations.",
    );
    const unlisted = await problem({
      "drizzle.config.ts": SQLITE_CONFIG,
      ...migrations(),
      "drizzle/seed.sql": "INSERT INTO books VALUES (1, 'Dune');",
    });
    expect(unlisted).toBe(
      'The Drizzle migrations folder drizzle/ has "seed.sql", which meta/_journal.json doesn\'t list, so Drizzle would never apply it.',
    );
    expect(unlisted).not.toContain(tmpdir());
    const root = await project({
      "drizzle.config.ts": SQLITE_CONFIG,
      ...migrations(),
      "drizzle/seed.sql": "select 1;",
    });
    const source = renderDetectedSqliteConfig(
      await inspectDetectedProject({ projectRoot: root }),
    );
    expect(source).toContain(
      "// CHECK: this project appears to keep Drizzle migrations, but a rehearsal refuses them as they are:",
    );
    expect(source).toContain('migrationFormat: { kind: "drizzle" },');
  });

  it("never writes the SQLite Drizzle format into a PostgreSQL config", async () => {
    const root = await project({
      "drizzle.config.ts": SQLITE_CONFIG,
      ...migrations(),
    });
    const source = renderDetectedPostgresqlConfig(
      await inspectDetectedProject({ projectRoot: root }),
    );
    expect(source).toContain(
      '// CHECK: found Drizzle migrations for SQLite in drizzle: drizzle.config.ts sets a SQLite dialect. Rehearse them with runtime.target "sqlite".',
    );
    expect(source).not.toContain('kind: "drizzle"');
    expect(await setupPreview(root, "--target=postgresql")).toContain(
      "Migration format: Drizzle for SQLite found; it runs only with the SQLite database choice",
    );
    expect(await readFile(join(root, "drizzle.config.ts"), "utf8")).toBe(
      SQLITE_CONFIG,
    );
  }, 20_000);
});
