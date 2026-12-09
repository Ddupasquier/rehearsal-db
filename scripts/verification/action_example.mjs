/**
 * Prepare a disposable project for the GitHub Action examples workflow
 * (.github/workflows/action-examples.yml). Run `npm run build` first.
 *
 * Usage: node scripts/verification/action_example.mjs <sqlite|postgresql> [core.tgz]
 *
 * sqlite      The bundled `rehearsal try` sample: a synthetic SQLite database with
 *             one migration applied and one pending, plus a package.json.
 * postgresql  A copy of tests/fixtures/postgresql-project with its sanitized NDJSON
 *             records and ledger, one migration pending.
 *
 * With a Core tarball, the project installs it as a devDependency, as the CI guide
 * asks. Without one, the project has no Core and the action installs its
 * core-version input. Prints the project folder, and writes it as the `project`
 * step output when GITHUB_OUTPUT is set.
 */
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { cp, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { materializeTrySample } from "../../dist/src/cli/try/try_sample.mjs";

const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const [target, tarball] = process.argv.slice(2);
const parent = process.env.RUNNER_TEMP || tmpdir();

const prepare = {
  async sqlite() {
    const sample = await materializeTrySample({ temporaryDirectory: parent });
    await writeFile(
      join(sample.projectRoot, "package.json"),
      `${JSON.stringify({ name: "action-example-sqlite", private: true }, null, 2)}\n`,
    );
    return sample.projectRoot;
  },
  async postgresql() {
    const project = await realpath(
      await mkdtemp(join(parent, "action-example-postgresql-")),
    );
    await cp(
      join(repositoryRoot, "tests/fixtures/postgresql-project"),
      project,
      {
        recursive: true,
      },
    );
    return project;
  },
};

if (!Object.hasOwn(prepare, target)) {
  console.error(
    "Usage: node scripts/verification/action_example.mjs <sqlite|postgresql> [core.tgz]",
  );
  process.exit(2);
}
const project = await prepare[target]();
if (tarball) {
  const installed = spawnSync(
    "npm",
    [
      "install",
      "--save-dev",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      resolve(tarball),
    ],
    { cwd: project, stdio: "inherit" },
  );
  if (installed.error || installed.status !== 0) {
    console.error(`npm could not install ${tarball} into ${project}.`);
    process.exit(1);
  }
}
console.log(project);
if (process.env.GITHUB_OUTPUT)
  appendFileSync(process.env.GITHUB_OUTPUT, `project=${project}\n`);
