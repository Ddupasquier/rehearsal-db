/** Explain native migration-tool metadata without loading project configuration. */
import {
  detected,
  decision,
  suggested,
} from "./project_discovery_contract.mjs";
import type {
  DetectedDiscoveryItem,
  DecisionDiscoveryItem,
  DiscoveryEvidence,
  SuggestedDiscoveryItem,
} from "./project_discovery_contract.mjs";
import { metadataKind } from "./project_discovery_metadata.mjs";
import { inspectMigrationToolHints } from "./project_detection.mjs";
import {
  detectMigrationTools,
  detectPrisma8MigrationMetadata,
} from "./project_migration_tool_detection.mjs";
import type { DetectedMigrationTool } from "./project_migration_tool_detection.mjs";
import type { DetectedMigrationFormat } from "./project_migration_format_detection.mjs";

export { detectPrisma8MigrationMetadata };

export const addPrisma8MigrationDiscovery = (
  facts: DetectedDiscoveryItem[],
  decisions: DecisionDiscoveryItem[],
  evidence: readonly DiscoveryEvidence[],
): void => {
  facts.push(
    detected(
      "database.prisma8",
      "Prisma 8 migration metadata",
      "Prisma 8",
      evidence,
    ),
  );
  decisions.push(
    decision(
      "database.prisma8.migrationTool",
      "Native migration tool",
      "Prisma 8 requires its pinned compiled PostgreSQL profile",
      "Select the separate Prisma 8 workflow with its reviewed SDK versions; keep its compiled contract and migration history intact.",
      "Prisma 8 uses compiled contracts, operations and a migration graph. Do not select the Prisma Migrate 7.10.1 adapter or treat this history as flat SQL. Metadata detection is not execution support.",
      evidence,
      "postgresql.migrationTool",
    ),
  );
};

export const addPrismaMigrationDiscovery = (
  facts: DetectedDiscoveryItem[],
  decisions: DecisionDiscoveryItem[],
): void => {
  facts.push(
    detected(
      "database.prisma",
      "Native Prisma migration layout",
      "prisma/migrations",
      [
        {
          kind: "file",
          source: "prisma/migrations",
          detail:
            "Native directory metadata is present; project Prisma configuration and environment files were not loaded.",
        },
      ],
    ),
  );
  decisions.push(
    decision(
      "database.migrationTool",
      "Native migration tool",
      "Prisma requires explicit selection",
      "Review the pinned Prisma Migrate 7.10.1 / PostgreSQL workflow before configuring this native history.",
      "A native directory is not a flat timestamped-SQL migration directory, and a package declaration is not conformance evidence.",
      [],
      "postgresql.migrationTool",
    ),
  );
};

export const addDrizzleMigrationDiscovery = (
  facts: DetectedDiscoveryItem[],
  decisions: DecisionDiscoveryItem[],
): void => {
  facts.push(
    detected(
      "database.drizzle",
      "Native Drizzle migration layout",
      "drizzle/meta/_journal.json",
      [
        {
          kind: "file",
          source: "drizzle/meta/_journal.json",
          detail:
            "Native journal metadata is present; project configuration, schema and environment files were not loaded.",
        },
      ],
    ),
  );
  decisions.push(
    decision(
      "database.migrationTool",
      "Native migration tool",
      "Drizzle requires explicit selection",
      "Review pinned Kit 0.31.11 / ORM 0.45.4 / pg 8.23.1 PostgreSQL workflow before configuring this native history.",
      "Directory or dependency metadata is not execution conformance evidence.",
      [],
      "postgresql.migrationTool",
    ),
  );
};

/** Installed versions for each detected tool, as people read them. */
const addInstalledPackages = (
  facts: DetectedDiscoveryItem[],
  tool: DetectedMigrationTool,
): void => {
  facts.push(
    detected(
      `database.${tool.kind}.packages`,
      `${tool.name} packages`,
      tool.packages.map(
        ({ name, installedVersion, supportedVersion, linked }) =>
          linked
            ? `${name} installed through a link Rehearsal does not follow`
            : installedVersion === supportedVersion
              ? `${name} ${installedVersion} (supported)`
              : installedVersion
                ? `${name} ${installedVersion} (Rehearsal needs ${supportedVersion})`
                : `${name} not installed (Rehearsal needs ${supportedVersion})`,
      ),
      tool.packages.map(({ directory }) => ({
        kind: "manifest",
        source: `${directory}/package.json`,
        detail:
          "Only the installed package's name and version were read; no package code was loaded.",
      })),
    ),
  );
};

/** One-line summary of ready settings, such as "Drizzle (drizzle-kit 0.31.11, pg 8.23.1)". */
const readySummary = (tool: DetectedMigrationTool): string =>
  `${tool.name} (${tool.packages.map(({ name, supportedVersion }) => `${name} ${supportedVersion}`).join(", ")})`;

/** Own migration-format classification and setup choices for every discovered tool. */
export const addMigrationToolDiscovery = async ({
  root,
  migrationDirectories,
  migrationFormats,
  dependencies,
  facts,
  decisions,
  suggestions,
  hasSupabaseConfig,
}: {
  root: string;
  migrationDirectories: readonly { path: string }[];
  /** dbmate, golang-migrate or Flyway folders; Rehearsal applies their SQL itself. */
  migrationFormats: readonly DetectedMigrationFormat[];
  dependencies: Readonly<Record<string, string>>;
  facts: DetectedDiscoveryItem[];
  decisions: DecisionDiscoveryItem[];
  suggestions: SuggestedDiscoveryItem[];
  hasSupabaseConfig: boolean;
}): Promise<void> => {
  const nativePrisma = migrationDirectories.some(
    ({ path }) => path === "prisma/migrations",
  );
  const nativeDrizzle =
    (await metadataKind(root, "drizzle/meta/_journal.json")) === "file";
  const prisma8Evidence = await detectPrisma8MigrationMetadata(
    root,
    dependencies,
  );
  const nativePrisma8 = prisma8Evidence.length > 0;
  const hasKnex = "knex" in dependencies;
  const hasTypeorm = "typeorm" in dependencies;
  const tools = await detectMigrationTools(
    root,
    dependencies,
    await inspectMigrationToolHints(root),
  );
  for (const tool of tools) addInstalledPackages(facts, tool);
  // Tools the metadata layout points at; a ready tool must account for all of them.
  const signals = [
    ...(hasKnex ? ["knex"] : []),
    ...(hasTypeorm ? ["typeorm"] : []),
    ...(nativeDrizzle ? ["drizzle"] : []),
    ...(nativePrisma8 ? ["prisma8"] : nativePrisma ? ["prisma"] : []),
  ];
  // A suggestion replaces the decision only when nothing else competes for it.
  const ready =
    !hasSupabaseConfig &&
    migrationFormats.length === 0 &&
    tools.length === 1 &&
    tools[0]!.problem === null &&
    signals.every((kind) => kind === tools[0]!.kind)
      ? tools[0]!
      : null;
  const toolDecisions: DecisionDiscoveryItem[] = [];
  if (hasKnex) addKnexMigrationDiscovery(facts, toolDecisions);
  if (hasTypeorm) addTypeormMigrationDiscovery(facts, toolDecisions);
  if (nativeDrizzle) addDrizzleMigrationDiscovery(facts, toolDecisions);
  if (nativePrisma8)
    addPrisma8MigrationDiscovery(facts, toolDecisions, prisma8Evidence);
  else if (nativePrisma) addPrismaMigrationDiscovery(facts, toolDecisions);
  if (ready)
    suggestions.push(
      suggested(
        "database.migrationTool.settings",
        "Native migration tool",
        readySummary(ready),
        "high",
        "The supported versions are installed. Setup adds these settings; review them before your first rehearsal.",
        ready.packages.map(({ directory }) => ({
          kind: "manifest",
          source: `${directory}/package.json`,
          detail: "Installed at the exact version Rehearsal supports.",
        })),
        "postgresql.migrationTool",
      ),
    );
  else decisions.push(...toolDecisions);
  const format = addMigrationFormatDiscovery({
    formats: migrationFormats,
    competing: hasSupabaseConfig || tools.length > 0 || signals.length > 0,
    facts,
    decisions,
    suggestions,
  });
  const owner = ready ?? format;
  const readyFolderOnly =
    owner !== null &&
    migrationDirectories.every(({ path }) => path === owner.migrationDirectory);
  if (
    readyFolderOnly ||
    (migrationDirectories.length === 1 &&
      !nativePrisma &&
      !nativeDrizzle &&
      !nativePrisma8)
  ) {
    const path = owner?.migrationDirectory ?? migrationDirectories[0]!.path;
    suggestions.push(
      suggested(
        "database.migrationDirectory",
        "Migration directory",
        path,
        "high",
        "Review before adding this path to Rehearsal.",
        [
          {
            kind: "file",
            source: path,
            detail: owner
              ? `This is where ${owner.name} keeps its migrations.`
              : "This is the only conventional migration directory found.",
          },
        ],
        hasSupabaseConfig
          ? "supabase.migrationDirectory"
          : "postgresql.migrationDirectory",
      ),
    );
  } else if (migrationDirectories.length > 0) {
    decisions.push(
      decision(
        "database.migrationDirectory",
        "Migration directory",
        migrationDirectories.map(({ path }) => path),
        nativePrisma8
          ? "Which migration workflow belongs to this target? Select its compiled application graph and pinned Prisma 8 tool configuration."
          : nativePrisma
            ? "Which reviewed native migration-tool workflow belongs to this target?"
            : "Which migration directory belongs to this target?",
        nativePrisma8
          ? "Keep compiled Prisma 8 contracts, operations and snapshots together; do not flatten or reinterpret this history as Prisma 7 or SQL."
          : nativePrisma
            ? "Prisma native history needs explicit pinned tool configuration; do not flatten it into SQL files."
            : "More than one conventional migration directory was found.",
        migrationDirectories.map(({ path }) => ({
          kind: "file",
          source: path,
          detail: "Project-local migration directory is present.",
        })),
      ),
    );
  }
};
/**
 * Facts for each detected format, and setup's choice: the format's settings when it
 * is the only migration layout found, otherwise a decision. Returns the format setup
 * proposes, or null.
 */
const addMigrationFormatDiscovery = ({
  formats,
  competing,
  facts,
  decisions,
  suggestions,
}: {
  formats: readonly DetectedMigrationFormat[];
  /** Supabase, a migration tool or a tool's layout was also found. */
  competing: boolean;
  facts: DetectedDiscoveryItem[];
  decisions: DecisionDiscoveryItem[];
  suggestions: SuggestedDiscoveryItem[];
}): DetectedMigrationFormat | null => {
  const evidence = (format: DetectedMigrationFormat): DiscoveryEvidence[] =>
    format.evidence.map((source) => ({
      kind: "file",
      source,
      detail:
        format.kind === "dbmate"
          ? "The file starts a -- migrate:up block; only its first bytes were read."
          : `The file is named the way ${format.name} names migrations; it was not read.`,
    }));
  for (const format of formats)
    facts.push(
      detected(
        `database.${format.kind}`,
        `${format.name} migrations`,
        format.migrationDirectory,
        evidence(format),
      ),
    );
  if (formats.length === 0) return null;
  const only = !competing && formats.length === 1 ? formats[0]! : null;
  if (only && only.problem === null) {
    suggestions.push(
      suggested(
        "database.migrationFormat.settings",
        "Migration format",
        only.name,
        "high",
        "Rehearsal applies this format's SQL itself and writes its history rows; no tool is installed or run. Setup adds these settings; review them before your first rehearsal.",
        evidence(only),
        "postgresql.migrationFormat",
      ),
    );
    return only;
  }
  decisions.push(
    only
      ? decision(
          "database.migrationFormat",
          "Migration format",
          only.name,
          `How should this project's ${only.name} migrations be rehearsed?`,
          only.problem!,
          evidence(only),
          "postgresql.migrationFormat",
        )
      : decision(
          "database.migrationFormat",
          "Migration format",
          formats.map(({ name }) => name),
          "Which migration tool does this database use?",
          "More than one migration tool or format was found; Rehearsal does not guess between them.",
          formats.flatMap(evidence),
          "postgresql.migrationFormat",
        ),
  );
  return only;
};

export const addKnexMigrationDiscovery = (
  facts: DetectedDiscoveryItem[],
  decisions: DecisionDiscoveryItem[],
) => {
  facts.push(
    detected("database.knex", "Knex migration metadata", "Knex", [
      {
        kind: "manifest",
        source: "package.json",
        detail:
          "A Knex declaration is present; knexfile, migrations and environment code were not evaluated.",
      },
    ]),
  );
  decisions.push(
    decision(
      "database.migrationTool",
      "Native migration tool",
      "Knex requires isolated execution",
      "Review explicitly pinned Knex 3.3.0 / pg 8.23.1 PostgreSQL and its disposable restricted worker before configuring native JavaScript.",
      "Package metadata is not isolation or native execution conformance evidence; historical file checksums are unavailable.",
      [],
      "postgresql.migrationTool",
    ),
  );
};

export const addTypeormMigrationDiscovery = (
  facts: DetectedDiscoveryItem[],
  decisions: DecisionDiscoveryItem[],
) => {
  facts.push(
    detected("database.typeorm", "TypeORM migration metadata", "TypeORM", [
      {
        kind: "manifest",
        source: "package.json",
        detail:
          "A TypeORM declaration is present; data sources, entities, migrations and environment code were not evaluated.",
      },
    ]),
  );
  decisions.push(
    decision(
      "database.migrationTool",
      "Native migration tool",
      "TypeORM requires isolated execution",
      "Review explicitly pinned TypeORM 1.1.4 or 0.3.31 / pg 8.23.1 PostgreSQL and its disposable restricted worker before configuring compiled migrations.",
      "Package metadata is not isolation or native execution conformance evidence; Rehearsal runs only compiled JavaScript migrations, and historical file checksums are unavailable.",
      [],
      "postgresql.migrationTool",
    ),
  );
};
