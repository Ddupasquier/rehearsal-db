/** Render the starter configuration `setup --target=mysql` writes. */
import type { DetectedProject } from "../discovery/project_detection.mjs";
import { createRuntimeProjectId } from "../runtime_project_identity.mjs";

const DOCS = "https://github.com/Ddupasquier/rehearsal-db/blob/main/docs";

export const renderDetectedMysqlConfig = (
  detected: DetectedProject,
  { applicationUrl = "http://localhost:5175", databasePort = 58322 } = {},
): string =>
  `// @ts-check
/**
 * Rehearsal configuration for ${detected.projectName}.
 * Generated from this project by \`npx @rehearsal-db/core\` and safe to commit.
 * Review the CHECK comments. Keep passwords, tokens, and production URLs out of this file.
 * Docs: ${DOCS}/mysql.md
 */
import { defineRehearsalConfig } from "@rehearsal-db/core";

export default defineRehearsalConfig({
	// Configuration format. Rehearsal will explain if an upgrade is ever needed.
	schemaVersion: 1,
	// Stable local name used in Rehearsal labels and reports.
	project: { name: ${JSON.stringify(detected.projectName)} },

	// Disposable MySQL 8.4 settings. The pinned mysql:8.4 image must already exist locally.
	mysql: {
		// CHECK: plain SQL files named YYYYMMDDHHMMSS_name.sql, applied in order.
		migrationDirectory: ${JSON.stringify(detected.postgresqlMigrationDirectory)},
		runtimeWorkdir: ".rehearsal/runtime",
		database: "app",
		user: "rehearsal",
		// sql_mode changes what a migration accepts, so set the one production uses.
		// sqlMode: "ONLY_FULL_GROUP_BY,STRICT_TRANS_TABLES,NO_ZERO_IN_DATE,NO_ZERO_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION",
		// collation: "utf8mb4_0900_ai_ci",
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
		minimumFreeBytes: 2147483648, // 2 GiB before starting MySQL.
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
		// MySQL provides only the database service.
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
		target: "mysql",
		applicationUrl: ${JSON.stringify(applicationUrl)},
		projectId: ${JSON.stringify(createRuntimeProjectId(detected.projectName, "mysql", detected.projectIdSeed))},
		databasePort: ${databasePort},
	},

	// Only local runtime URLs are accepted; common hosted credentials are quarantined.
	safety: {
		allowedHosts: ["127.0.0.1", "::1", "localhost"],
		blockedEnvironmentVariables: [
			"DATABASE_URL",
			"MYSQL_DATABASE",
			"MYSQL_HOST",
			"MYSQL_PASSWORD",
			"MYSQL_PORT",
			"MYSQL_PWD",
			"MYSQL_USER",
		],
		hostedAccess: "disabled",
		outboundNetwork: "deny",
	},
});
`.replaceAll("\t", "  ");
