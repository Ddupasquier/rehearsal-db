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
