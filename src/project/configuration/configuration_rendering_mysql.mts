/** Render the starter configuration `setup --target=mysql` or `--target=mariadb` writes. */
import type { DetectedProject } from "../discovery/project_detection.mjs";
import { createRuntimeProjectId } from "../runtime_project_identity.mjs";
import { mysqlEngine } from "../../targets/mysql/mysql_server.mjs";
import type { MysqlEngineId } from "../../targets/mysql/mysql_server.mjs";

const DOCS = "https://github.com/Ddupasquier/rehearsal-db/blob/main/docs";
const TOOL_GUIDES = {
  knex: `${DOCS}/mysql.md#knex-migrations`,
  typeorm: `${DOCS}/mysql.md#typeorm-migrations`,
} as const;
const FORMAT_NAMES = { prisma: "Prisma", drizzle: "Drizzle" } as const;

/**
 * The migration lines of the engine's block, untabbed. One detected Prisma or
 * Drizzle format is written as it is; one Knex or TypeORM tool is written active
 * only when the supported versions are installed; with more than one nothing is
 * guessed; otherwise plain SQL files are assumed.
 */
const mysqlMigrationLines = (detected: DetectedProject): string[] => {
  const format = detected.mysqlMigrationFormat;
  const tools = detected.mysqlMigrationTools ?? [];
  const found = [
    ...(format
      ? [
          {
            name: FORMAT_NAMES[format.kind],
            migrationDirectory: format.migrationDirectory,
          },
        ]
      : []),
    ...tools,
  ];
  if (found.length > 1)
    return [
      `// CHECK: found more than one migration tool: ${found.map(({ name, migrationDirectory }) => `${name} (${migrationDirectory})`).join(", ")}.`,
      `// Keep the one this database uses and add its migrationTool or migrationFormat settings. Guide: ${DOCS}/mysql.md`,
      `migrationDirectory: ${JSON.stringify(detected.postgresqlMigrationDirectory)},`,
    ];
  // Prisma and Drizzle keep their files under their own names; Rehearsal applies the SQL.
  if (format)
    return [
      format.kind === "prisma"
        ? `// Detected Prisma migrations from ${format.evidence.join(" and ")}. Rehearsal applies each folder's migration.sql itself, as prisma migrate deploy does, and writes Prisma's own _prisma_migrations rows.`
        : `// Detected Drizzle migrations from ${format.evidence.join(" and ")}. Rehearsal applies each section of their SQL itself, as drizzle-orm's migrator does, and writes Drizzle's own __drizzle_migrations rows.`,
      `migrationDirectory: ${JSON.stringify(format.migrationDirectory)},`,
      `migrationFormat: { kind: ${JSON.stringify(format.kind)} },`,
    ];
  const [tool] = tools;
  if (!tool)
    return [
      "// CHECK: plain SQL files named YYYYMMDDHHMMSS_name.sql, applied in order.",
      `migrationDirectory: ${JSON.stringify(detected.postgresqlMigrationDirectory)},`,
    ];
  const guide = `Guide: ${TOOL_GUIDES[tool.kind]}`;
  const comment = tool.problem === null ? "" : "// ";
  return [
    ...(tool.problem === null
      ? [
          `// Detected ${tool.name} with the supported versions installed. Rehearsal runs only these exact versions.`,
          `// ${guide}`,
        ]
      : [
          `// CHECK: this project appears to use ${tool.name}.`,
          ...tool.problem
            .split(/(?<=\.)\s+/u)
            .map((sentence) => `// ${sentence}`),
          `// After that, uncomment migrationTool. ${guide}`,
        ]),
    `migrationDirectory: ${JSON.stringify(tool.migrationDirectory)},`,
    `${comment}migrationTool: {`,
    ...Object.entries(tool.settings).map(
      ([key, value]) => `${comment}\t${key}: ${JSON.stringify(value)},`,
    ),
    `${comment}},`,
  ];
};

export const renderDetectedMysqlConfig = (
  detected: DetectedProject,
  {
    applicationUrl = "http://localhost:5175",
    databasePort = 58322,
    engine: engineId = "mysql",
  }: {
    applicationUrl?: string;
    databasePort?: number;
    engine?: MysqlEngineId;
  } = {},
): string => {
  const engine = mysqlEngine(engineId);
  const migrations = mysqlMigrationLines(detected);
  const blocked = [
    "DATABASE_URL",
    ...(engine.id === "mariadb"
      ? [
          "MARIADB_DATABASE",
          "MARIADB_HOST",
          "MARIADB_PASSWORD",
          "MARIADB_PORT",
          "MARIADB_USER",
        ]
      : []),
    "MYSQL_DATABASE",
    "MYSQL_HOST",
    "MYSQL_PASSWORD",
    "MYSQL_PORT",
    "MYSQL_PWD",
    "MYSQL_USER",
  ];
  return `// @ts-check
/**
 * Rehearsal configuration for ${detected.projectName}.
 * Generated from this project by \`npx @rehearsal-db/core\` and safe to commit.
 * Review the CHECK comments. Keep passwords, tokens, and production URLs out of this file.
 * Docs: ${DOCS}/mysql.md${engine.id === "mariadb" ? "#mariadb" : ""}
 */
import { defineRehearsalConfig } from "@rehearsal-db/core";

export default defineRehearsalConfig({
	// Configuration format. Rehearsal will explain if an upgrade is ever needed.
	schemaVersion: 1,
	// Stable local name used in Rehearsal labels and reports.
	project: { name: ${JSON.stringify(detected.projectName)} },

	// Disposable ${engine.label} ${engine.version} settings. The pinned ${engine.id}:${engine.version} image must already exist locally.
	${engine.id}: {
${migrations.map((line) => `\t\t${line}`).join("\n")}
		runtimeWorkdir: ".rehearsal/runtime",
		database: "app",
		user: "rehearsal",
		// sql_mode changes what a migration accepts, so set the one production uses.
		// sqlMode: ${JSON.stringify(engine.defaultSqlMode)},
		// collation: ${JSON.stringify(engine.defaultCollation)},
	},

	// Immutable local baseline files. Rehearsal never reads production on your behalf.
	baseline: {
		artifactDirectory: ".rehearsal",
		sanitizationPolicy: "infrastructure/rehearsal/sanitization-policy.json",
	},

	// Reuse any running Docker-compatible engine. Keep startup explicit so a
	// Rehearsal command cannot wake unrelated containers after Docker was stopped.
	containerRuntime: {
		autoStartColima: false,
		stopOwnedColimaWhenIdle: false, // Stops only Colima instances Rehearsal can prove it started.
		diskWarningPercent: 80,
		minimumFreeBytes: 2147483648, // 2 GiB before starting ${engine.label}.
	},

	// Choose when Rehearsal stops its database targets. Stopping preserves all
	// database changes; only reset or discard removes runtime state.
	lifecycle: {
		run: "stop-after-run", // Use "keep-until-stop" only during an actively owned test; opt-in "discard-after-run" deletes disposable runtime data.
		open: "stop-on-application-exit", // Use "keep-until-stop" only during an actively owned test; opt-in "discard-on-application-exit" deletes runtime data.
		openIdleTimeoutSeconds: null, // Optional 30–86400; requires an app-owned activity route and stop/discard-on-application-exit.
	},

	// Keep this many baseline generations, always including the active one.
	cleanup: {
		retainBaselineGenerations: 1,
	},

	application: {
		// ${engine.label} provides only the database service.
		requiredServices: ["database"],
		// CHECK: commands detected from package.json. Change them if they are not correct.
		startCommand: ${JSON.stringify(detected.applicationCommand)},
		proofCommand: ${JSON.stringify(detected.verificationCommand)},
		environmentFile: ".rehearsal/runtime.env",
		// Map generated local runtime values directly into the normal app command.
		// environmentVariables: { DATABASE_URL: "primary:DATABASE_URL" },
		// Required by \`rehearsal open\`; use a route that responds only when the app is ready.
		readiness: { url: ${JSON.stringify(applicationUrl)}, expectedStatus: 200, timeoutSeconds: 30 },
		activity: { url: null }, // Opt in only after your app implements the documented busy/activitySequence contract.
	},

	// Disposable local runtime identity, URL, and dedicated database port.
	runtime: {
		displayName: ${JSON.stringify(`${detected.projectName} sandbox`)}, // Friendly name; the projectId below stays unchanged.
		protected: false, // Pin data against reset, run, migrate, discard, and runtime cleanup.
		target: ${JSON.stringify(engine.id)},
		applicationUrl: ${JSON.stringify(applicationUrl)},
		projectId: ${JSON.stringify(createRuntimeProjectId(detected.projectName, engine.id, detected.projectIdSeed))},
		databasePort: ${databasePort},
	},

	// Only local runtime URLs are accepted; common hosted credentials are quarantined.
	safety: {
		allowedHosts: ["127.0.0.1", "::1", "localhost"],
		blockedEnvironmentVariables: [
${blocked.map((name) => `			${JSON.stringify(name)},`).join("\n")}
		],
		hostedAccess: "disabled",
		outboundNetwork: "deny",
	},
});
`.replaceAll("\t", "  ");
};
