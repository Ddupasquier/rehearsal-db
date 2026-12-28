import { describe, expect, it } from "vitest";
import { readConfiguredMigrationSource } from "../../../../../dist/src/runtime/migrations/native/native_migration_source.mjs";
import { RehearsalError } from "../../../../../dist/src/shared/diagnostics.mjs";

// Optional SQL analyses (Insights, impact) pass their own inventory reader.
const sqlAnalysisReader = async () => {
  throw new Error("An unsupported tool must be refused before any read.");
};
const loaded = (migrationTool) => ({
  projectRoot: "/nonexistent/project",
  paths: { migrationDirectory: "/nonexistent/project/migrations" },
  config: { postgresql: { migrationTool } },
});

describe("SQL analysis of native migration tools", () => {
  it.each([
    ["knex", /native Knex JavaScript/u],
    ["prisma8", /compiled Prisma 8 operations/u],
    ["drizzle", /native Drizzle histories/u],
    ["prisma", /native Prisma histories/u],
  ])(
    "refuses %s with a typed configuration error, not an internal failure",
    async (kind, message) => {
      const error = await readConfiguredMigrationSource(
        loaded({ kind }),
        sqlAnalysisReader,
      ).catch((caught) => caught);
      expect(error).toBeInstanceOf(RehearsalError);
      expect(error).toMatchObject({
        category: "configuration_invalid",
        code: "CONFIGURATION_INVALID",
      });
      expect(error.message).toMatch(message);
    },
  );

  it.each([
    ["mysql", "knex", "Knex"],
    ["mariadb", "knex", "Knex"],
    ["mysql", "typeorm", "TypeORM"],
    ["mariadb", "typeorm", "TypeORM"],
  ])(
    "refuses a %s project's %s migrations the same way, before any read",
    async (engine, kind, label) => {
      const error = await readConfiguredMigrationSource(
        {
          projectRoot: "/nonexistent/project",
          paths: { migrationDirectory: "/nonexistent/project/migrations" },
          config: {
            postgresql: null,
            mysql: { engine, migrationTool: { kind } },
          },
        },
        sqlAnalysisReader,
      ).catch((caught) => caught);
      expect(error).toBeInstanceOf(RehearsalError);
      expect(error).toMatchObject({
        category: "configuration_invalid",
        code: "CONFIGURATION_INVALID",
        message: `SQL Insights/impact does not execute or analyze native ${label} JavaScript.`,
      });
    },
  );
});
