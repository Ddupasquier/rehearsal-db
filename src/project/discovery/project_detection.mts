/** Inspect project-local files used to render a conservative starter config. */

import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { RehearsalError } from "../../shared/diagnostics.mjs";

export interface DetectedProject {
  projectName: string;
  /** Untruncated normalized name keeps shortened new runtime identities distinct. */
  projectIdSeed?: string;
  packageManager: "npm" | "pnpm" | "yarn";
  hasSupabaseConfig: boolean;
  hasMigrations: boolean;
  hasPostgresqlMigrations: boolean;
  postgresqlMigrationDirectory: string;
  applicationCommand: string;
  verificationCommand: string;
}

const hasErrorCode = (error: unknown, code: string): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === code;

const RUN_FROM_PACKAGE_ROOT =
  "Run Rehearsal from the folder that holds your project's package.json, usually the repository root. Rehearsal reads it to choose the package manager and the application commands.";

/** A missing or unreadable package.json is a project-location problem, not a fault. */
interface PackageManifest {
  readonly name?: unknown;
  readonly scripts?: Readonly<Record<string, unknown>>;
}

const readPackageJson = async (path: string): Promise<PackageManifest> => {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (!hasErrorCode(error, "ENOENT")) throw error;
    throw new RehearsalError({
      category: "configuration_invalid",
      code: "PACKAGE_JSON_NOT_FOUND",
      message: "No package.json was found in this folder.",
      context: { projectRoot: dirname(path) },
      refused: "Rehearsal did not inspect or write project files.",
      suggestions: [RUN_FROM_PACKAGE_ROOT],
      cause: error,
    });
  }
  let parsed: unknown;
  let cause: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    cause = error;
  }
  if (
    cause !== undefined ||
    parsed === null ||
    typeof parsed !== "object" ||
    Array.isArray(parsed)
  )
    throw new RehearsalError({
      category: "configuration_invalid",
      code: "PACKAGE_JSON_INVALID",
      message: "This folder's package.json is not a valid JSON object.",
      context: { projectRoot: dirname(path) },
      refused: "Rehearsal did not inspect or write project files.",
      suggestions: ["Fix the JSON in package.json, then rerun."],
      cause,
    });
  return parsed;
};

export const inspectDetectedProject = async ({
  projectRoot = process.cwd(),
}: {
  projectRoot?: string;
} = {}): Promise<DetectedProject> => {
  const root = resolve(projectRoot);
  const packageJsonPath = join(root, "package.json");
  const packageJson = await readPackageJson(packageJsonPath);
  const hasPath = async (path: string): Promise<boolean> =>
    stat(join(root, path))
      .then(() => true)
      .catch((error) => {
        if (hasErrorCode(error, "ENOENT")) return false;
        throw error;
      });
  const packageManager = (await hasPath("pnpm-lock.yaml"))
    ? "pnpm"
    : (await hasPath("yarn.lock"))
      ? "yarn"
      : "npm";
  const scripts = packageJson.scripts ?? {};
  const postgresqlMigrationDirectory = (
    await Promise.all(
      ["database/migrations", "db/migrations", "migrations"].map(
        async (path) => ({ path, exists: await hasPath(path) }),
      ),
    )
  ).find(({ exists }) => exists)?.path;
  const normalizedProjectName = String(packageJson.name ?? basename(root))
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, "-")
    .replace(/^-|-$/gu, "");
  const projectName =
    normalizedProjectName.slice(0, 52).replace(/-$/u, "") ||
    "rehearsal-project";
  return {
    projectName,
    projectIdSeed: normalizedProjectName || projectName,
    packageManager,
    hasSupabaseConfig: await hasPath("supabase/config.toml"),
    hasMigrations: await hasPath("supabase/migrations"),
    hasPostgresqlMigrations: Boolean(postgresqlMigrationDirectory),
    postgresqlMigrationDirectory:
      postgresqlMigrationDirectory ?? "database/migrations",
    applicationCommand:
      ["dev:rehearsal", "dev", "start"]
        .find((name) => typeof scripts[name] === "string")
        ?.replace(/^/u, `${packageManager} run `) ??
      `${packageManager} run dev`,
    verificationCommand:
      ["verify:feature", "test", "check"]
        .find((name) => typeof scripts[name] === "string")
        ?.replace(/^/u, `${packageManager} run `) ?? `${packageManager} test`,
  };
};
