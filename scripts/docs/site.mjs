import packageMetadata from "../../package.json" with { type: "json" };

export const site = Object.freeze({
  name: "Rehearsal",
  homeTitle: "Rehearsal: test database migrations before you deploy",
  description:
    "Rehearsal: test database migrations before you deploy. Rehearse PostgreSQL, Supabase, SQLite, MySQL and MariaDB migrations against reviewed local data.",
  url: "https://ddupasquier.github.io/rehearsal-db/",
  package: "https://www.npmjs.com/package/@rehearsal-db/core",
  downloadsBadge:
    "https://img.shields.io/npm/dm/%40rehearsal-db%2Fcore?style=for-the-badge&logo=npm&logoColor=white&label=npm%20downloads&labelColor=1c2a34&color=287b5c",
  repository: "https://github.com/Ddupasquier/rehearsal-db",
  version: packageMetadata.version.replace(/^0\.1\.0-/u, ""),
});

export const groups = Object.freeze([
  {
    label: "Getting started",
    eyebrow: "First steps",
    pages: ["", "capabilities", "getting-started", "vscode", "tutorial"],
  },
  {
    label: "Walkthroughs",
    eyebrow: "Your database and migration tool",
    pages: [
      "postgresql",
      "supabase",
      "sqlite",
      "mysql",
      "prisma-7",
      "prisma-8",
      "drizzle",
      "knex",
      "typeorm",
      "dbmate",
      "golang-migrate",
      "flyway",
      "d1",
    ],
  },
  {
    label: "Everyday use",
    eyebrow: "Run, update and fix",
    pages: [
      "ci",
      "updating",
      "troubleshooting",
      "runtime-lifecycle",
      "standalone-workflow",
    ],
  },
  {
    label: "Data and safety",
    eyebrow: "Keep data private",
    pages: [
      "baselines",
      "sanitization",
      "production-source",
      "security-model",
      "runtime-policies",
    ],
  },
  {
    label: "Reference",
    eyebrow: "Exact details",
    pages: [
      "commands",
      "configuration",
      "typescript",
      "adapters",
      "glossary",
      "roadmap",
      "stability",
    ],
  },
]);

const pageList = [
  {
    slug: "",
    source: "index.md",
    title: "Welcome",
    shortTitle: "Overview",
    description:
      "See why empty-database tests miss risky migration failures and rehearse the real change locally.",
  },
  {
    slug: "capabilities",
    source: "capabilities.md",
    title: "What Rehearsal can do",
    shortTitle: "Capabilities",
    description:
      "See everything Rehearsal does, then pick your migration tool and database to find your walkthrough.",
  },
  {
    slug: "getting-started",
    source: "getting-started.md",
    title: "Set up Rehearsal and test your first migration",
    shortTitle: "Getting started",
    description:
      "Install Rehearsal in your own project and test a database migration against realistic local data, step by step.",
  },
  {
    slug: "vscode",
    source: "vscode.md",
    title: "Test database migrations in VS Code",
    shortTitle: "VS Code extension",
    description:
      "Review migrations, run them against local sample data and see which change failed, from a dashboard in VS Code.",
  },
  {
    slug: "tutorial",
    source: "tutorial.md",
    title: "Fix a migration that fails on existing rows",
    shortTitle: "Hands-on tutorial",
    description:
      "Watch a valid PostgreSQL migration fail on existing rows, fix it and run it again in a throwaway example project.",
  },
  {
    slug: "postgresql",
    source: "postgresql.md",
    title: "Test PostgreSQL migrations before you deploy",
    shortTitle: "PostgreSQL + SQL",
    description:
      "Run plain SQL migrations against realistic rows in a private local PostgreSQL database and catch failures before production.",
  },
  {
    slug: "supabase",
    source: "supabase.md",
    title: "Test Supabase migrations before you deploy",
    shortTitle: "Supabase",
    description:
      "See why supabase db reset can pass while production fails, then test migrations on a private local Supabase stack with real-shaped rows.",
  },
  {
    slug: "sqlite",
    source: "sqlite.md",
    title: "Test SQLite migrations before you deploy",
    shortTitle: "SQLite",
    description:
      "Run SQL migrations against a safe copy of your SQLite file and catch failures on existing rows, without Docker or a database server.",
  },
  {
    slug: "mysql",
    source: "mysql.md",
    title: "Test MySQL migrations before you deploy",
    shortTitle: "MySQL",
    description:
      "Test plain SQL migrations on a private MySQL 8.4 database in Docker, with real-shaped rows, your sql_mode and the partial state a failed DDL file leaves.",
  },
  {
    slug: "prisma-7",
    source: "prisma-7.md",
    title: "Test Prisma Migrate 7 migrations before you deploy",
    shortTitle: "Prisma 7",
    description:
      "Run prisma migrate deploy against realistic rows in a local PostgreSQL database and catch failures a fresh database hides.",
  },
  {
    slug: "prisma-8",
    source: "prisma-8.md",
    title: "Test Prisma 8 RC migrations before you deploy",
    shortTitle: "Prisma 8 RC",
    description:
      "Run Prisma 8.0.0-rc.25 compiled migrations against realistic rows in a local PostgreSQL database before they reach production.",
  },
  {
    slug: "drizzle",
    source: "drizzle.md",
    title: "Test Drizzle migrations before you deploy",
    shortTitle: "Drizzle",
    description:
      "Run Drizzle Kit migrations against realistic rows in a local PostgreSQL database and catch failures an empty database hides.",
  },
  {
    slug: "knex",
    source: "knex.md",
    title: "Test Knex migrations before you deploy",
    shortTitle: "Knex",
    description:
      "Run Knex migrations in an isolated worker against realistic rows in a local PostgreSQL database before they reach production.",
  },
  {
    slug: "typeorm",
    source: "typeorm.md",
    title: "Test TypeORM migrations before you deploy",
    shortTitle: "TypeORM",
    description:
      "Run compiled TypeORM migrations in an isolated worker against realistic rows in a local PostgreSQL database before they reach production.",
  },
  {
    slug: "dbmate",
    source: "dbmate.md",
    title: "Test dbmate migrations before you deploy",
    shortTitle: "dbmate",
    description:
      "Run the up blocks of dbmate migrations against realistic rows in a local PostgreSQL database, with dbmate's own history table.",
  },
  {
    slug: "golang-migrate",
    source: "golang-migrate.md",
    title: "Test golang-migrate migrations before you deploy",
    shortTitle: "golang-migrate",
    description:
      "Run golang-migrate up files against realistic rows in a local PostgreSQL database, with golang-migrate's own history row.",
  },
  {
    slug: "flyway",
    source: "flyway.md",
    title: "Test Flyway migrations before you deploy",
    shortTitle: "Flyway",
    description:
      "Run Flyway versioned migrations against realistic rows in a local PostgreSQL database, with Flyway's own schema history rows.",
  },
  {
    slug: "d1",
    source: "d1.md",
    title: "Test Cloudflare D1 migrations before you deploy",
    shortTitle: "Cloudflare D1",
    description:
      "Run wrangler's numbered D1 migrations against realistic rows in a private copy of your local D1 database, with wrangler's own d1_migrations rows.",
  },
  {
    slug: "updating",
    source: "updating.md",
    title: "Releases and updates",
    description:
      "Update the project CLI or VS Code extension without resetting your sandbox.",
  },
  {
    slug: "troubleshooting",
    source: "troubleshooting.md",
    title: "Troubleshooting",
    description: "Clear fixes for the most common setup and runtime problems.",
  },
  {
    slug: "baselines",
    source: "baselines.md",
    title: "Baselines",
    description:
      "Understand the locked, safe starting point for every rehearsal.",
  },
  {
    slug: "sanitization",
    source: "sanitization.md",
    title: "Sanitization",
    description:
      "Keep sensitive source values out of reusable local test data.",
  },
  {
    slug: "production-source",
    source: "production-source.md",
    title: "Production-shaped preparation",
    shortTitle: "Source preparation",
    description:
      "Prepare an approved copy through a narrow, temporary boundary.",
  },
  {
    slug: "security-model",
    source: "security-model.md",
    title: "Security model",
    description:
      "See the independent barriers that keep rehearsals local and bounded.",
  },
  {
    slug: "standalone-workflow",
    source: "standalone-workflow.md",
    title: "Standalone workflow",
    description:
      "The complete source-to-sandbox contract and its safety gates.",
  },
  {
    slug: "commands",
    source: "commands.md",
    title: "CLI commands",
    description: "A concise guide to every supported Rehearsal command.",
  },
  {
    slug: "ci",
    source: "ci.md",
    title: "Test database migrations in GitHub Actions",
    shortTitle: "Rehearse in CI",
    description:
      "Test a pull request's pending migrations on GitHub Actions against committed synthetic records, with no secrets or production access.",
  },
  {
    slug: "configuration",
    source: "configuration.md",
    title: "Configuration",
    description:
      "All supported rehearsal.config.mjs settings, grouped by purpose.",
  },
  {
    slug: "typescript",
    source: "typescript.md",
    title: "TypeScript",
    description:
      "Use Rehearsal's public types without changing the generated configuration format.",
  },
  {
    slug: "runtime-policies",
    source: "runtime-policies.md",
    title: "Runtime and identity policies",
    shortTitle: "Runtime policies",
    description:
      "Declare structural checks and approved local identity association.",
  },
  {
    slug: "adapters",
    source: "adapters.md",
    title: "Database adapters",
    description:
      "Understand the boundary between reusable runtime targets and projects.",
  },
  {
    slug: "glossary",
    source: "glossary.md",
    title: "Glossary",
    description: "The words Rehearsal uses, explained in plain language.",
  },
  {
    slug: "roadmap",
    source: "roadmap.md",
    title: "Roadmap",
    description:
      "What Rehearsal is proving next and what intentionally comes later.",
  },
  {
    slug: "stability",
    source: "stability.md",
    title: "Stability contract",
    description:
      "What stays compatible within a Core major version, which npm channel to use and how to upgrade.",
  },
  {
    slug: "runtime-lifecycle",
    source: "runtime-lifecycle.md",
    title: "Container runtime lifecycle",
    description:
      "Keep Docker and Supabase environments on demand without risking another project's data.",
  },
];

const navigationOrder = groups.flatMap((group) => group.pages);

// Pages follow the sidebar order, so Previous and Next match the navigation.
export const pages = Object.freeze(
  [...pageList].sort(
    (left, right) =>
      navigationOrder.indexOf(left.slug) - navigationOrder.indexOf(right.slug),
  ),
);

export const pageBySlug = new Map(pages.map((page) => [page.slug, page]));

export const groupForPage = (slug) =>
  groups.find((group) => group.pages.includes(slug));
