import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  detectedRuntimeTarget,
  inspectDetectedProject,
  loadRehearsalConfig,
  renderDetectedConfig,
  renderDetectedPostgresqlConfig,
} from "../../../../dist/src/project/configuration.mjs";
import { discoverProjectProfile } from "../../../../dist/src/project/project_discovery.mjs";
import { detectMigrationTools } from "../../../../dist/src/project/discovery/project_migration_tool_detection.mjs";
import { executePublicCli } from "../../../helpers/public_cli.mjs";

const configurationModuleUrl = pathToFileURL(
  join(process.cwd(), "dist/src/project/configuration.mjs"),
).href;
const roots = [];
const project = async (manifest = {}) => {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-tool-detection-"));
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
const install = (root, versions) =>
  Promise.all(
    Object.entries(versions).map(([name, version]) =>
      file(
        root,
        `node_modules/${name}/package.json`,
        JSON.stringify({ name, version }),
      ),
    ),
  );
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

const DRIZZLE = {
  "drizzle-kit": "0.31.11",
  "drizzle-orm": "0.45.4",
  pg: "8.23.1",
};

describe("migration tool detection during setup", () => {
  it("writes ready Drizzle settings when the supported versions are installed", async () => {
    const root = await project({
      dependencies: { "drizzle-orm": "0.45.4", pg: "8.23.1" },
      devDependencies: { "drizzle-kit": "0.31.11" },
    });
    await file(
      root,
      "drizzle.config.ts",
      'export default { dialect: "postgresql", out: "./db/drizzle" };',
    );
    await file(root, "db/drizzle/meta/_journal.json", "{}");
    await install(root, DRIZZLE);
    const detected = await inspectDetectedProject({ projectRoot: root });
    expect(detected.migrationTools).toEqual([
      expect.objectContaining({
        kind: "drizzle",
        migrationDirectory: "db/drizzle",
        problem: null,
      }),
    ]);
    expect(detectedRuntimeTarget(detected)).toBe("postgresql");
    const source = renderDetectedPostgresqlConfig(detected);
    expect(postgresqlBlock(source)).toContain(
      "Detected Drizzle with the supported versions installed.",
    );
    expect(postgresqlBlock(source)).not.toContain("CHECK");
    const loaded = await loads(root, source);
    expect(loaded.config.postgresql.migrationTool).toEqual({
      kind: "drizzle",
      kitVersion: "0.31.11",
      ormVersion: "0.45.4",
      driver: "pg",
      driverVersion: "8.23.1",
      packageDirectory: "node_modules/drizzle-kit",
      ormPackageDirectory: "node_modules/drizzle-orm",
      driverPackageDirectory: "node_modules/pg",
    });
    expect(loaded.paths.migrationDirectory).toBe(join(root, "db/drizzle"));
  });

  it("writes ready Prisma 7 settings from a PostgreSQL migration history", async () => {
    const root = await project({ devDependencies: { prisma: "7.10.1" } });
    await file(
      root,
      "prisma/migrations/migration_lock.toml",
      'provider = "postgresql"\n',
    );
    await install(root, { prisma: "7.10.1" });
    const detected = await inspectDetectedProject({ projectRoot: root });
    const loaded = await loads(root, renderDetectedPostgresqlConfig(detected));
    expect(loaded.config.postgresql.migrationTool).toEqual({
      kind: "prisma",
      version: "7.10.1",
      packageDirectory: "node_modules/prisma",
    });
    expect(loaded.paths.migrationDirectory).toBe(
      join(root, "prisma/migrations"),
    );
  });

  it("writes ready Prisma 8 settings with the compiled contract it found", async () => {
    const root = await project({ devDependencies: { prisma: "8.0.0-rc.25" } });
    await file(root, "prisma/contract.json", "{}");
    await mkdir(join(root, "migrations/app"), { recursive: true });
    await mkdir(join(root, "migrations/snapshots"), { recursive: true });
    await install(root, {
      "@prisma/orm-toolchain": "8.0.0-rc.25",
      "@prisma/orm-postgres": "8.0.0-rc.25",
    });
    const detected = await inspectDetectedProject({ projectRoot: root });
    const loaded = await loads(root, renderDetectedPostgresqlConfig(detected));
    expect(loaded.config.postgresql.migrationTool).toMatchObject({
      kind: "prisma8",
      contractFile: "prisma/contract.json",
    });
    expect(loaded.paths.migrationDirectory).toBe(join(root, "migrations"));
  });

  it("writes ready Knex settings for a folder of .cjs migrations", async () => {
    const root = await project({
      dependencies: { knex: "3.3.0", pg: "8.23.1" },
    });
    await file(root, "database/migrations/20260101000000_init.cjs", "");
    await install(root, { knex: "3.3.0", pg: "8.23.1" });
    const detected = await inspectDetectedProject({ projectRoot: root });
    const loaded = await loads(root, renderDetectedPostgresqlConfig(detected));
    expect(loaded.config.postgresql.migrationTool).toMatchObject({
      kind: "knex",
      packageDirectory: "node_modules/knex",
      driverPackageDirectory: "node_modules/pg",
    });
    expect(loaded.paths.migrationDirectory).toBe(
      join(root, "database/migrations"),
    );
  });

  it("explains a version mismatch and leaves the settings commented out", async () => {
    const root = await project({ dependencies: { knex: "^3.1.0", pg: "^8" } });
    await file(root, "migrations/20260101000000_init.cjs", "");
    await install(root, { knex: "3.1.0", pg: "8.23.1" });
    const detected = await inspectDetectedProject({ projectRoot: root });
    expect(detected.migrationTools[0].problem).toBe(
      "This project has knex 3.1.0; Rehearsal supports exactly knex 3.3.0.",
    );
    const source = renderDetectedPostgresqlConfig(detected);
    expect(postgresqlBlock(source)).toContain(
      "// CHECK: this project appears to use Knex.",
    );
    expect(postgresqlBlock(source)).toContain("// migrationTool: {");
    expect(postgresqlBlock(source)).toContain("docs/knex.md");
    const loaded = await loads(root, source);
    expect(loaded.config.postgresql.migrationTool).toBeUndefined();
  });

  it("names packages that are not installed yet", async () => {
    const root = await project({ devDependencies: { prisma: "7.10.1" } });
    await mkdir(join(root, "prisma/migrations"), { recursive: true });
    const [tool] = await detectMigrationTools(root, { prisma: "7.10.1" });
    expect(tool.problem).toBe(
      "Not installed: prisma. Install your dependencies.",
    );
    expect(tool.packages).toEqual([
      expect.objectContaining({ name: "prisma", installedVersion: null }),
    ]);
  });

  it("does not trust a package manifest that names another package or a linked folder", async () => {
    const root = await project({
      dependencies: { knex: "3.3.0", pg: "8.23.1" },
    });
    const store = await project();
    await file(root, "migrations/20260101000000_init.cjs", "");
    await file(
      root,
      "node_modules/knex/package.json",
      JSON.stringify({ name: "not-knex", version: "3.3.0" }),
    );
    await file(
      store,
      "pg/package.json",
      JSON.stringify({ name: "pg", version: "8.23.1" }),
    );
    await symlink(join(store, "pg"), join(root, "node_modules/pg"), "dir");
    const [tool] = await detectMigrationTools(root, {
      knex: "3.3.0",
      pg: "8.23.1",
    });
    expect(tool.packages).toEqual([
      expect.objectContaining({
        name: "knex",
        installedVersion: null,
        linked: false,
      }),
      expect.objectContaining({
        name: "pg",
        installedVersion: null,
        linked: true,
      }),
    ]);
    expect(tool.problem).toBe(
      "Installed as links, which Rehearsal does not run: pg. Install real folders in node_modules (with pnpm, set node-linker=hoisted). Not installed: knex. Install your dependencies.",
    );
  });

  it("asks people to choose when several tools are found", async () => {
    const root = await project({
      dependencies: { knex: "3.3.0", pg: "8.23.1" },
    });
    await mkdir(join(root, "prisma/migrations"), { recursive: true });
    await file(root, "drizzle/meta/_journal.json", "{}");
    const detected = await inspectDetectedProject({ projectRoot: root });
    expect(detected.migrationTools.map(({ kind }) => kind)).toEqual([
      "prisma",
      "drizzle",
      "knex",
    ]);
    const block = postgresqlBlock(renderDetectedPostgresqlConfig(detected));
    expect(block).toContain(
      "// CHECK: found more than one migration tool: Prisma 7 (prisma/migrations), Drizzle (drizzle), Knex (migrations).",
    );
    expect(block).not.toContain("migrationTool: {");
  });

  it("leaves SQLite tools and non-PostgreSQL Knex drivers to their own setup", async () => {
    const root = await project({
      dependencies: { knex: "3.3.0", "better-sqlite3": "12.0.0" },
    });
    await file(
      root,
      "prisma/schema.prisma",
      'datasource db {\n  provider = "sqlite"\n  url = "file:./dev.db"\n}\n',
    );
    await mkdir(join(root, "prisma/migrations"), { recursive: true });
    const detected = await inspectDetectedProject({ projectRoot: root });
    expect(detected.migrationTools).toEqual([]);
    expect(detectedRuntimeTarget(detected)).toBe("sqlite");
    const lockedSqlite = await project();
    await file(
      lockedSqlite,
      "prisma/migrations/migration_lock.toml",
      'provider = "sqlite"\n',
    );
    expect(await detectMigrationTools(lockedSqlite, {})).toEqual([]);
    const mysql = await project();
    await file(
      mysql,
      "prisma/schema.prisma",
      'datasource db {\n  provider = "mysql"\n}\n',
    );
    await mkdir(join(mysql, "prisma/migrations"), { recursive: true });
    await file(
      mysql,
      "drizzle.config.ts",
      'export default { dialect: "mysql" };',
    );
    await file(mysql, "drizzle/meta/_journal.json", "{}");
    expect(
      (await inspectDetectedProject({ projectRoot: mysql })).migrationTools,
    ).toEqual([]);
  });

  it("prefers PostgreSQL when a stray SQLite file sits beside a detected tool", async () => {
    const root = await project({
      dependencies: { knex: "3.3.0", pg: "8.23.1" },
    });
    await file(root, "data/cache.sqlite", "SQLite format 3\0");
    const detected = await inspectDetectedProject({ projectRoot: root });
    expect(detected.sqliteDatabases).toEqual(["data/cache.sqlite"]);
    expect(detectedRuntimeTarget(detected)).toBe("postgresql");
  });

  it("keeps plain SQL output unchanged and notes tools Supabase does not run", async () => {
    const plain = await project();
    await mkdir(join(plain, "db/migrations"), { recursive: true });
    const detected = await inspectDetectedProject({ projectRoot: plain });
    expect(detected.migrationTools).toEqual([]);
    expect(postgresqlBlock(renderDetectedPostgresqlConfig(detected))).toBe(
      'postgresql: {\n    migrationDirectory: "db/migrations",\n    ',
    );
    const supabase = await project();
    await file(supabase, "supabase/config.toml", 'project_id = "app"\n');
    await file(supabase, "drizzle/meta/_journal.json", "{}");
    const source = renderDetectedConfig(
      await inspectDetectedProject({ projectRoot: supabase }),
    );
    expect(source).toContain("// CHECK: found Drizzle migrations in drizzle.");
    expect(source).toContain('runtime.target "postgresql"');
  });
});

describe("migration tool setup summary", () => {
  it("tells people in the setup preview what it did with the tool", async () => {
    const root = await project({
      dependencies: { knex: "3.3.0", pg: "8.23.1" },
    });
    await file(root, "migrations/20260101000000_init.cjs", "");
    await install(root, { knex: "3.3.0", pg: "8.23.1" });
    const preview = async () =>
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
      ).stdout;
    expect(await preview()).toContain(
      "Migration tool: Knex, supported versions installed; settings added",
    );
    await install(root, { pg: "8.11.0" });
    const mismatch = (await preview()).replace(/\s+/gu, " ");
    expect(mismatch).toContain(
      "Migration tool: Knex; settings left commented out until this is fixed: This project has pg 8.11.0; Rehearsal supports exactly pg 8.23.1.",
    );
  }, 15_000);
});

describe("migration tool discovery", () => {
  it("suggests ready settings and shows installed versions", async () => {
    const root = await project({
      dependencies: { "drizzle-orm": "0.45.4", pg: "8.23.1" },
      devDependencies: { "drizzle-kit": "0.31.11" },
    });
    await file(root, "drizzle/meta/_journal.json", "{}");
    await install(root, DRIZZLE);
    const result = await profile(root);
    expect(result.detected).toContainEqual(
      expect.objectContaining({
        id: "database.drizzle.packages",
        value: [
          "drizzle-kit 0.31.11 (supported)",
          "drizzle-orm 0.45.4 (supported)",
          "pg 8.23.1 (supported)",
        ],
      }),
    );
    expect(result.suggested).toContainEqual(
      expect.objectContaining({
        id: "database.migrationTool.settings",
        value: "Drizzle (drizzle-kit 0.31.11, drizzle-orm 0.45.4, pg 8.23.1)",
        configPath: "postgresql.migrationTool",
      }),
    );
    expect(result.suggested).toContainEqual(
      expect.objectContaining({
        id: "database.migrationDirectory",
        value: "drizzle",
        configPath: "postgresql.migrationDirectory",
      }),
    );
    expect(
      result.decisions.some(
        ({ configPath }) => configPath === "postgresql.migrationTool",
      ),
    ).toBe(false);
    expect(result.configuration.fields).toContainEqual(
      expect.objectContaining({
        path: "postgresql.migrationTool",
        status: "suggested",
      }),
    );
  });

  it("agrees with setup on the Drizzle folder and database", async () => {
    const custom = await project();
    await file(
      custom,
      "drizzle.config.ts",
      'export default { dialect: "postgresql", out: "./db/drizzle" };',
    );
    await file(custom, "db/drizzle/meta/_journal.json", "{}");
    await install(custom, DRIZZLE);
    expect((await profile(custom)).suggested).toContainEqual(
      expect.objectContaining({
        id: "database.migrationDirectory",
        value: "db/drizzle",
      }),
    );
    const sqlite = await project();
    await file(
      sqlite,
      "drizzle.config.ts",
      'export default { dialect: "sqlite" };',
    );
    await file(sqlite, "drizzle/meta/_journal.json", "{}");
    const result = await profile(sqlite);
    expect(result.detected.some(({ id }) => id.endsWith(".packages"))).toBe(
      false,
    );
    expect(
      result.suggested.some(
        ({ configPath }) => configPath === "postgresql.migrationTool",
      ),
    ).toBe(false);
  });

  it("keeps the decision and shows what to install when versions differ", async () => {
    const root = await project({ devDependencies: { prisma: "7.4.0" } });
    await mkdir(join(root, "prisma/migrations"), { recursive: true });
    await install(root, { prisma: "7.4.0" });
    const result = await profile(root);
    expect(result.detected).toContainEqual(
      expect.objectContaining({
        id: "database.prisma.packages",
        value: ["prisma 7.4.0 (Rehearsal needs 7.10.1)"],
      }),
    );
    expect(result.decisions).toContainEqual(
      expect.objectContaining({ value: "Prisma requires explicit selection" }),
    );
    expect(
      result.suggested.some(
        ({ configPath }) => configPath === "postgresql.migrationTool",
      ),
    ).toBe(false);
  });
});
