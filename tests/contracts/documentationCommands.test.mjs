import { access, readFile, readdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { usage } from "../../dist/src/cli/commands/basic_command_handlers.mjs";
import {
  renderDetectedConfig,
  renderDetectedPostgresqlConfig,
} from "../../dist/src/project/configuration.mjs";

const root = process.cwd();
const cliEntryPath = join(root, "dist/src/cli/rehearsal.mjs");
const documentedCommands = [
  "version",
  "guide",
  "try [--keep]",
  "setup",
  "init",
  "baseline draft --through=",
  "baseline prepare",
  "baseline create",
  "privacy key",
  "source plan",
  "source apply --confirm-source-access=",
  "source retire",
  "baseline refresh",
  "refresh",
  "identity plan --identity=",
  "identity claim --identity=",
  "identity connect",
  "doctor",
  "discover",
  "support",
  "activity",
  "environments",
  "explain",
  "run --dry-run",
  "run --confirm-candidates=",
  "open",
  "candidates",
  "inspect baseline",
  "inspect migrations",
  "inspect impact",
  "measure impact",
  "start",
  "migrate --confirm-candidates=",
  "reset",
  "status",
  "stop",
  "discard",
  "cleanup",
  "verify",
  "result",
  "result explain",
  "doctor explain",
  "identity accounts",
  "identity sign-in",
  "identity draft",
  "candidates review",
  "candidates proofs",
];

describe("documented CLI contract", () => {
  it("keeps private machine and tracker records out of current public documentation", async () => {
    const deleted = new Set(
      execFileSync("git", ["ls-files", "-z", "--deleted", "--", "*.md"], {
        cwd: root,
        encoding: "utf8",
      }).split("\0"),
    );
    const files = execFileSync("git", ["ls-files", "-z", "--", "*.md"], {
      cwd: root,
      encoding: "utf8",
    })
      .split("\0")
      .filter(
        (file) => file && !deleted.has(file) && !/(?:^|\/)notes\//u.test(file),
      );
    const privateRecords = [
      /\/Users\/(?!you(?:\/|$))[^/\s`]+\//u,
      /\/Volumes\/[^/\s]+\/(?:Development|development)\//u,
      /https:\/\/github\.com\/users\/[^/\s]+\/projects\/\d+(?:[?#/\s)]|$)/u,
      /\b(?:PVTI|DI|PVTSSF)_[A-Za-z0-9_]+\b/u,
      /\.dev-task\/data|\bdt b (?:open|gate)\b/u,
    ];
    for (const file of files) {
      const content = await readFile(join(root, file), "utf8");
      for (const pattern of privateRecords)
        expect(
          pattern.test(content),
          `${file}: private operational record`,
        ).toBe(false);
    }
  });

  it("documents structured privacy declarations without consumer callbacks", async () => {
    const sanitization = await readFile(
      join(root, "docs/sanitization.md"),
      "utf8",
    );
    const normalized = sanitization.replace(/\s+/gu, " ");

    expect(sanitization).toContain(
      '"columns": ["target_user_id", "actor_user_id"]',
    );
    expect(sanitization).toContain('"match": "any"');
    expect(sanitization).toContain('"nullBehavior": "otherwise"');
    expect(sanitization).toContain('"kind": "json-union"');
    expect(sanitization).toContain('"kind": "json-dictionary"');
    expect(sanitization).toContain('"format": "integer"');
    expect(sanitization).toContain('"minimum": -9007199254740991');
    expect(sanitization).toContain('"representation": "epoch-milliseconds"');
    expect(sanitization).toContain('"kind": "enum"');
    expect(sanitization).toContain('"values": ["contain", "cover", "custom"]');
    expect(sanitization).toContain('"kind": "validated-string"');
    expect(sanitization).toContain('"format": "portable-code"');
    expect(normalized).toContain(
      "Leading zeroes, `-0`, a leading `+`, fractions, exponents, unsafe integers, and unrelated text are rejected",
    );
    expect(normalized).toContain(
      "ISO-string and epoch-millisecond declarations may share a group",
    );
    expect(normalized).toContain(
      "Rejected values are never included in the error message",
    );
    expect(normalized).toContain(
      "Arbitrary regular expressions are not supported",
    );
    expect(normalized).toContain(
      "Arrays and objects cannot use whole-value `KEEP`",
    );
    expect(normalized).toContain(
      "A dictionary never infers that runtime keys are safe",
    );
  });

  it("documents safe configuration discovery and root relocation", async () => {
    const configuration = await readFile(
      join(root, "docs/configuration.md"),
      "utf8",
    );
    const normalized = configuration.replace(/\s+/gu, " ");

    expect(configuration).toContain(
      "infrastructure/rehearsal/rehearsal.config.mjs",
    );
    expect(configuration).toContain("npx @rehearsal-db/core init --json");
    expect(configuration).toContain("Move—do not copy");
    expect(normalized).toContain(
      "Imports resolve from the config file's own folder",
    );
    expect(normalized).toContain(
      "Rehearsal resolves those values from the project root",
    );
  });

  it("keeps generated configuration sections represented in the reference", async () => {
    const detected = {
      projectName: "contract-app",
      packageManager: "npm",
      postgresqlMigrationDirectory: "database/migrations",
      applicationCommand: "npm run dev",
      verificationCommand: "npm test",
    };
    const generated = [
      renderDetectedConfig(detected),
      renderDetectedPostgresqlConfig(detected),
    ];
    const reference = await readFile(
      join(root, "docs/configuration.md"),
      "utf8",
    );

    for (const section of [
      "schemaVersion:",
      "project:",
      "baseline:",
      "preparation:",
      "runtimePolicy:",
      "identityPolicy:",
      "containerRuntime:",
      "cleanup:",
      "dependentTargets:",
      "application:",
      "runtime:",
      "safety:",
    ]) {
      expect(generated.every((source) => source.includes(section))).toBe(true);
      expect(reference).toContain(section);
    }
    expect(generated[0]).toContain("supabase:");
    expect(generated[1]).toContain("postgresql:");
    expect(reference).toContain("supabase:");
    expect(reference).toContain("postgresql:");
  });

  it("keeps the command reference aligned with the production help text", async () => {
    const helpText = usage();
    const [
      commandReference,
      fixtureProof,
      standaloneFixtureProof,
      postgresqlFixtureProof,
      applicationSessionProof,
    ] = await Promise.all([
      readFile(join(root, "docs/commands.md"), "utf8"),
      readFile(
        join(root, "scripts/verification/fixtures/supabase.mjs"),
        "utf8",
      ),
      readFile(
        join(root, "scripts/verification/fixtures/standalone.mjs"),
        "utf8",
      ),
      readFile(
        join(root, "scripts/verification/fixtures/postgresql.mjs"),
        "utf8",
      ),
      readFile(
        join(root, "scripts/verification/scenarios/application_session.mjs"),
        "utf8",
      ),
    ]);

    for (const command of documentedCommands) {
      expect(helpText).toContain(command);
      expect(commandReference).toContain(command);
    }

    for (const machineContract of [
      '"schemaVersion": 1',
      '"status": "success"',
      "Invalid configuration",
      "Runtime dependency failure",
      "operation_cancelled",
      "OPERATION_CANCELLED",
      "SIGKILL",
      "project's installed `@rehearsal-db/core`",
      "runtimeStatus",
      "container_engine_unavailable",
      "health_check_failed",
      "activity --json",
      "stale",
      "detached process group",
    ]) {
      expect(commandReference).toContain(machineContract);
    }

    for (const command of [
      "setup",
      "doctor",
      "baseline prepare",
      "baseline create",
      "explain",
      "run --dry-run",
      "run",
      "candidates",
      "inspect baseline",
      "inspect migrations",
      "start",
      "migrate",
      "reset",
      "status",
      "stop",
      "discard",
      "cleanup",
      "verify",
    ]) {
      expect(fixtureProof).toContain(`\"${command}\"`);
    }

    expect(standaloneFixtureProof).toContain('"refresh"');
    expect(postgresqlFixtureProof).toContain("openApplicationSession");
    expect(postgresqlFixtureProof).toContain('["activity", "--json"]');
    expect(applicationSessionProof).toContain('["open", "--plain"]');
  });

  it("keeps the README brief and links complete reference navigation through its index", async () => {
    const readme = await readFile(join(root, "README.md"), "utf8");
    const index = await readFile(join(root, "docs/README.md"), "utf8");
    for (const guide of ["README", "getting-started", "tutorial", "vscode"])
      expect(readme).toContain(`docs/${guide}.md`);
    for (const guide of [
      "getting-started",
      "tutorial",
      "configuration",
      "typescript",
      "commands",
      "sanitization",
      "production-source",
      "baselines",
      "adapters",
      "security-model",
      "troubleshooting",
      "glossary",
      "roadmap",
      "standalone-workflow",
      "runtime-policies",
      "architecture",
    ]) {
      expect(index).toContain(`${guide}.md`);
    }
    // Publishing is contributor guidance, reached from CONTRIBUTING.md.
    expect(index).not.toContain("releasing.md");
  });

  it("links the contributor guides from CONTRIBUTING.md", async () => {
    const contributing = await readFile(join(root, "CONTRIBUTING.md"), "utf8");
    const links = [
      ...contributing.matchAll(/(?<!!)\[[^\]]+\]\(([^)#]+)(?:#[^)]*)?\)/gu),
    ].map(([, link]) => link);

    expect(links).toEqual(
      expect.arrayContaining([
        "docs/architecture.md",
        "docs/releasing.md",
        "SECURITY.md",
      ]),
    );
    for (const link of links.filter((value) => !/^[a-z]+:/u.test(value)))
      await expect(access(join(root, link))).resolves.toBeUndefined();
  });

  it("does not contain broken local Markdown links", async () => {
    const rootFiles = (await readdir(root))
      .filter((file) => file.endsWith(".md"))
      .map((file) => join(root, file));
    const guideFiles = (await readdir(join(root, "docs")))
      .filter((file) => file.endsWith(".md"))
      .map((file) => join(root, "docs", file));

    for (const file of [...rootFiles, ...guideFiles]) {
      const markdown = await readFile(file, "utf8");
      const links = [...markdown.matchAll(/(?<!!)\[[^\]]+\]\(([^)]+)\)/gu)].map(
        ([, link]) => link,
      );

      for (const link of links) {
        if (/^(?:https?:|mailto:|#)/u.test(link)) continue;
        const localPath = link.split("#", 1)[0].replace(/^<|>$/gu, "");
        await expect(access(resolve(dirname(file), localPath))).resolves.toBe(
          undefined,
        );
      }
    }
  });

  it("installs the current release through npm's default distribution tag", async () => {
    const [readme, gettingStarted] = await Promise.all([
      readFile(join(root, "README.md"), "utf8"),
      readFile(join(root, "docs/getting-started.md"), "utf8"),
    ]);
    const installCommand = "npm install --save-dev @rehearsal-db/core";

    expect(readme).toContain(installCommand);
    expect(gettingStarted).toContain(installCommand);
  });

  it("runs Rehearsal through its scoped package name, never an unrelated `rehearsal` package", async () => {
    // Without a local install, `npx rehearsal` resolves the unrelated npm package
    // named `rehearsal`, and npm installs it without asking in CI or without a TTY.
    const deleted = new Set(
      execFileSync("git", ["ls-files", "-z", "--deleted"], {
        cwd: root,
        encoding: "utf8",
      }).split("\0"),
    );
    const files = execFileSync(
      "git",
      [
        "ls-files",
        "-z",
        "--",
        "*.md",
        ".github/ISSUE_TEMPLATE",
        "src",
        "scripts",
        "installers",
        "types",
      ],
      { cwd: root, encoding: "utf8" },
    )
      .split("\0")
      .filter(
        (file) =>
          file &&
          !deleted.has(file) &&
          file !== "CHANGELOG.md" &&
          !/(?:^|\/)notes\//u.test(file),
      );
    const unscopedRunner =
      /\b(?:npx|npm\s+exec|pnpm\s+dlx|yarn\s+dlx|bunx)(?:\s+--?[\w=-]+)*\s+rehearsal(?![\w@/-])/u;
    const explanation =
      "a bare `npx rehearsal` can fetch an unrelated npm package";
    const gettingStarted = await readFile(
      join(root, "docs/getting-started.md"),
      "utf8",
    );

    expect(gettingStarted).toContain(explanation);
    expect(files).toEqual(
      expect.arrayContaining([
        "README.md",
        "docs/commands.md",
        ".github/ISSUE_TEMPLATE/bug.yml",
      ]),
    );
    for (const file of files) {
      const content = await readFile(join(root, file), "utf8");
      expect(
        unscopedRunner.test(content.replace(explanation, "")),
        `${file}: use npx @rehearsal-db/core`,
      ).toBe(false);
    }
  });

  it("warns that other extensions' migration run links bypass the sandbox", async () => {
    const guide = await readFile(join(root, "docs/vscode.md"), "utf8");

    expect(guide).toContain("**Run on active connection**");
    expect(guide).toMatch(
      /which may be a real database, not Rehearsal's sandbox\. Use \*\*Rehearse This Migration\*\*\s+or the dashboard to rehearse\./u,
    );
  });

  it("gives released VSIX users a direct install path without contributor prerequisites", async () => {
    const guide = await readFile(join(root, "docs/vscode.md"), "utf8");

    expect(guide).toContain(
      "https://github.com/Ddupasquier/rehearsal-vscode/releases",
    );
    expect(guide).not.toContain("rehearsal-vscode/releases/latest");
    expect(guide).toContain("SHA256SUMS");
    expect(guide).toContain("Install from VSIX");
    expect(guide).toContain("Rehearsal: Open Dashboard");
    expect(guide).toContain("You do not need the extension source repository.");
    expect(guide).not.toContain("Test Lab");
    expect(guide).not.toContain(
      "Public purchase and download instructions will appear here only after",
    );
    expect(guide).toContain("rehearsal-vscode/releases/tag/v1.4.5");
    expect(guide).toContain("rehearsal-vscode/blob/v1.4.5/LICENSE");
    expect(guide).toContain(
      "marketplace.visualstudio.com/items?itemName=rehearsal-db.rehearsal-db",
    );
    expect(guide).toContain("rehearsal-db-1.4.5.vsix");
    expect(guide).toContain("independent version numbers");
    expect(guide).toContain("capabilities.md#published-release-snapshot");
    expect(guide).toContain("configuration.md");
    expect(guide).toContain("@id:rehearsal-db.rehearsal");
    expect(guide).toContain("Explicitly uninstall the legacy extension");
    expect(guide).toContain("Developer: Reload Window");
    expect(guide).toMatch(
      /free indefinitely for personal or commercial development/u,
    );
    expect(guide).toMatch(
      /No account, payment card, purchase, trial period, or license activation is required/u,
    );
    expect(guide).not.toMatch(/14-day\s+evaluation/u);
    expect(guide).toContain("SHA-256");
    expect(guide).toContain("initially unchecked choices");
    expect(guide).toContain("Manual updating stays available");
    expect(guide).toContain("Support is best effort");
    const normalized = guide.replace(/\s+/gu, " ");
    expect(normalized).toContain(
      "native Windows inspection and foreground actions refuse before launching a child process",
    );
    expect(guide).toContain(
      "getting-started.md#windows-use-a-wsl-2-linux-workspace",
    );
    expect(normalized).toContain(
      "Install the extension into the Linux extension host",
    );
    expect(normalized).toContain("WSL compatibility remains a preview");
    expect(normalized).toContain(
      "Browser-based VS Code, Codespaces, SSH and Dev Containers have no end-to-end support claim",
    );
    expect(guide).toContain("extension-guide.md");
  });

  it("keeps the beginner journey aligned with the guide labels", async () => {
    const [gettingStarted, cliEntrySource, guidedSource] = await Promise.all([
      readFile(join(root, "docs/getting-started.md"), "utf8"),
      readFile(cliEntryPath, "utf8"),
      readFile(join(root, "dist/src/cli/guided.mjs"), "utf8"),
    ]);
    const cliSource = `${cliEntrySource}\n${guidedSource}`;

    for (const action of [
      "Set the stage",
      "Draft a first baseline",
      "Prepare the script",
      "Review the script",
      "Create the baseline",
      "Run a rehearsal",
      "Open the sandbox app",
    ]) {
      expect(gettingStarted).toContain(action);
      expect(cliSource).toContain(action);
    }
  });

  it("keeps beginner baseline examples parseable", async () => {
    const baselineGuide = await readFile(
      join(root, "docs/baselines.md"),
      "utf8",
    );
    const documentedJson = [
      ...baselineGuide.matchAll(/```json\n([\s\S]*?)\n```/gu),
    ].map(([, source]) => JSON.parse(source));

    expect(documentedJson).toHaveLength(3);
    expect(documentedJson[0]).toMatchObject({
      table: "widgets",
      row: { id: 1 },
    });
    expect(documentedJson[1]).toMatchObject({
      schema: "app_api",
      table: "publication_products",
    });
    expect(documentedJson[2][0]).toMatchObject({
      version: "20260101000000",
      name: "create_widgets",
    });
  });

  it("runs the tutorial from the downloadable example on the published Core", async () => {
    const sample = join(root, "examples/postgresql-tutorial");
    const read = (path) => readFile(join(sample, path), "utf8");
    const [
      tutorial,
      capabilities,
      manifest,
      samplePackage,
      config,
      policy,
      ledger,
      records,
      firstMigration,
    ] = await Promise.all([
      readFile(join(root, "docs/tutorial.md"), "utf8"),
      readFile(join(root, "docs/capabilities.md"), "utf8"),
      readFile(join(root, "package.json"), "utf8").then(JSON.parse),
      read("package.json").then(JSON.parse),
      read("rehearsal.config.mjs"),
      read("rehearsal/sanitization-policy.json").then(JSON.parse),
      read("rehearsal/migration-ledger.json").then(JSON.parse),
      read("rehearsal/sanitized-data.ndjson"),
      read("database/migrations/20260101000000_create_widgets.sql"),
    ]);

    // No engine checkout, local build or test fixture.
    for (const internal of [
      "git clone",
      "npm run build",
      "--install-links",
      "tests/fixtures",
    ])
      expect(tutorial).not.toContain(internal);
    expect(tutorial).toContain(
      "curl -fsSL https://github.com/Ddupasquier/rehearsal-db/archive/refs/heads/main.tar.gz |",
    );
    expect(tutorial).toContain(
      "tar -xz --strip-components=2 rehearsal-db-main/examples/postgresql-tutorial",
    );

    // The example installs exactly the published Core and never ships in it.
    const published = /^\| Core CLI +\| \*\*(\d+\.\d+\.\d+)\*\* +\|/mu.exec(
      capabilities,
    )?.[1];
    expect(published).toMatch(/^\d+\.\d+\.\d+$/u);
    expect(samplePackage.devDependencies).toEqual({
      "@rehearsal-db/core": published,
    });
    expect(samplePackage.dependencies).toBeUndefined();
    expect(manifest.files.some((entry) => entry.includes("examples"))).toBe(
      false,
    );

    // The runtime ID, port and image are the ones the tutorial names.
    const projectId = /projectId: "([^"]+)"/u.exec(config)?.[1];
    const port = /databasePort: (\d+)/u.exec(config)?.[1];
    const image = /image: "([^"]+)"/u.exec(config)?.[1];
    expect(tutorial.replace(/\s+/gu, " ")).toContain(
      `runtime ID \`${projectId}\` and port \`${port}\``,
    );
    expect(tutorial).toContain(`docker pull ${image}\n`);

    // The cutoff is the ledger's last migration; exactly one file follows it.
    const cutoff = policy.migrationCutoff;
    expect(ledger.at(-1).version).toBe(cutoff);
    expect(ledger[0].statements).toEqual([
      firstMigration.trim().replace(/;$/u, ""),
    ]);
    expect(tutorial).toContain(`\`${cutoff}\``);
    const migrations = (
      await readdir(join(sample, "database/migrations"))
    ).sort();
    const candidates = migrations.filter((file) => file.slice(0, 14) > cutoff);
    expect(candidates).toEqual(["20260101000100_add_widget_description.sql"]);
    expect(tutorial).toContain(`\n${candidates[0]}\n`);

    // Every copied file exists and lands after the existing migrations.
    const copies = [...tutorial.matchAll(/^cp (\S+) (\S+)$/gmu)];
    expect(copies).toHaveLength(2);
    for (const [, from, to] of copies) {
      await expect(access(join(sample, from))).resolves.toBeUndefined();
      expect(to).toMatch(/^database\/migrations\/\d{14}_[a-z_]+\.sql$/u);
      expect(to.slice(20, 34) > migrations.at(-1).slice(0, 14)).toBe(true);
    }

    // Every sample row is fictional and covered column by column by the policy.
    for (const line of records.trim().split("\n")) {
      const { schema = "public", table, row } = JSON.parse(line);
      const declared = policy.tables.find(
        (entry) =>
          entry.name === table && (entry.schema ?? "public") === schema,
      );
      expect(declared, `${schema}.${table}`).toBeDefined();
      expect(Object.keys(row).sort()).toEqual(
        declared.columns.map(({ name }) => name).sort(),
      );
    }
    for (const file of await readdir(sample, { recursive: true })) {
      if (!/\.(?:md|mjs|json|ndjson|sql)$/u.test(file)) continue;
      expect(await read(file), file).not.toMatch(/blendcalc|\/Users\//iu);
    }

    // Each Rehearsal command the tutorial runs exists in the CLI.
    const helpText = usage();
    const commands = [
      ...tutorial.matchAll(/npx --no-install @rehearsal-db\/core ([a-z]+)/gu),
    ].map(([, command]) => command);
    expect(commands.length).toBeGreaterThanOrEqual(6);
    for (const command of commands)
      expect(helpText).toMatch(new RegExp(`^  ${command}\\b`, "mu"));
  });

  it("respects user-owned container runtime capacity", async () => {
    const [runtimeSource, cleanupSource, configuration] = await Promise.all([
      readFile(
        join(root, "dist/src/targets/supabase/supabase_environment.mjs"),
        "utf8",
      ),
      readFile(join(root, "dist/src/runtime/resources/cleanup.mjs"), "utf8"),
      readFile(join(root, "docs/configuration.md"), "utf8"),
    ]);

    expect(runtimeSource).toContain('runLocalCommand("colima", ["start"]');
    expect(runtimeSource).not.toContain('"--disk"');
    expect(runtimeSource).not.toContain('"--memory"');
    expect(cleanupSource).toContain('"ls", "--all", "--quiet"');
    expect(cleanupSource).not.toMatch(
      /(?:system|image|container|volume) prune/u,
    );
    expect(cleanupSource).not.toContain('"--force"');
    expect(cleanupSource).toContain("exact --confirm-cleanup digest");
    expect(configuration).toContain("autoStartColima");
    expect(configuration).toContain("stopOwnedColimaWhenIdle");
    expect(configuration).toContain("stop-after-run");
    expect(configuration).toContain("stop-on-application-exit");
    expect(configuration).toContain("retainBaselineGenerations");
  });

  it("keeps remote exact-artifact verification manually opt-in and read-only", async () => {
    const workflow = await readFile(
      join(root, ".github/workflows/verify.yml"),
      "utf8",
    );
    const remoteJob = workflow.slice(workflow.indexOf("\n  exact-release:"));
    const manifest = JSON.parse(
      await readFile(join(root, "package.json"), "utf8"),
    );

    expect(manifest.scripts["release:verify"]).toBe(
      "npm run build && node scripts/verification/release_gate.mjs",
    );
    expect(workflow).toContain("exact_release:");
    expect(workflow).toContain("default: false");
    expect(remoteJob).toContain(
      "if: github.event_name == 'workflow_dispatch' && inputs.exact_release",
    );
    expect(remoteJob).toContain("timeout-minutes: 45");
    expect(remoteJob).toContain("contents: read");
    expect(remoteJob).toContain("persist-credentials: false");
    expect(remoteJob).toContain("cancel-in-progress: false");
    expect(remoteJob).toContain("npm run release:verify");
    expect(remoteJob).toContain("npm audit --omit=dev --audit-level=high");
    expect(remoteJob).toMatch(/actions\/upload-artifact@[0-9a-f]{40} # v7\./u);
    expect(remoteJob).toContain("retention-days: 7");
    expect(remoteJob).toContain("test-results/release-gate/*/candidate.tgz");
    expect(remoteJob).toContain("test-results/release-gate/*/acceptance.json");
    expect(remoteJob).toContain("test-results/release-gate/*/acceptance.md");
    expect(remoteJob).not.toContain("environment: npm");
    expect(remoteJob).not.toContain("id-token: write");
    expect(remoteJob).not.toContain("npm publish");
    expect(remoteJob).not.toContain("secrets.");
    expect(remoteJob).not.toContain("NODE_AUTH_TOKEN");
    expect(remoteJob).not.toContain("BLENDCALC_ALLOW_RESOURCE_PRESSURE");
  });

  it("keeps npm publication behind an exact-artifact human gate", async () => {
    const [workflow, releaseGuide, manifest] = await Promise.all([
      readFile(join(root, ".github/workflows/publish.yml"), "utf8"),
      readFile(join(root, "docs/releasing.md"), "utf8"),
      readFile(join(root, "package.json"), "utf8").then(JSON.parse),
    ]);
    const normalizedReleaseGuide = releaseGuide.replace(/\s+/gu, " ");
    const prepareJob = workflow.slice(
      workflow.indexOf("\n  prepare:"),
      workflow.indexOf("\n  publish:"),
    );
    const syncTagsJob = workflow.slice(workflow.indexOf("\n  sync-tags:"));

    expect(workflow).toContain("environment: npm");
    expect(workflow).toMatch(/actions\/upload-artifact@[0-9a-f]{40} # v7\./u);
    expect(workflow).toMatch(/actions\/download-artifact@[0-9a-f]{40} # v8\./u);
    expect(workflow).toContain("sha256sum --check --strict");
    expect(workflow).toContain("git merge-base --is-ancestor HEAD origin/main");
    expect(workflow).toContain('test "$RELEASE_TAG" = "v$PACKAGE_VERSION"');
    expect(workflow).toContain(
      'scripts/release/channel.mjs "$PACKAGE_VERSION" "$RELEASE_PRERELEASE"',
    );
    expect(workflow).toContain('test "$PACKAGE_PRIVATE" = "false"');
    expect(workflow).toContain(
      '--access public --tag "$PUBLISH_TAG" --provenance',
    );
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).toContain("npm install --global npm@11.21.0");
    expect(workflow).toContain(
      'npm dist-tag add "$PACKAGE_NAME@$PACKAGE_VERSION" beta',
    );
    expect(workflow).toContain(
      'npm dist-tag add "$PACKAGE_NAME@$PACKAGE_VERSION" latest',
    );
    expect(workflow).toContain(
      'import { releaseTagsMatch } from "./scripts/release/channel.mjs"',
    );
    expect(workflow).toContain(
      'import { shouldUpdateLatest } from "./scripts/release/channel.mjs"',
    );
    expect(syncTagsJob).toContain("github.ref == 'refs/heads/main'");
    expect(syncTagsJob).toContain(
      `PACKAGE_VERSION="$(node -p "require('./package.json').version")"`,
    );
    expect(syncTagsJob).not.toContain("npm publish");
    expect(workflow).toContain('REGISTRY_SHA1="$(npm view');
    expect(workflow).toContain("for attempt in {1..36}");
    expect(workflow).toContain("after six minutes");
    expect(prepareJob).not.toContain("npm publish");
    expect(manifest.publishConfig).toEqual({
      access: "public",
      provenance: true,
    });
    expect(manifest.private).toBe(false);
    expect(workflow).not.toContain("NPM_TOKEN");
    expect(workflow).not.toContain("NODE_AUTH_TOKEN");
    expect(releaseGuide).toContain("Trusted publication boundary");
    expect(normalizedReleaseGuide).toContain(
      "ordinary GitHub approval is the publication authorization",
    );
    expect(normalizedReleaseGuide).toContain(
      "Authorize publication once, in the protected `npm` deployment review",
    );
    expect(normalizedReleaseGuide).toContain("Comments are optional.");
    expect(normalizedReleaseGuide).not.toMatch(
      /chat approval|secret phrase|pasted block/iu,
    );
    expect(normalizedReleaseGuide).toContain(
      "short-lived GitHub OIDC identity",
    );
    expect(normalizedReleaseGuide).toContain("does not read an npm token");
    expect(normalizedReleaseGuide).toContain(
      "the npm package page and the ordinary `npm install @rehearsal-db/core` command current",
    );
    expect(normalizedReleaseGuide).toContain(
      "it cannot publish a package or select a different version",
    );
  });

  it("states the initial support and product boundaries without overclaiming", async () => {
    const [readme, configuration, manifest] = await Promise.all([
      readFile(join(root, "README.md"), "utf8"),
      readFile(join(root, "docs/configuration.md"), "utf8"),
      readFile(join(root, "package.json"), "utf8").then(JSON.parse),
    ]);

    expect(readme.replace(/\s+/gu, " ")).toContain("not a backup system");
    expect(readme).toContain("Hosted database URLs");
    expect(readme).toContain("Intentionally rejected");
    expect(readme).toContain("MongoDB, SQL Server");
    expect(configuration).toContain(
      "ordinary ESM JavaScript with generated TypeScript",
    );
    expect(manifest.description).toContain(
      "PostgreSQL, Supabase, SQLite, MySQL and MariaDB migrations",
    );
  });
});
