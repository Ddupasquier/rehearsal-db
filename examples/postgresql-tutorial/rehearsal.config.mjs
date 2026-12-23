import { defineRehearsalConfig } from "@rehearsal-db/core";

export default defineRehearsalConfig({
  schemaVersion: 1,
  project: { name: "rehearsal-postgresql-tutorial" },
  postgresql: {
    migrationDirectory: "database/migrations",
    runtimeWorkdir: ".rehearsal/runtime",
    image: "postgres:17-alpine",
    database: "postgres",
    user: "postgres",
  },
  baseline: {
    artifactDirectory: ".rehearsal",
    sanitizationPolicy: "rehearsal/sanitization-policy.json",
  },
  application: {
    startCommand: "npm run dev",
    proofCommand: "npm run proof",
  },
  runtime: {
    target: "postgresql",
    applicationUrl: "http://localhost:5285",
    projectId: "rehearsal-postgresql-tutorial",
    databasePort: 59447,
  },
  safety: {
    hostedAccess: "disabled",
    outboundNetwork: "deny",
  },
});
