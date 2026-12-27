import { defineRehearsalConfig } from "@rehearsal-db/core";

export default defineRehearsalConfig({
  schemaVersion: 1,
  project: { name: "rehearsal-mysql-fixture" },
  mysql: {
    migrationDirectory: "database/migrations",
    runtimeWorkdir: ".rehearsal/runtime",
    database: "app",
    user: "rehearsal",
  },
  baseline: {
    artifactDirectory: ".rehearsal",
    sanitizationPolicy: "rehearsal/sanitization-policy.json",
  },
  application: {
    startCommand: "npm run dev",
    proofCommand: "npm run proof",
    environmentVariables: {
      DATABASE_URL: "primary:DATABASE_URL",
      MYSQL_HOST: "primary:MYSQL_HOST",
      MYSQL_PORT: "primary:MYSQL_PORT",
      MYSQL_DATABASE: "primary:MYSQL_DATABASE",
      MYSQL_USER: "primary:MYSQL_USER",
      MYSQL_PASSWORD: "primary:MYSQL_PASSWORD",
    },
  },
  runtime: {
    target: "mysql",
    applicationUrl: "http://localhost:5285",
    projectId: "rehearsal-mysql-fixture",
    databasePort: 59436,
  },
  safety: {
    hostedAccess: "disabled",
    outboundNetwork: "deny",
  },
});
