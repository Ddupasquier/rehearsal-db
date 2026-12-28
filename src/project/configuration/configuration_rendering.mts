/** Render reviewed starter configurations without reading or writing a project. */

import type { DetectedProject } from "../discovery/project_detection.mjs";
import type { DetectedMigrationTool } from "../discovery/project_migration_tool_detection.mjs";
import {
  isSqliteMigrationFormat,
  type DetectedMigrationFormat,
} from "../discovery/project_migration_format_detection.mjs";
import { D1_LOCAL_FOLDER } from "../discovery/project_d1_detection.mjs";
import { createRuntimeProjectId } from "../runtime_project_identity.mjs";

/** Whether setup found a wrangler configuration that declares D1 databases. */
const isD1Project = (detected: DetectedProject): boolean =>
  Boolean(detected.migrationFormats?.some(({ kind }) => kind === "d1"));

export const renderDetectedConfig = (
  detected: DetectedProject,
  {
    applicationUrl = "http://localhost:5175",
    ports = { api: 58321, database: 58322, studio: 58323 },
  }: {
    applicationUrl?: string;
    ports?: { api: number; database: number; studio: number };
  } = {},
): string =>
  `// @ts-check
/**
 * Rehearsal configuration for ${detected.projectName}.
 * Generated from this project by \`npx @rehearsal-db/core\` and safe to commit.
 * Review the CHECK comments. Keep passwords, tokens, and production URLs out of this file.
 * Docs: https://github.com/Ddupasquier/rehearsal-db/blob/main/docs/configuration.md
 */
import { defineRehearsalConfig } from "@rehearsal-db/core";

export default defineRehearsalConfig({
	// Configuration format. Rehearsal will explain if an upgrade is ever needed.
	schemaVersion: 1,
	// Stable local name used in Rehearsal labels and reports.
	project: { name: ${JSON.stringify(detected.projectName)} },

	// Project files Rehearsal reads. Every path stays inside this repository.
	supabase: {
		workdir: ".",${
      detected.migrationTools?.length || detected.migrationFormats?.length
        ? `\n\t\t// CHECK: found ${[...(detected.migrationTools ?? []), ...(detected.migrationFormats ?? [])].map(({ name, migrationDirectory }) => `${name} migrations in ${migrationDirectory}`).join(" and ")}.\n\t\t// Supabase rehearsals read supabase/migrations. Prisma, Drizzle, Knex, TypeORM, dbmate, golang-migrate and Flyway run with runtime.target "postgresql".`
        : ""
    }
		migrationDirectory: "supabase/migrations",
		rehearsalConfig: "infrastructure/rehearsal/supabase/config.toml",
		runtimeWorkdir: ".rehearsal/runtime",
		// "application" omits development-only services. Choose "full" only when
		// Studio, Realtime, Edge Functions, analytics, or image transforms are under test.
		serviceProfile: "application",

		// Optional local OAuth connection. Secrets stay in the ignored owner-only file.
		// Register http://127.0.0.1:${ports.api}/auth/v1/callback with the provider.
		// authentication: {
		// 	enableLocalSignup: true,
		// 	environmentFile: ".env.rehearsal-service.local",
		// 	providers: [
		// 		{
		// 			name: "google",
		// 			clientIdEnvironmentVariable: "REHEARSAL_GOOGLE_CLIENT_ID",
		// 			clientSecretEnvironmentVariable: "REHEARSAL_GOOGLE_CLIENT_SECRET",
		// 			skipNonceCheck: false,
		// 			emailOptional: false,
		// 		},
		// 	],
		// },
	},

	// Immutable local baseline files. Rehearsal never reads production on your behalf.
	baseline: {
		artifactDirectory: ".rehearsal",
		sanitizationPolicy: "infrastructure/rehearsal/sanitization-policy.json",
	},

	// Optional source refresh. Enable only after reviewing docs/standalone-workflow.md.
	// Credentials are read from the environment named by source-access-policy.json.
	// preparation: {
	// 	sourcePolicy: "infrastructure/rehearsal/source-access-policy.json",
	// 	// Optional reviewed sampling/fidelity policy; omitted means full extraction.
	// 	shapePolicy: "infrastructure/rehearsal/shape-policy.json",
	// 	privacyKey: ".rehearsal/secrets/privacy.key",
	// 	batchRows: 500,
	// 	maximumRows: 1000000,
	// 	maximumBytes: 2147483648,
	// 	diskHeadroomBytes: 67108864,
	// },
	// Optional reviewed schemas/extensions/triggers/local-only rows.
	// runtimePolicy: "infrastructure/rehearsal/runtime-policy.json",
	// Optional copied-account association. The JSON stores only reviewed matcher hashes;
	// raw emails/subjects and provider credentials stay in ignored environment files.
	// After setup, run: npx @rehearsal-db/core identity connect
	// identityPolicy: "infrastructure/rehearsal/identity-policy.json",

	// Reuse any running Docker-compatible engine. Keep startup explicit so a
	// Rehearsal command cannot wake unrelated containers after Docker was stopped.
	containerRuntime: {
		autoStartColima: false,
		stopOwnedColimaWhenIdle: false, // Stops only Colima instances Rehearsal can prove it started.
		diskWarningPercent: 80,
		minimumFreeBytes: 8589934592, // 8 GiB before starting Supabase.
	},

	// Choose when Rehearsal stops its database targets. Stopping preserves all
	// database and Storage changes; only reset or discard removes runtime state.
	lifecycle: {
		run: "stop-after-run", // Use "keep-until-stop" only during an actively owned test; opt-in "discard-after-run" deletes disposable runtime data.
		open: "stop-on-application-exit", // Use "keep-until-stop" only during an actively owned test; opt-in "discard-on-application-exit" deletes runtime data.
		openIdleTimeoutSeconds: null, // Optional 30–86400; requires an app-owned activity route and stop/discard-on-application-exit.
	},

	// Keep this many baseline generations, always including the active one.
	// Raise it to keep earlier generations as rollback copies.
	cleanup: {
		retainBaselineGenerations: 1,
	},

	// Review policies, not an automatic data-deletion service. No background daemon.
	resources: {
		staleAfterSeconds: null, // Set a container start/stop age for reviewed stop-stale previews.
		retainedEnvironmentCount: 2, // Advisory; exceeding it never deletes a sandbox.
		maximumBytes: null, // Optional hard owned-volume budget; unknown measurement refuses startup.
		cleanupSchedule: "manual", // Or "daily-preview" / "weekly-preview" on the next inspection.
	},
	// Optional named selections; only existing target names and local URLs are allowed.
	// profiles: [{ name: "Primary sandbox", targets: ["primary"], applicationUrl: ${JSON.stringify(applicationUrl)} }],

	// Optional: manage another isolated database as part of the same rehearsal.
	// Give that database its own complete config, ports, project ID, and .rehearsal folder.
	// dependentTargets: [
	// 	{
	// 		name: "publication-api",
	// 		configPath: "rehearsal.publication.config.mjs",
	// 		prepareCommand: "npm run rehearsal:prepare-publication",
	// 	},
	// ],

	application: {
		// Declare required services so an incompatible provider/profile is refused before startup.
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
		// Add at least one real positive and one negative before enabling HTTP proofs.
		// httpProofs: [],
		// Optional project-specific restore hook:
		// runtimeAdapter: "infrastructure/rehearsal/runtime-adapter.mjs",
	},

	// Disposable local runtime identity, URL, and dedicated ports.
	runtime: {
		displayName: ${JSON.stringify(`${detected.projectName} sandbox`)}, // Friendly name; the projectId below stays unchanged.
		protected: false, // Pin data against reset, run, migrate, discard, and runtime cleanup.
		target: "supabase",
		applicationUrl: ${JSON.stringify(applicationUrl)},
		projectId: ${JSON.stringify(createRuntimeProjectId(detected.projectName, "supabase", detected.projectIdSeed))},
		apiPort: ${ports.api},
		databasePort: ${ports.database},
		studioPort: ${ports.studio},
	},

	// Only local runtime URLs are accepted; common hosted credentials are quarantined.
	safety: {
		allowedHosts: ["127.0.0.1", "::1", "localhost"],
		blockedEnvironmentVariables: [
			"SUPABASE_ACCESS_TOKEN",
			"SUPABASE_DB_PASSWORD",
			"SUPABASE_PROJECT_ID",
		],
		hostedAccess: "disabled",
		outboundNetwork: "deny",
	},
});
`.replaceAll("\t", "  ");

const DOCS = "https://github.com/Ddupasquier/rehearsal-db/blob/main/docs";
const TOOL_GUIDES: Readonly<Record<DetectedMigrationTool["kind"], string>> = {
  prisma: "prisma-7.md",
  prisma8: "prisma-8.md",
  drizzle: "drizzle.md",
  knex: "knex.md",
  typeorm: "typeorm.md",
};

const FORMAT_GUIDES: Readonly<Record<DetectedMigrationFormat["kind"], string>> =
  {
    dbmate: "dbmate.md",
    "golang-migrate": "golang-migrate.md",
    flyway: "flyway.md",
    d1: "d1.md",
    drizzle: "drizzle.md",
    prisma: "prisma-7.md",
  };

/** Where a SQLite format's guide covers SQLite projects. */
const sqliteFormatGuide = (kind: DetectedMigrationFormat["kind"]) =>
  `${DOCS}/${FORMAT_GUIDES[kind]}${kind === "d1" ? "" : "#sqlite-projects"}`;

/** A detected format's settings, written even when its files need a fix first. */
const migrationFormatLines = (format: DetectedMigrationFormat): string =>
  [
    ...(format.problem === null
      ? [
          `\t\t// Detected ${format.name} migrations. Rehearsal applies their SQL itself and writes ${format.name}'s own history rows.`,
        ]
      : [
          `\t\t// CHECK: this project appears to keep ${format.name} migrations, but a rehearsal refuses them as they are:`,
          ...format.problem
            .split(/(?<=\.)\s+/u)
            .map((sentence) => `\t\t// ${sentence}`),
        ]),
    ...(format.kind === "flyway"
      ? [
          "\t\t// If your Flyway configuration sets postgresql.transactional.lock=false, add transactionalLock: false.",
        ]
      : []),
    `\t\t// Guide: ${DOCS}/${FORMAT_GUIDES[format.kind]}`,
    `\t\tmigrationDirectory: ${JSON.stringify(format.migrationDirectory)},`,
    `\t\tmigrationFormat: { kind: ${JSON.stringify(format.kind)} },`,
  ].join("\n");

/**
 * The migration lines of the PostgreSQL block, tab-indented. With one detected
 * tool the settings are written, active only when the supported versions are
 * installed; one detected format is written as it is; with several tools or
 * formats nothing is guessed.
 */
const postgresqlMigrationLines = (detected: DetectedProject): string => {
  const tools = detected.migrationTools ?? [];
  const formats = detected.migrationFormats ?? [];
  if (tools.length + formats.length > 1)
    return [
      `\t\t// CHECK: found more than one migration tool: ${[...tools, ...formats].map(({ name, migrationDirectory }) => `${name} (${migrationDirectory})`).join(", ")}.`,
      `\t\t// Keep the one this database uses and add its migrationTool or migrationFormat settings. Guide: ${DOCS}/capabilities.md`,
      `\t\tmigrationDirectory: ${JSON.stringify(detected.postgresqlMigrationDirectory)},`,
    ].join("\n");
  if (formats[0]?.kind === "d1")
    return [
      `\t\t// CHECK: found Cloudflare D1 migrations in ${formats[0].migrationDirectory}. D1 runs on SQLite: rehearse them with runtime.target "sqlite". Guide: ${DOCS}/d1.md`,
      `\t\tmigrationDirectory: ${JSON.stringify(detected.postgresqlMigrationDirectory)},`,
    ].join("\n");
  if (formats[0]?.kind === "drizzle" || formats[0]?.kind === "prisma")
    return [
      `\t\t// CHECK: found ${formats[0].name} migrations for SQLite in ${formats[0].migrationDirectory}: ${formats[0].evidence[0]} sets ${formats[0].kind === "drizzle" ? "a SQLite dialect" : "the sqlite provider"}. Rehearse them with runtime.target "sqlite". Guide: ${sqliteFormatGuide(formats[0].kind)}`,
      `\t\tmigrationDirectory: ${JSON.stringify(detected.postgresqlMigrationDirectory)},`,
    ].join("\n");
  if (formats[0]) return migrationFormatLines(formats[0]);
  const tool = tools[0];
  if (!tool)
    return `\t\tmigrationDirectory: ${JSON.stringify(detected.postgresqlMigrationDirectory)},`;
  const guide = `Guide: ${DOCS}/${TOOL_GUIDES[tool.kind]}`;
  const comment = tool.problem === null ? "" : "// ";
  return [
    ...(tool.problem === null
      ? [
          `\t\t// Detected ${tool.name} with the supported versions installed. Rehearsal runs only these exact versions.`,
          `\t\t// ${guide}`,
        ]
      : [
          `\t\t// CHECK: this project appears to use ${tool.name}.`,
          ...tool.problem
            .split(/(?<=\.)\s+/u)
            .map((sentence) => `\t\t// ${sentence}`),
          `\t\t// After that, uncomment migrationTool. ${guide}`,
        ]),
    `\t\tmigrationDirectory: ${JSON.stringify(tool.migrationDirectory)},`,
    `\t\t${comment}migrationTool: {`,
    ...Object.entries(tool.settings).map(
      ([key, value]) => `\t\t${comment}\t${key}: ${JSON.stringify(value)},`,
    ),
    `\t\t${comment}},`,
  ].join("\n");
};

export const renderDetectedPostgresqlConfig = (
  detected: DetectedProject,
  { applicationUrl = "http://localhost:5175", databasePort = 58322 } = {},
): string =>
  `// @ts-check
/**
 * Rehearsal configuration for ${detected.projectName}.
 * Generated from this project by \`npx @rehearsal-db/core\` and safe to commit.
 * Review the CHECK comments. Keep passwords, tokens, and production URLs out of this file.
 * Docs: https://github.com/Ddupasquier/rehearsal-db/blob/main/docs/configuration.md
 */
import { defineRehearsalConfig } from "@rehearsal-db/core";

export default defineRehearsalConfig({
	// Configuration format. Rehearsal will explain if an upgrade is ever needed.
	schemaVersion: 1,
	// Stable local name used in Rehearsal labels and reports.
	project: { name: ${JSON.stringify(detected.projectName)} },

	// Disposable PostgreSQL settings. The image must already exist locally.
	postgresql: {
${postgresqlMigrationLines(detected)}
		runtimeWorkdir: ".rehearsal/runtime",
		image: "postgres:17-alpine",
		database: "postgres",
		user: "postgres",
	},

	// Immutable local baseline files. Rehearsal never reads production on your behalf.
	baseline: {
		artifactDirectory: ".rehearsal",
		sanitizationPolicy: "infrastructure/rehearsal/sanitization-policy.json",
	},

	// Optional source refresh. Enable only after reviewing docs/standalone-workflow.md.
	// Credentials are read from the environment named by source-access-policy.json.
	// preparation: {
	// 	sourcePolicy: "infrastructure/rehearsal/source-access-policy.json",
	// 	// Optional reviewed sampling/fidelity policy; omitted means full extraction.
	// 	shapePolicy: "infrastructure/rehearsal/shape-policy.json",
	// 	privacyKey: ".rehearsal/secrets/privacy.key",
	// 	batchRows: 500,
	// 	maximumRows: 1000000,
	// 	maximumBytes: 2147483648,
	// 	diskHeadroomBytes: 67108864,
	// },
	// Optional reviewed schemas/extensions/triggers/local-only rows.
	// runtimePolicy: "infrastructure/rehearsal/runtime-policy.json",
	// Optional copied-account association. The JSON stores only reviewed matcher hashes;
	// raw emails/subjects and provider credentials stay in ignored environment files.
	// After setup, run: npx @rehearsal-db/core identity connect
	// identityPolicy: "infrastructure/rehearsal/identity-policy.json",

	// Reuse any running Docker-compatible engine. Keep startup explicit so a
	// Rehearsal command cannot wake unrelated containers after Docker was stopped.
	containerRuntime: {
		autoStartColima: false,
		stopOwnedColimaWhenIdle: false, // Stops only Colima instances Rehearsal can prove it started.
		diskWarningPercent: 80,
		minimumFreeBytes: 2147483648, // 2 GiB before starting PostgreSQL.
	},

	// Choose when Rehearsal stops its database targets. Stopping preserves all
	// database changes; only reset or discard removes runtime state.
	lifecycle: {
		run: "stop-after-run", // Use "keep-until-stop" only during an actively owned test; opt-in "discard-after-run" deletes disposable runtime data.
		open: "stop-on-application-exit", // Use "keep-until-stop" only during an actively owned test; opt-in "discard-on-application-exit" deletes runtime data.
		openIdleTimeoutSeconds: null, // Optional 30–86400; requires an app-owned activity route and stop/discard-on-application-exit.
	},

	// Keep this many baseline generations, always including the active one.
	// Raise it to keep earlier generations as rollback copies.
	cleanup: {
		retainBaselineGenerations: 1,
	},

	// Review policies, not an automatic data-deletion service. No background daemon.
	resources: {
		staleAfterSeconds: null, // Set a container start/stop age for reviewed stop-stale previews.
		retainedEnvironmentCount: 2, // Advisory; exceeding it never deletes a sandbox.
		maximumBytes: null, // Optional hard owned-volume budget; unknown measurement refuses startup.
		cleanupSchedule: "manual", // Or "daily-preview" / "weekly-preview" on the next inspection.
	},
	// Optional named selections; only existing target names and local URLs are allowed.
	// profiles: [{ name: "Primary sandbox", targets: ["primary"], applicationUrl: ${JSON.stringify(applicationUrl)} }],

	// Optional: manage another isolated database as part of the same rehearsal.
	// Give that database its own complete config, ports, project ID, and .rehearsal folder.
	// dependentTargets: [
	// 	{
	// 		name: "publication-api",
	// 		configPath: "rehearsal.publication.config.mjs",
	// 		prepareCommand: "npm run rehearsal:prepare-publication",
	// 	},
	// ],

	application: {
		// Ordinary PostgreSQL provides only the database service.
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
		// Add at least one real positive and one negative before enabling HTTP proofs.
		// httpProofs: [],
		// Optional project-specific restore hook:
		// runtimeAdapter: "infrastructure/rehearsal/runtime-adapter.mjs",
	},

	// Disposable local runtime identity, URL, and dedicated database port.
	runtime: {
		displayName: ${JSON.stringify(`${detected.projectName} sandbox`)}, // Friendly name; the projectId below stays unchanged.
		protected: false, // Pin data against reset, run, migrate, discard, and runtime cleanup.
		target: "postgresql",
		applicationUrl: ${JSON.stringify(applicationUrl)},
		projectId: ${JSON.stringify(createRuntimeProjectId(detected.projectName, "postgresql", detected.projectIdSeed))},
		databasePort: ${databasePort},
	},

	// Only local runtime URLs are accepted; common hosted credentials are quarantined.
	safety: {
		allowedHosts: ["127.0.0.1", "::1", "localhost"],
		blockedEnvironmentVariables: [
			"DATABASE_URL",
			"PGHOST",
			"PGPASSWORD",
			"PGPORT",
			"PGUSER",
		],
		hostedAccess: "disabled",
		outboundNetwork: "deny",
	},
});
`.replaceAll("\t", "  ");

/** Where a SQLite starter config found its source file and migration folder. */
export interface SqliteStarterChoices {
  readonly sourceDatabase: string | null;
  readonly migrationDirectory: string | null;
}

/** The one dbmate, Flyway, D1, Drizzle or Prisma format a SQLite config can take, when nothing competes. */
const sqliteFormat = (detected: DetectedProject) => {
  const formats = detected.migrationFormats ?? [];
  return formats.length === 1 &&
    !detected.migrationTools?.length &&
    isSqliteMigrationFormat(formats[0]!)
    ? formats[0]!
    : null;
};

/** Pick the SQLite source and migration folder from detection; never guess silently. */
export const sqliteStarterChoices = (
  detected: DetectedProject,
): SqliteStarterChoices => ({
  // A D1 project rehearses its local D1 file, never another SQLite file it holds.
  sourceDatabase: isD1Project(detected)
    ? (detected.sqliteDatabases.find((path) =>
        path.startsWith(`${D1_LOCAL_FOLDER}/`),
      ) ?? null)
    : (detected.sqliteDatabases[0] ?? null),
  migrationDirectory:
    sqliteFormat(detected)?.migrationDirectory ??
    (detected.hasPostgresqlMigrations
      ? detected.postgresqlMigrationDirectory
      : null),
});

/**
 * The migration lines of the SQLite block, tab-indented. One dbmate, Flyway, D1,
 * Drizzle or Prisma format is written as it is, with a CHECK when a SQLite rehearsal would refuse
 * its file names; anything else found is named and plain SQL files are assumed.
 */
const sqliteMigrationLines = (
  detected: DetectedProject,
  choices: SqliteStarterChoices,
): string => {
  const format = sqliteFormat(detected);
  if (format) {
    const problem = format.sqliteProblem ?? null;
    return [
      ...(problem === null
        ? [
            format.kind === "d1"
              ? `\t\t// Detected Cloudflare D1 migrations in ${format.evidence[0]}. Rehearsal applies their SQL itself and writes wrangler's own d1_migrations rows.`
              : format.kind === "drizzle"
                ? `\t\t// Detected Drizzle migrations from ${format.evidence[0]}. Rehearsal applies each section of their SQL itself, as drizzle-orm's migrator does, and writes Drizzle's own __drizzle_migrations rows.`
                : format.kind === "prisma"
                  ? `\t\t// Detected Prisma migrations from ${format.evidence[0]}. Rehearsal applies each folder's migration.sql itself, as prisma migrate deploy does, and writes Prisma's own _prisma_migrations rows.`
                  : `\t\t// Detected ${format.name} migrations. Rehearsal applies their SQL itself and writes ${format.name}'s own history rows.`,
            `\t\t// Keep that history table in the privacy policy with KEEP. Guide: ${sqliteFormatGuide(format.kind)}`,
          ]
        : [
            `\t\t// CHECK: this project appears to keep ${format.name} migrations, but a rehearsal refuses them as they are:`,
            ...problem
              .split(/(?<=\.)\s+/u)
              .map((sentence) => `\t\t// ${sentence}`),
            `\t\t// Guide: ${sqliteFormatGuide(format.kind)}`,
          ]),
      ...(format.sqliteNote
        ? format.sqliteNote
            .split(/(?<=\.)\s+/u)
            .map(
              (sentence, index) =>
                `\t\t// ${index === 0 ? "CHECK: " : ""}${sentence}`,
            )
        : []),
      `\t\tmigrationDirectory: ${JSON.stringify(format.migrationDirectory)},`,
      `\t\tmigrationFormat: { kind: ${JSON.stringify(format.kind)}${
        format.sqliteDriver
          ? `, driver: ${JSON.stringify(format.sqliteDriver)}`
          : ""
      } },`,
    ].join("\n");
  }
  const found = [
    ...(detected.migrationTools ?? []),
    ...(detected.migrationFormats ?? []),
  ];
  const ormMigrations = [
    // A Prisma folder found as a SQLite format is named with the formats above.
    detected.migrationFormats?.some(({ kind }) => kind === "prisma")
      ? null
      : detected.prismaMigrationDirectory,
    // A Drizzle folder found as a SQLite format is named with the formats above.
    detected.migrationFormats?.some(({ kind }) => kind === "drizzle")
      ? null
      : detected.drizzleMigrationDirectory,
  ].filter((path): path is string => path !== null);
  return [
    ...(found.length > 1
      ? [
          `\t\t// CHECK: found more than one migration tool: ${found.map(({ name, migrationDirectory }) => `${name} (${migrationDirectory})`).join(", ")}.`,
          `\t\t// Keep the one this database uses. SQLite reads plain SQL, dbmate, Flyway, D1, Drizzle and Prisma files. Guide: ${DOCS}/capabilities.md`,
        ]
      : found.length === 1
        ? [
            `\t\t// CHECK: found ${found[0]!.name} migrations in ${found[0]!.migrationDirectory}. ${found[0]!.name} runs with runtime.target "postgresql"; SQLite reads plain SQL, dbmate, Flyway, D1, Drizzle and Prisma files.`,
          ]
        : []),
    `\t\t// CHECK: ordered YYYYMMDDHHMMSS_name.sql files.${
      ormMigrations.length
        ? ` ${ormMigrations.join(" and ")} use a Prisma or Drizzle layout whose configuration doesn't name SQLite, so SQLite rehearsals do not read it.`
        : ""
    }${choices.migrationDirectory ? "" : " No plain SQL migration folder was found."}`,
    `\t\tmigrationDirectory: ${JSON.stringify(choices.migrationDirectory ?? "migrations")},`,
  ].join("\n");
};

export const renderDetectedSqliteConfig = (
  detected: DetectedProject,
  { applicationUrl = "http://localhost:5175" } = {},
): string => {
  const choices = sqliteStarterChoices(detected);
  const d1 = isD1Project(detected);
  const otherDatabases = detected.sqliteDatabases.filter(
    (path) => path !== choices.sourceDatabase,
  );
  return `// @ts-check
/**
 * Rehearsal configuration for ${detected.projectName}.
 * Generated from this project by \`npx @rehearsal-db/core\` and safe to commit.
 * Review the CHECK comments. Keep passwords, tokens, and production paths out of this file.
 * Docs: https://github.com/Ddupasquier/rehearsal-db/blob/main/docs/sqlite.md
 */
import { defineRehearsalConfig } from "@rehearsal-db/core";

export default defineRehearsalConfig({
	// Configuration format. Rehearsal will explain if an upgrade is ever needed.
	schemaVersion: 1,
	// Stable local name used in Rehearsal labels and reports.
	project: { name: ${JSON.stringify(detected.projectName)} },

	// SQLite runs inside Node.js: no database server, Docker, or VM.
	sqlite: {
		// CHECK: ${
      d1
        ? choices.sourceDatabase
          ? `the local D1 file wrangler keeps for this project, which Rehearsal snapshots. It is read, never used as the sandbox.${otherDatabases.length ? ` Other SQLite files found: ${otherDatabases.join(", ")}.` : ""}`
          : `no local D1 file was found. Run \`wrangler d1 migrations apply <binding> --local\` once, then set the file it creates in ${D1_LOCAL_FOLDER}.`
        : `${
            detected.remoteSqliteConfig
              ? `${detected.remoteSqliteConfig} points Drizzle at a remote libSQL or Turso database, which Rehearsal never reads; `
              : ""
          }${
            choices.sourceDatabase
              ? `the local SQLite file Rehearsal snapshots. It is read, never used as the sandbox.${otherDatabases.length ? ` Other SQLite files found: ${otherDatabases.join(", ")}.` : ""}`
              : "no SQLite file was found. Set the local development file Rehearsal should snapshot."
          }`
    }
		sourceDatabase: ${JSON.stringify(choices.sourceDatabase ?? (d1 ? `${D1_LOCAL_FOLDER}/<hash>.sqlite` : "data/development.sqlite"))},
${sqliteMigrationLines(detected, choices)}
		maximumBytes: 64 * 1024 * 1024, // Source and sandbox file budget; 64 MiB is the maximum.
		timeoutSeconds: 10,
	},

	// Immutable local baseline files. Rehearsal never reads production on your behalf.
	baseline: {
		artifactDirectory: ".rehearsal",
		// Lists every table and column with KEEP or REPLACE. See docs/sqlite.md#privacy-decisions.
		sanitizationPolicy: "rehearsal/sqlite-policy.json",
	},

	application: {
		requiredServices: ["database"],
		// CHECK: commands detected from package.json. Change them if they are not correct.
		startCommand: ${JSON.stringify(detected.applicationCommand)},
		proofCommand: ${JSON.stringify(detected.verificationCommand)},
		// Rehearsal writes SQLITE_DATABASE_PATH, the sandbox file, to this environment file.
		environmentFile: ".rehearsal/runtime.env",
${
  d1
    ? `		// CHECK: your Worker reads D1 through its binding, and wrangler dev opens its own copy
		// under .wrangler, not the sandbox. Point proofCommand at a check that opens the file in
		// DATABASE_PATH, and never at a --remote command. Guide: ${DOCS}/d1.md
		environmentVariables: { DATABASE_PATH: "primary:SQLITE_DATABASE_PATH" },`
    : `		// CHECK: if your app reads its database file from another variable, map it here,
		// or the app may open its usual file instead of the sandbox.
		// environmentVariables: { DATABASE_PATH: "primary:SQLITE_DATABASE_PATH" },`
}
		// Required by \`rehearsal open\`; use a route that responds only when the app is ready.
		readiness: { url: ${JSON.stringify(applicationUrl)}, expectedStatus: 200, timeoutSeconds: 30 },
	},

	runtime: {
		target: "sqlite",
		applicationUrl: ${JSON.stringify(applicationUrl)},
		projectId: ${JSON.stringify(createRuntimeProjectId(detected.projectName, "sqlite", detected.projectIdSeed))},
	},
});
`.replaceAll("\t", "  ");
};
