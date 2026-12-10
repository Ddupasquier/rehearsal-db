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

/** Conventional metadata only: no contract, operations, configuration or TS is evaluated. */
export const detectPrisma8MigrationMetadata = async (
  root: string,
  dependencies: Readonly<Record<string, string>>,
): Promise<DiscoveryEvidence[]> => {
  const evidence: DiscoveryEvidence[] = [];
  const declaration = dependencies.prisma;
  if (
    typeof declaration === "string" &&
    declaration.length <= 128 &&
    (/^[~^]?8(?:\.(?:0|[1-9]\d*)){0,2}(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/u.test(
      declaration.trim(),
    ) ||
      /^>=8\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?\s+<9(?:\.0(?:\.0)?)?$/u.test(
        declaration.trim(),
      ))
  )
    evidence.push({
      kind: "manifest",
      source: "package.json#prisma",
      detail:
        "A Prisma 8 version is declared; installation and compatibility are unverified.",
    });
  const conventionalMetadata = async (
    path: string,
    kind: "file" | "directory",
  ) => {
    const parts = path.split("/");
    // Refuse symlinked conventional parents as well as a symlinked leaf.
    for (let index = 1; index < parts.length; index++)
      if (
        (await metadataKind(root, parts.slice(0, index).join("/"))) !==
        "directory"
      )
        return false;
    return (await metadataKind(root, path)) === kind;
  };
  for (const path of [
    "src/prisma/contract.prisma",
    "src/prisma/contract.json",
    "prisma/contract.prisma",
    "prisma/contract.json",
    "contract.prisma",
  ])
    if (await conventionalMetadata(path, "file"))
      evidence.push({
        kind: "file",
        source: path,
        detail:
          "Conventional Prisma 8 contract metadata is present; its contents and configured paths were not read or validated.",
      });
  if (
    (await conventionalMetadata("migrations/app", "directory")) &&
    (await conventionalMetadata("migrations/snapshots", "directory"))
  )
    evidence.push({
      kind: "file",
      source: "migrations/app",
      detail:
        "Conventional application-space and snapshot directories are present; no migration operations or history were read or validated.",
    });
  return evidence;
};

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

/** Own migration-format classification and setup choices for every discovered tool. */
export const addMigrationToolDiscovery = async ({
  root,
  migrationDirectories,
  dependencies,
  facts,
  decisions,
  suggestions,
  hasSupabaseConfig,
}: {
  root: string;
  migrationDirectories: readonly { path: string }[];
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
  if ("knex" in dependencies) addKnexMigrationDiscovery(facts, decisions);
  if (nativeDrizzle) addDrizzleMigrationDiscovery(facts, decisions);
  if (nativePrisma8)
    addPrisma8MigrationDiscovery(facts, decisions, prisma8Evidence);
  else if (nativePrisma) addPrismaMigrationDiscovery(facts, decisions);
  if (
    migrationDirectories.length === 1 &&
    !nativePrisma &&
    !nativeDrizzle &&
    !nativePrisma8
  ) {
    suggestions.push(
      suggested(
        "database.migrationDirectory",
        "Migration directory",
        migrationDirectories[0]!.path,
        "high",
        "Review before adding this path to Rehearsal.",
        [
          {
            kind: "file",
            source: migrationDirectories[0]!.path,
            detail: "This is the only conventional migration directory found.",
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
