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
const LOCAL = ".wrangler/state/v3/d1/miniflare-D1DatabaseObject";
const HASH = "37202af4a48e51a6f9bf1676145f85cdbaaf76a4a51b95f5120b328bf5460e72";
const TOML = `name = "library"
main = "src/index.js"

[[d1_databases]]
binding = "DB"
database_name = "library"
database_id = "00000000-0000-4000-8000-000000000001"
`;
const roots = [];
const file = async (root, path, contents = "") => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), contents);
};
const project = async (files) => {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-d1-detection-"));
  roots.push(root);
  await file(
    root,
    "package.json",
    JSON.stringify({
      name: "library",
      scripts: { dev: "wrangler dev", test: "node --test" },
    }),
  );
  for (const [path, contents] of Object.entries(files))
    await file(root, path, contents);
  return root;
};
const d1Format = async (root) =>
  (await inspectDetectedProject({ projectRoot: root })).migrationFormats.find(
    ({ kind }) => kind === "d1",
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

describe("Cloudflare D1 setup detection", () => {
  it("targets SQLite and writes the D1 format and the local D1 file", async () => {
    const root = await project({
      "wrangler.toml": TOML,
      "migrations/0001_create_books.sql": "CREATE TABLE books (id INTEGER);",
      "migrations/README.md": "notes",
      [`${LOCAL}/${HASH}.sqlite`]: SQLITE_FILE,
      [`${LOCAL}/metadata.sqlite`]: SQLITE_FILE,
      "data/fixture.sqlite": SQLITE_FILE,
    });
    const detected = await inspectDetectedProject({ projectRoot: root });
    expect(detectedRuntimeTarget(detected)).toBe("sqlite");
    expect(detected.migrationFormats).toEqual([
      {
        kind: "d1",
        name: "Cloudflare D1",
        migrationDirectory: "migrations",
        evidence: ["wrangler.toml"],
        problem:
          "Cloudflare D1 runs on SQLite, so its migrations rehearse only with the SQLite database choice.",
        sqliteProblem: null,
      },
    ]);
    // wrangler's metadata file is not a database the project uses.
    expect(detected.sqliteDatabases).toEqual([
      `${LOCAL}/${HASH}.sqlite`,
      "data/fixture.sqlite",
    ]);
    const source = renderDetectedSqliteConfig(detected);
    expect(source).toContain(
      "// Detected Cloudflare D1 migrations in wrangler.toml. Rehearsal applies their SQL itself and writes wrangler's own d1_migrations rows.",
    );
    expect(source).toContain("docs/d1.md");
    expect(source).not.toContain("d1.md#sqlite-projects");
    expect(source).toContain(
      "the local D1 file wrangler keeps for this project, which Rehearsal snapshots. It is read, never used as the sandbox. Other SQLite files found: data/fixture.sqlite.",
    );
    expect(source).toContain(
      '\n    environmentVariables: { DATABASE_PATH: "primary:SQLITE_DATABASE_PATH" },',
    );
    expect(await setupPreview(root)).toContain(
      "Migration format: Cloudflare D1; settings added",
    );
    const loaded = await loadWrittenConfig(root, source);
    expect(loaded.config.runtime.target).toBe("sqlite");
    expect(loaded.config.sqlite).toMatchObject({
      sourceDatabase: `${LOCAL}/${HASH}.sqlite`,
      migrationDirectory: "migrations",
      migrationFormat: { kind: "d1" },
    });
    expect(loaded.config.application.environmentVariables).toEqual({
      DATABASE_PATH: "primary:SQLITE_DATABASE_PATH",
    });
  }, 20_000);

  it("reads migrations_dir from wrangler.jsonc and marks a missing local file", async () => {
    const root = await project({
      "wrangler.jsonc": `{
  // "migrations_dir": "ignored",
  "name": "library",
  /* A block comment "d1_databases": [] */
  "d1_databases": [
    { "binding": "DB", "database_name": "library", "migrations_dir": "db/d1" }
  ]
}`,
      "db/d1/0001_create_books.sql": "CREATE TABLE books (id INTEGER);",
      "data/other.sqlite": SQLITE_FILE,
    });
    const detected = await inspectDetectedProject({ projectRoot: root });
    expect(detectedRuntimeTarget(detected)).toBe("sqlite");
    expect(await d1Format(root)).toMatchObject({
      migrationDirectory: "db/d1",
      evidence: ["wrangler.jsonc"],
      sqliteProblem: null,
    });
    const source = renderDetectedSqliteConfig(detected);
    expect(source).toContain(
      "no local D1 file was found. Run `wrangler d1 migrations apply <binding> --local` once, then set the file it creates in .wrangler/state/v3/d1/miniflare-D1DatabaseObject.",
    );
    // Another SQLite file is never proposed as a D1 project's source.
    expect(source).toContain(`sourceDatabase: "${LOCAL}/<hash>.sqlite"`);
    expect(source).toContain('migrationDirectory: "db/d1"');
  });

  it("reads only the first wrangler configuration, and only real d1_databases", async () => {
    expect(
      await d1Format(
        await project({
          "wrangler.json": JSON.stringify({ name: "library" }),
          "wrangler.toml": TOML,
          "migrations/0001_a.sql": "select 1;",
        }),
      ),
    ).toBeNull();
    expect(
      await d1Format(
        await project({
          "wrangler.toml": TOML.replace(
            "[[d1_databases]]",
            "# [[d1_databases]]",
          ),
          "migrations/0001_a.sql": "select 1;",
        }),
      ),
    ).toBeNull();
    expect(
      await d1Format(
        await project({
          "wrangler.toml": `name = "library"\n\n[[env.staging.d1_databases]]\nbinding = "DB"\n`,
          "migrations/0001_a.sql": "select 1;",
        }),
      ),
    ).toMatchObject({ kind: "d1", sqliteProblem: null });
  });

  it("keeps the settings with a CHECK when a rehearsal would refuse them", async () => {
    const problem = async (files) =>
      (await d1Format(await project(files))).sqliteProblem;
    expect(
      await problem({
        "wrangler.toml": `${TOML}migrations_table = "custom_migrations"\n`,
        "migrations/0001_a.sql": "select 1;",
      }),
    ).toBe(
      "wrangler.toml sets migrations_table, which Rehearsal doesn't read yet: it reads the files and the d1_migrations table wrangler uses by default.",
    );
    expect(
      await problem({
        "wrangler.toml": `${TOML}migrations_dir = "a"\n\n[[d1_databases]]\nbinding = "LOGS"\nmigrations_dir = "b"\n`,
      }),
    ).toBe(
      "wrangler.toml sets more than one migrations_dir: a, b. Set migrationDirectory to the folder of the database this configuration rehearses.",
    );
    expect(
      await problem({
        "wrangler.toml": `${TOML}migrations_dir = "../shared"\n`,
      }),
    ).toBe(
      "wrangler.toml sets migrations_dir to a folder outside the project, which Rehearsal doesn't read.",
    );
    expect(await problem({ "wrangler.toml": TOML })).toBe(
      "No migrations folder was found. Create your first migration with `wrangler d1 migrations create`, or set migrationDirectory to your binding's migrations_dir.",
    );
    const misnamed = await problem({
      "wrangler.toml": TOML,
      "migrations/0001_a.sql": "select 1;",
      "migrations/seed.sql": "select 1;",
    });
    expect(misnamed).toBe(
      'The D1 migrations folder migrations/ has "seed.sql", which has no leading number, so wrangler would apply it after every numbered file.',
    );
    expect(misnamed).not.toContain(tmpdir());
    const root = await project({
      "wrangler.toml": TOML,
      "migrations/0001_a.sql": "select 1;",
      "migrations/seed.sql": "select 1;",
      [`${LOCAL}/${HASH}.sqlite`]: SQLITE_FILE,
    });
    const source = renderDetectedSqliteConfig(
      await inspectDetectedProject({ projectRoot: root }),
    );
    expect(source).toContain(
      "// CHECK: this project appears to keep Cloudflare D1 migrations, but a rehearsal refuses them as they are:",
    );
    expect(source).toContain('migrationFormat: { kind: "d1" },');
  });

  it("never writes D1 settings into a PostgreSQL config", async () => {
    const root = await project({
      "wrangler.toml": TOML,
      "migrations/0001_create_books.sql": "CREATE TABLE books (id INTEGER);",
    });
    const source = renderDetectedPostgresqlConfig(
      await inspectDetectedProject({ projectRoot: root }),
    );
    expect(source).toContain(
      '// CHECK: found Cloudflare D1 migrations in migrations. D1 runs on SQLite: rehearse them with runtime.target "sqlite".',
    );
    expect(source).not.toContain('kind: "d1"');
    expect(await setupPreview(root, "--target=postgresql")).toContain(
      "Migration format: Cloudflare D1 found; it runs only with the SQLite database choice",
    );
    expect(await readFile(join(root, "wrangler.toml"), "utf8")).toBe(TOML);
  }, 20_000);
});
