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
import {
  detectMigrationTools,
  detectMysqlMigrationTools,
} from "../../../../dist/src/project/discovery/project_migration_tool_detection.mjs";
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
      "Installed through links Rehearsal does not follow: pg. Rehearsal follows only links into the node_modules/.pnpm, .bun or .store folder inside this project. Reinstall so the packages live inside the project (with pnpm, turn off the global virtual store), or install real folders (with pnpm, set node-linker=hoisted). Not installed: knex. Install your dependencies.",
    );
  });

  it.each([
    ".pnpm/knex@3.3.0_pg@8.23.1/node_modules/knex",
    ".bun/knex@3.3.0+5e0609b09ae208c8/node_modules/knex",
    ".store/knex-virtual-8b2d0c1f66/package",
  ])(
    "reads the version through a package-manager link into %s",
    async (store) => {
      const root = await project({
        dependencies: { knex: "3.3.0", pg: "8.23.1" },
      });
      await file(root, "migrations/20260101000000_init.cjs", "");
      await file(
        root,
        `node_modules/${store}/package.json`,
        JSON.stringify({ name: "knex", version: "3.3.0" }),
      );
      await symlink(store, join(root, "node_modules/knex"), "dir");
      await install(root, { pg: "8.23.1" });
      const [tool] = await detectMigrationTools(root, {
        knex: "3.3.0",
        pg: "8.23.1",
      });
      expect(tool.packages[0]).toEqual(
        expect.objectContaining({
          name: "knex",
          installedVersion: "3.3.0",
          linked: false,
        }),
      );
      expect(tool.problem).toBeNull();
    },
  );

  it.each([
    ["a folder outside a package store", "../vendor/knex"],
    ["a store link in two steps", ".pnpm/alias"],
  ])("does not follow a link to %s", async (_label, text) => {
    const root = await project({
      dependencies: { knex: "3.3.0", pg: "8.23.1" },
    });
    await file(root, "migrations/20260101000000_init.cjs", "");
    const manifest = JSON.stringify({ name: "knex", version: "3.3.0" });
    await file(root, "vendor/knex/package.json", manifest);
    await file(
      root,
      "node_modules/.pnpm/knex@3.3.0/node_modules/knex/package.json",
      manifest,
    );
    await symlink(
      "knex@3.3.0/node_modules/knex",
      join(root, "node_modules/.pnpm/alias"),
      "dir",
    );
    await symlink(text, join(root, "node_modules/knex"), "dir");
    await install(root, { pg: "8.23.1" });
    const [tool] = await detectMigrationTools(root, {
      knex: "3.3.0",
      pg: "8.23.1",
    });
    expect(tool.packages[0]).toEqual(
      expect.objectContaining({ installedVersion: null, linked: true }),
    );
    expect(tool.problem).toMatch(
      /^Installed through links Rehearsal does not follow: knex\./u,
    );
  });

  it("names Yarn Plug'n'Play and its workaround when packages are not in node_modules", async () => {
    const root = await project({
      dependencies: { knex: "3.3.0", pg: "8.23.1" },
    });
    await file(root, "migrations/20260101000000_init.cjs", "");
    await file(root, ".pnp.cjs", "");
    const [tool] = await detectMigrationTools(root, {
      knex: "3.3.0",
      pg: "8.23.1",
    });
    expect(tool.problem).toBe(
      "Not installed in node_modules: knex, pg. Yarn Plug'n'Play keeps packages in zip archives, which Rehearsal can't verify. Add nodeLinker: node-modules or nodeLinker: pnpm to .yarnrc.yml, then run yarn install.",
    );
  });

  it("names required packages nobody installed, as a run refuses them", async () => {
    const root = await project({
      dependencies: { knex: "3.3.0", pg: "8.23.1" },
    });
    await file(root, "migrations/20260101000000_init.cjs", "");
    await file(root, "yarn.lock", "");
    await install(root, { pg: "8.23.1" });
    // Yarn installs no peer dependencies, so Knex's peer stays missing.
    await file(
      root,
      "node_modules/knex/package.json",
      JSON.stringify({
        name: "knex",
        version: "3.3.0",
        peerDependencies: { pg: "^8", tarn: "^3.0.2" },
      }),
    );
    const [tool] = await detectMigrationTools(root, {
      knex: "3.3.0",
      pg: "8.23.1",
    });
    expect(tool.packages.map((item) => item.installedVersion)).toEqual([
      "3.3.0",
      "8.23.1",
    ]);
    expect(tool.problem).toBe(
      "Not installed: tarn, which these packages or packages they use require. Yarn doesn't install peer dependencies. Run yarn add tarn.",
    );
    const discovered = await profile(root);
    expect(
      discovered.suggested.some(
        (item) => item.id === "database.migrationTool.settings",
      ),
    ).toBe(false);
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

describe("TypeORM detection", () => {
  const TYPEORM_SETTINGS = {
    kind: "typeorm",
    driver: "pg",
    driverVersion: "8.23.1",
    packageDirectory: "node_modules/typeorm",
    driverPackageDirectory: "node_modules/pg",
  };

  it("writes ready settings for the installed release and its built folder", async () => {
    for (const [version, folder] of [
      ["1.1.4", "dist/migrations"],
      ["0.3.31", "dist/src/migrations"],
    ]) {
      const root = await project({
        dependencies: { typeorm: version, pg: "8.23.1" },
      });
      await file(root, "src/migrations/1714000000000-CreateUsers.ts", "");
      await file(root, `${folder}/1714000000000-CreateUsers.js`, "");
      await file(root, `${folder}/1714000000000-CreateUsers.d.ts`, "");
      await install(root, { typeorm: version, pg: "8.23.1" });
      const detected = await inspectDetectedProject({ projectRoot: root });
      expect(detected.migrationTools).toEqual([
        expect.objectContaining({
          kind: "typeorm",
          migrationDirectory: folder,
          problem: null,
        }),
      ]);
      const source = renderDetectedPostgresqlConfig(detected);
      expect(postgresqlBlock(source)).toContain(
        "Detected TypeORM with the supported versions installed.",
      );
      expect(postgresqlBlock(source)).toContain("docs/typeorm.md");
      const loaded = await loads(root, source);
      expect(loaded.config.postgresql.migrationTool).toEqual({
        ...TYPEORM_SETTINGS,
        version,
      });
      expect(loaded.paths.migrationDirectory).toBe(join(root, folder));
    }
  });

  it("accepts plain JavaScript migrations and refuses a folder with TypeScript in it", async () => {
    const plain = await project({
      dependencies: { typeorm: "1.1.4", pg: "8.23.1" },
    });
    await file(plain, "migrations/1714000000000-CreateUsers.js", "");
    await file(plain, "migrations/index.js", "");
    await install(plain, { typeorm: "1.1.4", pg: "8.23.1" });
    const [tool] = await detectMigrationTools(plain, {
      typeorm: "1.1.4",
      pg: "8.23.1",
    });
    expect(tool).toMatchObject({
      migrationDirectory: "migrations",
      problem: null,
    });

    const mixed = await project({
      dependencies: { typeorm: "1.1.4", pg: "8.23.1" },
    });
    await file(mixed, "src/migrations/1714000000000-CreateUsers.ts", "");
    await file(mixed, "src/migrations/1714000000000-CreateUsers.js", "");
    await install(mixed, { typeorm: "1.1.4", pg: "8.23.1" });
    const [inPlace] = await detectMigrationTools(mixed, {
      typeorm: "1.1.4",
      pg: "8.23.1",
    });
    expect(inPlace.migrationDirectory).toBe("dist/migrations");
    expect(inPlace.problem).toBe(
      "The TypeORM migrations in src/migrations are TypeScript, and no folder of compiled ones was found, such as dist/migrations. Rehearsal runs the compiled JavaScript from a folder with no .ts files: build your project, then run setup again.",
    );
  });

  it("asks for a build when only TypeScript or nothing is found, and leaves the settings commented out", async () => {
    const root = await project({
      dependencies: { typeorm: "1.1.4", pg: "8.23.1" },
    });
    await file(root, "src/migrations/1714000000000-CreateUsers.ts", "");
    await install(root, { typeorm: "1.1.4", pg: "8.23.1" });
    const detected = await inspectDetectedProject({ projectRoot: root });
    expect(detected.migrationTools[0].problem).toContain(
      "The TypeORM migrations in src/migrations are TypeScript",
    );
    const source = renderDetectedPostgresqlConfig(detected);
    expect(postgresqlBlock(source)).toContain(
      "// CHECK: this project appears to use TypeORM.",
    );
    expect(postgresqlBlock(source)).toContain(
      'migrationDirectory: "dist/migrations"',
    );
    expect(postgresqlBlock(source)).toContain("// migrationTool: {");
    expect(
      (await loads(root, source)).config.postgresql.migrationTool,
    ).toBeUndefined();

    const empty = await project({
      dependencies: { typeorm: "1.1.4", pg: "8.23.1" },
    });
    await install(empty, { typeorm: "1.1.4", pg: "8.23.1" });
    const [nothing] = await detectMigrationTools(empty, {
      typeorm: "1.1.4",
      pg: "8.23.1",
    });
    expect(nothing.evidence).toEqual(["package.json#typeorm"]);
    expect(nothing.problem).toBe(
      "No compiled TypeORM migrations named <timestamp>-<Name>.js were found in dist/migrations, build/migrations or the other folders setup checks. Build your project, then set migrationDirectory to the folder your build writes them to.",
    );
  });

  it("names the supported release in the same line as the installed or declared one", async () => {
    const cases = [
      [
        { typeorm: "0.3.20" },
        "^0.3.17",
        "0.3.31",
        "This project has typeorm 0.3.20; Rehearsal supports exactly typeorm 0.3.31.",
      ],
      [
        { typeorm: "1.0.2" },
        "^1.0.0",
        "1.1.4",
        "This project has typeorm 1.0.2; Rehearsal supports exactly typeorm 1.1.4.",
      ],
      [
        {},
        "^0.3.17",
        "0.3.31",
        "Not installed: typeorm. Install your dependencies.",
      ],
      [
        {},
        "latest",
        "1.1.4",
        "Not installed: typeorm. Install your dependencies.",
      ],
    ];
    for (const [installed, declared, version, problem] of cases) {
      const root = await project();
      await file(root, "dist/migrations/1714000000000-CreateUsers.js", "");
      await install(root, { pg: "8.23.1", ...installed });
      const [tool] = await detectMigrationTools(root, {
        typeorm: declared,
        pg: "^8",
      });
      expect(tool.settings.version).toBe(version);
      expect(tool.problem).toBe(problem);
    }
  });

  it("leaves TypeORM with another database's driver to its own setup", async () => {
    for (const driver of ["mysql2", "better-sqlite3", "mssql", "mongodb"]) {
      const root = await project();
      await file(root, "dist/migrations/1714000000000-CreateUsers.js", "");
      expect(
        await detectMigrationTools(root, {
          typeorm: "1.1.4",
          [driver]: "1.0.0",
        }),
      ).toEqual([]);
      expect(
        (
          await detectMigrationTools(root, {
            typeorm: "1.1.4",
            [driver]: "1.0.0",
            pg: "8.23.1",
          })
        ).map(({ kind }) => kind),
      ).toEqual(["typeorm"]);
    }
  });

  it("suggests ready settings in discovery and keeps the decision otherwise", async () => {
    const root = await project({
      dependencies: { typeorm: "0.3.31", pg: "8.23.1" },
    });
    await file(root, "migrations/1714000000000-CreateUsers.ts", "");
    await file(root, "dist/migrations/1714000000000-CreateUsers.js", "");
    await install(root, { typeorm: "0.3.31", pg: "8.23.1" });
    const ready = await profile(root);
    expect(ready.detected).toContainEqual(
      expect.objectContaining({
        id: "database.typeorm.packages",
        value: ["typeorm 0.3.31 (supported)", "pg 8.23.1 (supported)"],
      }),
    );
    expect(ready.detected).toContainEqual(
      expect.objectContaining({ id: "database.typeorm", value: "TypeORM" }),
    );
    expect(ready.suggested).toContainEqual(
      expect.objectContaining({
        id: "database.migrationTool.settings",
        value: "TypeORM (typeorm 0.3.31, pg 8.23.1)",
      }),
    );
    expect(ready.suggested).toContainEqual(
      expect.objectContaining({
        id: "database.migrationDirectory",
        value: "dist/migrations",
      }),
    );
    expect(
      ready.decisions.some(
        ({ configPath }) => configPath === "postgresql.migrationTool",
      ),
    ).toBe(false);

    await install(root, { typeorm: "0.3.28" });
    const mismatch = await profile(root);
    expect(mismatch.detected).toContainEqual(
      expect.objectContaining({
        id: "database.typeorm.packages",
        value: [
          "typeorm 0.3.28 (Rehearsal needs 0.3.31)",
          "pg 8.23.1 (supported)",
        ],
      }),
    );
    expect(mismatch.decisions).toContainEqual(
      expect.objectContaining({ value: "TypeORM requires isolated execution" }),
    );
    expect(
      mismatch.suggested.some(
        ({ configPath }) => configPath === "postgresql.migrationTool",
      ),
    ).toBe(false);
  });
});

describe("MySQL and MariaDB tool detection", () => {
  it("finds Knex and TypeORM with mysql2, or with no other database's driver", async () => {
    const root = await project();
    await file(root, "migrations/20260101000000_init.cjs", "");
    await file(root, "dist/migrations/1714000000000-CreateUsers.js", "");
    for (const [dependencies, kinds] of [
      [{ knex: "3.3.0", mysql2: "3.25.0" }, ["knex"]],
      [{ knex: "3.3.0", mysql: "2.18.1" }, ["knex"]],
      [{ knex: "3.3.0" }, ["knex"]],
      [{ knex: "3.3.0", pg: "8.23.1" }, []],
      [{ knex: "3.3.0", "better-sqlite3": "12.0.0" }, []],
      [{ knex: "3.3.0", pg: "8.23.1", mysql2: "3.25.0" }, ["knex"]],
      [{ typeorm: "1.1.4", mysql2: "3.25.0" }, ["typeorm"]],
      [{ typeorm: "1.1.4", mongodb: "6.0.0" }, []],
      [{ typeorm: "1.1.4", mssql: "11.0.0", mysql2: "3.25.0" }, ["typeorm"]],
      [
        { knex: "3.3.0", typeorm: "1.1.4", mysql2: "3.25.0" },
        ["knex", "typeorm"],
      ],
      [{ prisma: "7.10.1", mysql2: "3.25.0" }, []],
    ])
      expect(
        (await detectMysqlMigrationTools(root, dependencies)).map(
          ({ kind }) => kind,
        ),
      ).toEqual(kinds);
  });

  it("proposes the mysql2 settings and names what to install", async () => {
    const root = await project();
    await file(root, "migrations/20260101000000_init.cjs", "");
    const dependencies = { knex: "3.3.0", mysql2: "3.25.0" };
    const [missing] = await detectMysqlMigrationTools(root, dependencies);
    expect(missing).toMatchObject({
      name: "Knex",
      migrationDirectory: "migrations",
      evidence: ["package.json#knex", "migrations"],
      settings: {
        kind: "knex",
        version: "3.3.0",
        driver: "mysql2",
        driverVersion: "3.25.0",
        packageDirectory: "node_modules/knex",
        driverPackageDirectory: "node_modules/mysql2",
      },
      problem: "Not installed: knex, mysql2. Install your dependencies.",
    });
    await install(root, dependencies);
    const [ready] = await detectMysqlMigrationTools(root, dependencies);
    expect(ready.problem).toBeNull();
  });

  it("keeps the tools apart from PostgreSQL's and never infers MySQL from them", async () => {
    const root = await project({
      dependencies: { knex: "3.3.0", mysql2: "3.25.0" },
    });
    await file(root, "migrations/20260101000000_init.cjs", "");
    await install(root, { knex: "3.3.0", mysql2: "3.25.0" });
    const detected = await inspectDetectedProject({ projectRoot: root });
    expect(detected.migrationTools).toEqual([]);
    expect(detected.mysqlMigrationTools).toEqual([
      expect.objectContaining({ kind: "knex", problem: null }),
    ]);
    expect(detectedRuntimeTarget(detected)).toBe("postgresql");
    expect(
      "mysqlMigrationTools" in
        (await inspectDetectedProject({ projectRoot: await project() })),
    ).toBe(false);
  });
});
