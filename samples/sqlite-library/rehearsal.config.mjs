// Rehearsal configuration for the bundled SQLite sample used by `rehearsal try`.
export default {
  schemaVersion: 1,
  project: { name: "sqlite-library-sample" },
  runtime: { target: "sqlite", projectId: "sqlite-library-sample" },
  sqlite: {
    sourceDatabase: "data/library.sqlite",
    migrationDirectory: "migrations",
    maximumBytes: 8 * 1024 * 1024,
    timeoutSeconds: 10,
  },
  baseline: {
    artifactDirectory: ".rehearsal",
    sanitizationPolicy: "rehearsal/sqlite-policy.json",
  },
  application: {
    startCommand: "node proof.mjs",
    proofCommand: "node proof.mjs",
    requiredServices: ["database"],
    environmentVariables: { DATABASE_PATH: "primary:SQLITE_DATABASE_PATH" },
  },
};
