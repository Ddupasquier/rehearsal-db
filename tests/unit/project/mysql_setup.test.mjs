import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { executePublicCli } from "../../helpers/public_cli.mjs";
import { loadRehearsalConfig } from "../../../dist/src/project/configuration.mjs";
import {
  applyRehearsalSetup,
  planRehearsalSetup,
} from "../../../dist/src/project/setup.mjs";

const roots = [];
const cliPath = join(process.cwd(), "dist/src/cli/rehearsal.mjs");
const configurationModuleUrl = pathToFileURL(
  join(process.cwd(), "dist/src/project/configuration.mjs"),
).href;

const makeProject = async () => {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-mysql-setup-"));
  roots.push(root);
  await writeFile(
    join(root, "package.json"),
    `${JSON.stringify({
      name: "MySQL Fixture",
      scripts: { dev: "node app.mjs", test: "node --test" },
    })}\n`,
  );
  await mkdir(join(root, "database/migrations"), { recursive: true });
  await writeFile(
    join(root, "database/migrations/20260101000000_create_accounts.sql"),
    "CREATE TABLE accounts (id BIGINT PRIMARY KEY);\n",
  );
  return root;
};

const cli = (root, args) =>
  executePublicCli(process.execPath, [cliPath, ...args], { cwd: root });

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe.each([
  { target: "mysql", label: "MySQL", version: "8.4", docs: "/mysql.md" },
  {
    target: "mariadb",
    label: "MariaDB",
    version: "11.8",
    docs: "/mysql.md#mariadb",
  },
])("rehearsal setup for $label", ({ target, label, version, docs }) => {
  it(`previews and writes a loadable ${label} config only when asked for it`, async () => {
    const root = await makeProject();
    const preview = JSON.parse(
      (await cli(root, ["setup", `--target=${target}`, "--json"])).stdout,
    );
    expect(preview.data).toMatchObject({
      mode: "preview",
      target,
      configurationAction: "create",
    });
    expect(preview.data.ports.database).toEqual(expect.any(Number));
    const text = (await cli(root, ["setup", `--target=${target}`, "--plain"]))
      .stdout;
    expect(text).toContain(`Database: ${label}`);
    expect(text).toContain(`${label} ${version} image, pinned by digest`);

    await applyRehearsalSetup(
      await planRehearsalSetup({ projectRoot: root, target }),
    );
    const path = join(root, "rehearsal.config.mjs");
    const written = await readFile(path, "utf8");
    expect(written).toContain("Docs: https://");
    expect(written).toContain(docs);
    // Resolve the written config's import from this checkout, not an installed package.
    await writeFile(
      path,
      written.replace(
        '"@rehearsal-db/core"',
        JSON.stringify(configurationModuleUrl),
      ),
    );
    const loaded = await loadRehearsalConfig({ projectRoot: root });
    expect(loaded.config.runtime.target).toBe(target);
    expect(loaded.config.mysql).toMatchObject({
      engine: target,
      migrationDirectory: "database/migrations",
      database: "app",
      user: "rehearsal",
    });
    expect(loaded.config.postgresql).toBeNull();
    await expect(
      planRehearsalSetup({ projectRoot: root, target: "postgresql" }),
    ).rejects.toThrow(
      `The existing Rehearsal configuration targets ${target}; setup will not replace it with postgresql.`,
    );

    const init = JSON.parse((await cli(root, ["init", "--json"])).stdout);
    expect(init.data.mode).toBe("current-template");
    expect(init.data.source).toContain(`target: "${target}"`);
    expect(init.data.source).toContain(`${target}: {`);
    expect(init.data.source).not.toContain("postgresql: {");

    const draft = await promisify(execFile)(
      process.execPath,
      [cliPath, "baseline", "draft", "--through=20260101000000", "--json"],
      { cwd: root, encoding: "utf8" },
    ).catch((error) => error);
    expect(draft.code).toBe(2);
    expect(JSON.parse(draft.stdout).error).toMatchObject({
      code: "BASELINE_DRAFT_TARGET_UNSUPPORTED",
      message: `baseline draft doesn't support the ${label} target yet.`,
      refused: "Rehearsal did not start a database or write a file.",
    });
  });
});

const loadWritten = async (root) => {
  const path = join(root, "rehearsal.config.mjs");
  const written = await readFile(path, "utf8");
  await writeFile(
    path,
    written.replace(
      '"@rehearsal-db/core"',
      JSON.stringify(configurationModuleUrl),
    ),
  );
  return { written, loaded: await loadRehearsalConfig({ projectRoot: root }) };
};

/** Setup's summary before anything is written, as people see it. */
const summary = async (root, target) =>
  (await cli(root, ["setup", `--target=${target}`, "--plain"])).stdout.replace(
    /\s+/gu,
    " ",
  );

describe.each(["mysql", "mariadb"])(
  "setup --target=%s with tool migrations",
  (target) => {
    it("writes migrationFormat prisma for a mysql provider schema", async () => {
      const root = await makeProject();
      await mkdir(join(root, "prisma/migrations/20260101000000_init"), {
        recursive: true,
      });
      await writeFile(
        join(root, "prisma/schema.prisma"),
        'datasource db {\n  provider = "mysql"\n}\n',
      );
      await writeFile(
        join(root, "prisma/migrations/migration_lock.toml"),
        'provider = "mysql"\n',
      );
      await writeFile(
        join(root, "prisma/migrations/20260101000000_init/migration.sql"),
        "CREATE TABLE a (id INT);\n",
      );
      expect(await summary(root, target)).toContain(
        "Migration format: Prisma; settings added",
      );
      await applyRehearsalSetup(
        await planRehearsalSetup({ projectRoot: root, target }),
      );
      const { written, loaded } = await loadWritten(root);
      expect(written).toContain(
        "Detected Prisma migrations from prisma/schema.prisma.",
      );
      expect(loaded.config.mysql).toMatchObject({
        engine: target,
        migrationDirectory: "prisma/migrations",
        migrationFormat: { kind: "prisma" },
      });
    });

    it("writes migrationFormat drizzle for a mysql dialect config", async () => {
      const root = await makeProject();
      await mkdir(join(root, "drizzle/meta"), { recursive: true });
      await writeFile(
        join(root, "drizzle.config.ts"),
        'export default { dialect: "mysql", out: "./drizzle", schema: "./src/schema.ts" };\n',
      );
      await writeFile(
        join(root, "drizzle/meta/_journal.json"),
        JSON.stringify({
          version: "7",
          dialect: "mysql",
          entries: [
            {
              idx: 0,
              when: 1767225600000,
              tag: "0000_init",
              breakpoints: true,
            },
          ],
        }),
      );
      await writeFile(
        join(root, "drizzle/0000_init.sql"),
        "CREATE TABLE a (id INT);\n",
      );
      expect(await summary(root, target)).toContain(
        "Migration format: Drizzle; settings added",
      );
      await applyRehearsalSetup(
        await planRehearsalSetup({ projectRoot: root, target }),
      );
      const { written, loaded } = await loadWritten(root);
      expect(written).toContain(
        "Detected Drizzle migrations from drizzle.config.ts.",
      );
      expect(loaded.config.mysql).toMatchObject({
        migrationDirectory: "drizzle",
        migrationFormat: { kind: "drizzle" },
      });
    });
  },
);

/** A project that lists these packages, with their manifests installed. */
const makeToolProject = async (dependencies, installed = dependencies) => {
  const root = await makeProject();
  await writeFile(
    join(root, "package.json"),
    `${JSON.stringify({
      name: "MySQL Fixture",
      scripts: { dev: "node app.mjs", test: "node --test" },
      dependencies,
    })}\n`,
  );
  for (const [name, version] of Object.entries(installed)) {
    await mkdir(join(root, "node_modules", name), { recursive: true });
    await writeFile(
      join(root, "node_modules", name, "package.json"),
      JSON.stringify({ name, version }),
    );
  }
  return root;
};

const toolFile = async (root, path) => {
  await mkdir(join(root, path, ".."), { recursive: true });
  await writeFile(join(root, path), "");
};

const setUp = async (root, target) => {
  await applyRehearsalSetup(
    await planRehearsalSetup({ projectRoot: root, target }),
  );
  return loadWritten(root);
};

const KNEX = {
  kind: "knex",
  version: "3.3.0",
  driver: "mysql2",
  driverVersion: "3.25.0",
  packageDirectory: "node_modules/knex",
  driverPackageDirectory: "node_modules/mysql2",
};

describe.each(["mysql", "mariadb"])(
  "setup --target=%s with Knex or TypeORM",
  (target) => {
    it("writes ready Knex settings for a folder of .cjs migrations", async () => {
      const root = await makeToolProject({ knex: "3.3.0", mysql2: "3.25.0" });
      await toolFile(root, "migrations/20260101000000_create_library.cjs");
      expect(await summary(root, target)).toContain(
        "Migration tool: Knex, supported versions installed; settings added",
      );
      const { written, loaded } = await setUp(root, target);
      expect(written).toContain(
        "// Detected Knex with the supported versions installed.",
      );
      expect(written).toContain("docs/mysql.md#knex-migrations");
      expect(loaded.config.mysql).toMatchObject({
        engine: target,
        migrationDirectory: "migrations",
      });
      expect(loaded.config.mysql.migrationTool).toEqual(KNEX);
      expect(loaded.config.mysql.migrationFormat).toBeUndefined();
    });

    it("writes ready TypeORM settings for the installed release and its built folder", async () => {
      for (const version of ["1.1.4", "0.3.31"]) {
        const root = await makeToolProject({
          typeorm: version,
          mysql2: "3.25.0",
        });
        await toolFile(root, "src/migrations/1767225600000-CreateLibrary.ts");
        await toolFile(root, "dist/migrations/1767225600000-CreateLibrary.js");
        expect(await summary(root, target)).toContain(
          "Migration tool: TypeORM, supported versions installed; settings added",
        );
        const { written, loaded } = await setUp(root, target);
        expect(written).toContain("docs/mysql.md#typeorm-migrations");
        expect(loaded.config.mysql.migrationDirectory).toBe("dist/migrations");
        expect(loaded.config.mysql.migrationTool).toEqual({
          kind: "typeorm",
          version,
          driver: "mysql2",
          driverVersion: "3.25.0",
          packageDirectory: "node_modules/typeorm",
          driverPackageDirectory: "node_modules/mysql2",
        });
      }
    });

    it("leaves the settings commented out with a CHECK note until the packages and files are ready", async () => {
      const knex = await makeToolProject(
        { knex: "3.3.0", mysql2: "^3" },
        { knex: "3.3.0", mysql2: "3.24.0" },
      );
      await toolFile(knex, "migrations/20260101000000_create_library.cjs");
      expect(await summary(knex, target)).toContain(
        "Migration tool: Knex; settings left commented out until this is fixed: This project has mysql2 3.24.0; Rehearsal supports exactly mysql2 3.25.0.",
      );
      const knexSetup = await setUp(knex, target);
      expect(knexSetup.written).toContain(
        "// CHECK: this project appears to use Knex.",
      );
      expect(knexSetup.written).toContain('//   kind: "knex",');
      expect(knexSetup.loaded.config.mysql.migrationTool).toBeUndefined();
      expect(knexSetup.loaded.config.mysql.migrationDirectory).toBe(
        "migrations",
      );

      const typeorm = await makeToolProject({
        typeorm: "1.1.4",
        mysql2: "3.25.0",
      });
      await toolFile(typeorm, "src/migrations/1767225600000-CreateLibrary.ts");
      const typeormSetup = await setUp(typeorm, target);
      expect(typeormSetup.written).toContain(
        "// CHECK: this project appears to use TypeORM.",
      );
      expect(typeormSetup.written).toContain(
        "// The TypeORM migrations in src/migrations are TypeScript",
      );
      expect(typeormSetup.loaded.config.mysql.migrationTool).toBeUndefined();
      expect(typeormSetup.loaded.config.mysql.migrationDirectory).toBe(
        "dist/migrations",
      );
    });

    it("guesses nothing when it finds more than one tool", async () => {
      const root = await makeToolProject({
        knex: "3.3.0",
        typeorm: "1.1.4",
        mysql2: "3.25.0",
      });
      await toolFile(root, "migrations/20260101000000_create_library.cjs");
      await toolFile(root, "dist/migrations/1767225600000-CreateLibrary.js");
      await mkdir(join(root, "prisma/migrations/20260101000000_init"), {
        recursive: true,
      });
      await writeFile(
        join(root, "prisma/schema.prisma"),
        'datasource db {\n  provider = "mysql"\n}\n',
      );
      expect(await summary(root, target)).toContain(
        "Migration tools: Prisma, Knex, TypeORM found; keep one in the configuration",
      );
      const { written, loaded } = await setUp(root, target);
      expect(written).toContain(
        "// CHECK: found more than one migration tool: Prisma (prisma/migrations), Knex (migrations), TypeORM (dist/migrations).",
      );
      expect(loaded.config.mysql.migrationDirectory).toBe(
        "database/migrations",
      );
      expect(loaded.config.mysql.migrationTool).toBeUndefined();
      expect(loaded.config.mysql.migrationFormat).toBeUndefined();
    });

    it("leaves Knex with only the pg driver to the PostgreSQL setup", async () => {
      const root = await makeToolProject({ knex: "3.3.0", pg: "8.23.1" });
      await toolFile(root, "migrations/20260101000000_create_library.cjs");
      expect(await summary(root, target)).not.toContain("Migration tool");
      const { written, loaded } = await setUp(root, target);
      expect(written).toContain(
        "// CHECK: plain SQL files named YYYYMMDDHHMMSS_name.sql, applied in order.",
      );
      expect(loaded.config.mysql.migrationDirectory).toBe(
        "database/migrations",
      );
      expect(loaded.config.mysql.migrationTool).toBeUndefined();
    });
  },
);
