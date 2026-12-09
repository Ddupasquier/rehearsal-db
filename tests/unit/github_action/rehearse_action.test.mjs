import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { mkdirSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ActionInputError,
  candidateSet,
  codeSpan,
  formatOutputs,
  markdownProse,
  markdownText,
  readInputs,
  renderSummary,
  resolveCore,
  runAction,
  versionAtLeast,
  workflowCommandText,
} from "../../../github-action/rehearse.mjs";
import { materializeTrySample } from "../../../dist/src/cli/try/try_sample.mjs";
import { QUALIFIED_SQLITE_VERSIONS } from "../../../dist/src/targets/sqlite/sqlite_qualification.mjs";

const repositoryRoot = fileURLToPath(new URL("../../..", import.meta.url));
const directories = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});
const directory = async (prefix) => {
  const path = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  directories.push(path);
  return path;
};

const inputs = (overrides = {}) => ({
  REHEARSAL_ACTION_RECORDS: "rehearsal/records.ndjson",
  REHEARSAL_ACTION_LEDGER: "rehearsal/ledger.json",
  REHEARSAL_ACTION_CONFIG: "",
  REHEARSAL_ACTION_CORE_VERSION: "",
  ...overrides,
});

const fakeProject = async (
  version = "2.7.0",
  bin = "dist/src/cli/rehearsal.mjs",
) => {
  const root = await directory("rehearsal-action-project-");
  const packageRoot = join(root, "node_modules/@rehearsal-db/core");
  await mkdir(packageRoot, { recursive: true });
  await writeFile(
    join(packageRoot, "package.json"),
    JSON.stringify({
      name: "@rehearsal-db/core",
      version,
      bin: { rehearsal: bin },
    }),
  );
  return root;
};

const candidateData = (files) => ({
  candidateSha256: "c".repeat(64),
  candidateCount: files.length,
  candidates: files.map((filename) => ({
    target: "primary",
    filename,
    sha256: "a".repeat(64),
  })),
});

/** A scripted Core: each command returns its fixed exit code and envelope. */
const scriptedCore = (responses) => {
  const calls = [];
  const run = async (_bin, args) => {
    calls.push(args);
    const key = args[0] === "baseline" ? "baseline" : args[0];
    return responses[key] ?? { exitCode: 0, envelope: { data: {} } };
  };
  return { run, calls };
};

const actionFiles = async () => {
  const root = await directory("rehearsal-action-files-");
  const summary = join(root, "summary.md");
  const output = join(root, "output.txt");
  await writeFile(summary, "");
  await writeFile(output, "");
  return {
    environment: (overrides = {}) => ({
      ...inputs(overrides),
      GITHUB_STEP_SUMMARY: summary,
      GITHUB_OUTPUT: output,
    }),
    summary: () => readFile(summary, "utf8"),
    outputs: async () => {
      const text = await readFile(output, "utf8");
      const values = {};
      for (const match of text.matchAll(
        /^([a-z0-9-]+)<<(REHEARSAL_[a-f0-9]+)\n([\s\S]*?)\n\2$/gmu,
      ))
        values[match[1]] = match[3];
      return values;
    },
  };
};

describe("GitHub Action inputs", () => {
  it("accepts project-relative records, ledger, config and an exact Core version", () => {
    expect(
      readInputs(
        inputs({
          REHEARSAL_ACTION_CONFIG: "apps/web/rehearsal.config.mjs",
          REHEARSAL_ACTION_CORE_VERSION: "2.7.0",
        }),
      ),
    ).toEqual({
      records: "rehearsal/records.ndjson",
      ledger: "rehearsal/ledger.json",
      config: "apps/web/rehearsal.config.mjs",
      coreVersion: "2.7.0",
    });
  });

  it.each([
    [{ REHEARSAL_ACTION_RECORDS: "" }, "Set the records input."],
    [{ REHEARSAL_ACTION_LEDGER: "/etc/ledger.json" }, "project-relative path"],
    [
      { REHEARSAL_ACTION_RECORDS: "../outside.ndjson" },
      "stay inside the project",
    ],
    [{ REHEARSAL_ACTION_CONFIG: "a/../../b.mjs" }, "stay inside the project"],
    [{ REHEARSAL_ACTION_CORE_VERSION: "^2.7.0" }, "exact version"],
    [{ REHEARSAL_ACTION_CORE_VERSION: "latest" }, "exact version"],
  ])("refuses %j", (overrides, message) => {
    expect(() => readInputs(inputs(overrides))).toThrow(ActionInputError);
    expect(() => readInputs(inputs(overrides))).toThrow(message);
  });

  it("compares release versions", () => {
    expect(versionAtLeast("2.7.0", "2.7.0")).toBe(true);
    expect(versionAtLeast("2.10.0", "2.7.0")).toBe(true);
    expect(versionAtLeast("3.0.0-rc.1", "2.7.0")).toBe(true);
    expect(versionAtLeast("2.6.9", "2.7.0")).toBe(false);
  });
});

describe("GitHub Action output formatting", () => {
  it("keeps every output value from adding another output", () => {
    expect(
      formatOutputs(
        { "result-line": "a\nmalicious=1", outcome: "failed" },
        "abc",
      ),
    ).toBe(
      "result-line<<REHEARSAL_abc\na\nmalicious=1\nREHEARSAL_abc\noutcome<<REHEARSAL_abc\nfailed\nREHEARSAL_abc\n",
    );
    expect(() =>
      formatOutputs({ outcome: "x REHEARSAL_abc" }, "abc"),
    ).toThrow();
  });

  it("escapes Markdown, table cells and workflow commands", () => {
    expect(markdownText("a|b *c*\n<d>")).toBe("a\\|b \\*c\\* \\<d\\>");
    expect(codeSpan("x|y`z")).toBe("`x\\|y z`");
    expect(workflowCommandText("50% done\r\nnext")).toBe(
      "50%25 done%0D%0Anext",
    );
  });

  it("keeps Core's command spans as code and escapes everything else", () => {
    expect(
      markdownProse(
        "Fix a_b.sql. Then rehearse again with `npx @rehearsal-db/core run`; it restores the baseline first.",
      ),
    ).toBe(
      "Fix a\\_b.sql. Then rehearse again with `npx @rehearsal-db/core run`; it restores the baseline first.",
    );
    // Markup inside a span stays literal code; markup outside it is escaped.
    expect(markdownProse("`<img src=x>` and <b>*bold*</b>")).toBe(
      "`<img src=x>` and \\<b\\>\\*bold\\*\\</b\\>",
    );
    // A line break cannot carry a span across lines, and a lone backtick is escaped.
    expect(markdownProse("`a\nb` then ` lone")).toBe("`a b` then \\` lone");
    expect(markdownProse("empty `` span")).toBe("empty \\`\\` span");
  });

  it("renders a failure's suggestions with their commands as code", () => {
    const summary = renderSummary({
      coreVersion: "2.7.0",
      outcome: "failed",
      line: "✗ 20260103000000_broken.sql failed · details in .rehearsal/results/run.json",
      candidates: null,
      problem: {
        title: "The rehearsal did not pass.",
        details: [
          "Fix 20260103000000_broken.sql. Then rehearse again with `npx @rehearsal-db/core run`; it restores the baseline first.",
        ],
      },
    });
    expect(summary).toContain(
      "**✗ 20260103000000\\_broken.sql failed · details in .rehearsal/results/run.json**",
    );
    expect(summary).toContain(
      "- Fix 20260103000000\\_broken.sql. Then rehearse again with `npx @rehearsal-db/core run`; it restores the baseline first.",
    );
    expect(summary).not.toContain("\\`");
  });

  it("summarizes the rehearsed set with its digest", () => {
    const summary = renderSummary({
      coreVersion: "2.7.0",
      outcome: "passed",
      line: "✓ Rehearsed 1 migration · proof passed (npm test) · 3s",
      candidates: candidateSet(candidateData(["20261201000000_add|pipes.sql"])),
      problem: null,
    });
    expect(summary).toContain("**✓ Rehearsed 1 migration");
    expect(summary).toContain(`candidate digest \`${"c".repeat(64)}\``);
    expect(summary).toContain(
      "| primary | `20261201000000_add\\|pipes.sql` | `aaaaaaaaaaaa` |",
    );
  });

  it("refuses an inconsistent candidate list", () => {
    expect(() =>
      candidateSet({ ...candidateData(["a.sql"]), candidateCount: 2 }),
    ).toThrow("unreadable candidate list");
    expect(() =>
      candidateSet({ ...candidateData(["a.sql"]), candidateSha256: "x" }),
    ).toThrow("unreadable candidate list");
  });
});

describe("GitHub Action Core resolution", () => {
  it("uses the project's installed Core and its CLI entry", async () => {
    const root = await fakeProject();
    expect(resolveCore({ projectRoot: root, coreVersion: null })).toEqual({
      version: "2.7.0",
      bin: join(
        root,
        "node_modules/@rehearsal-db/core/dist/src/cli/rehearsal.mjs",
      ),
    });
  });

  it("installs the pinned version only when the project has no Core", async () => {
    const root = await directory("rehearsal-action-empty-");
    const installed = [];
    const install = (projectRoot, version) => {
      installed.push(version);
      const packageRoot = join(projectRoot, "node_modules/@rehearsal-db/core");
      mkdirSync(packageRoot, { recursive: true });
      writeFileSync(
        join(packageRoot, "package.json"),
        JSON.stringify({
          name: "@rehearsal-db/core",
          version,
          bin: { rehearsal: "dist/src/cli/rehearsal.mjs" },
        }),
      );
    };
    expect(() =>
      resolveCore({ projectRoot: root, coreVersion: null, install }),
    ).toThrow("does not install @rehearsal-db/core");
    expect(installed).toEqual([]);
    expect(
      resolveCore({ projectRoot: root, coreVersion: "2.7.0", install }).version,
    ).toBe("2.7.0");
    resolveCore({ projectRoot: root, coreVersion: "2.7.0", install });
    expect(installed).toEqual(["2.7.0"]);
  });
});

describe("GitHub Action Core refusals", () => {
  it("refuses Core releases without a saved result", async () => {
    const root = await fakeProject("2.6.0");
    expect(() => resolveCore({ projectRoot: root, coreVersion: null })).toThrow(
      "needs Core 2.7.0 or later",
    );
  });

  it("refuses a CLI entry outside the package", async () => {
    const root = await fakeProject("2.7.0", "../../../evil.mjs");
    expect(() => resolveCore({ projectRoot: root, coreVersion: null })).toThrow(
      "no usable CLI entry",
    );
  });

  it("refuses a version that differs from core-version", async () => {
    const root = await fakeProject();
    expect(() =>
      resolveCore({ projectRoot: root, coreVersion: "2.7.1" }),
    ).toThrow("installs Core 2.7.0, but core-version is 2.7.1");
  });
});

describe("GitHub Action flow", () => {
  it("confirms exactly the listed candidate digest and reports the saved result", async () => {
    const root = await fakeProject();
    const files = await actionFiles();
    const core = scriptedCore({
      doctor: {
        exitCode: 0,
        envelope: { data: { state: "READY", checks: [] } },
      },
      candidates: {
        exitCode: 0,
        envelope: { data: candidateData(["20261201000000_add_orders.sql"]) },
      },
      run: { exitCode: 0, envelope: { status: "success" } },
      result: {
        exitCode: 0,
        envelope: {
          data: {
            state: "present",
            result: {
              outcome: "passed",
              line: "✓ Rehearsed 1 migration · proof passed (npm test) · 3s",
            },
          },
        },
      },
    });
    const exitCode = await runAction({
      environment: files.environment({
        REHEARSAL_ACTION_CONFIG: "rehearsal.config.mjs",
      }),
      projectRoot: root,
      run: core.run,
    });
    expect(exitCode).toBe(0);
    expect(core.calls).toEqual([
      [
        "baseline",
        "create",
        "--records=rehearsal/records.ndjson",
        "--ledger=rehearsal/ledger.json",
        "--config=rehearsal.config.mjs",
      ],
      ["doctor", "--config=rehearsal.config.mjs"],
      ["candidates", "--config=rehearsal.config.mjs"],
      [
        "run",
        `--confirm-candidates=${"c".repeat(64)}`,
        "--config=rehearsal.config.mjs",
      ],
      ["result", "--config=rehearsal.config.mjs"],
    ]);
    expect(await files.outputs()).toEqual({
      outcome: "passed",
      "result-line": "✓ Rehearsed 1 migration · proof passed (npm test) · 3s",
      "candidate-sha256": "c".repeat(64),
      "candidate-count": "1",
    });
  });

  it("stops before the run when doctor is not ready", async () => {
    const root = await fakeProject();
    const files = await actionFiles();
    const core = scriptedCore({
      doctor: {
        exitCode: 1,
        envelope: {
          data: {
            state: "NOT READY",
            checks: [
              { status: "pass", label: "Node.js" },
              {
                status: "fail",
                label: "Container engine",
                detail: "Docker is not running.",
                remediation: "Start Docker.",
              },
            ],
          },
        },
      },
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    let exitCode;
    let logged;
    try {
      exitCode = await runAction({
        environment: files.environment(),
        projectRoot: root,
        run: core.run,
      });
    } finally {
      logged = log.mock.calls.map(([line]) => line);
      log.mockRestore();
    }
    expect(exitCode).toBe(1);
    expect(core.calls.map((args) => args[0])).toEqual(["baseline", "doctor"]);
    const summary = await files.summary();
    expect(summary).toContain("Rehearsal is not ready to run in this job.");
    expect(summary).toContain(
      "- Container engine: Docker is not running. Start Docker.",
    );
    // The job log names the failing check too, not only the summary.
    expect(logged).toEqual([
      "Rehearsal is not ready to run in this job.",
      "- Container engine: Docker is not running. Start Docker.",
      "::error title=Rehearsal::Rehearsal is not ready to run in this job.",
    ]);
    expect((await files.outputs()).outcome).toBe("failed");
  });

  it("succeeds without running when no migrations are pending", async () => {
    const root = await fakeProject();
    const files = await actionFiles();
    const core = scriptedCore({
      doctor: {
        exitCode: 0,
        envelope: { data: { state: "READY", checks: [] } },
      },
      candidates: { exitCode: 0, envelope: { data: candidateData([]) } },
    });
    expect(
      await runAction({
        environment: files.environment(),
        projectRoot: root,
        run: core.run,
      }),
    ).toBe(0);
    expect(core.calls.map((args) => args[0])).not.toContain("run");
    expect(await files.summary()).toContain("No migrations are pending");
    expect((await files.outputs()).outcome).toBe("none");
  });

  it("keeps Core's exit code and failure details when the rehearsal fails", async () => {
    const root = await fakeProject();
    const files = await actionFiles();
    const core = scriptedCore({
      doctor: {
        exitCode: 0,
        envelope: { data: { state: "READY", checks: [] } },
      },
      candidates: {
        exitCode: 0,
        envelope: { data: candidateData(["20261201000000_add_orders.sql"]) },
      },
      run: {
        exitCode: 6,
        envelope: {
          status: "error",
          error: {
            message: "Candidate failed.",
            suggestions: ["Fix the SQL."],
          },
        },
      },
      result: {
        exitCode: 0,
        envelope: {
          data: {
            state: "present",
            result: {
              outcome: "failed",
              line: "✗ 20261201000000_add_orders.sql failed · details in .rehearsal/results/x.json",
              failure: {
                message: "Candidate failed.",
                suggestions: ["Fix the SQL."],
              },
            },
          },
        },
      },
    });
    expect(
      await runAction({
        environment: files.environment(),
        projectRoot: root,
        run: core.run,
      }),
    ).toBe(6);
    const summary = await files.summary();
    expect(summary).toContain("The rehearsal did not pass.");
    expect(summary.match(/- Candidate failed\./gu)).toHaveLength(1);
    expect(summary).toContain("- Fix the SQL.");
    expect((await files.outputs()).outcome).toBe("failed");
  });

  it("reports invalid inputs in the summary without running Core", async () => {
    const files = await actionFiles();
    const core = scriptedCore({});
    expect(
      await runAction({
        environment: files.environment({ REHEARSAL_ACTION_RECORDS: "../x" }),
        projectRoot: await fakeProject(),
        run: core.run,
      }),
    ).toBe(1);
    expect(core.calls).toEqual([]);
    expect(await files.summary()).toContain("must stay inside the project");
  });
});

const probe = new DatabaseSync(":memory:");
const qualified =
  QUALIFIED_SQLITE_VERSIONS.includes(
    probe.prepare("SELECT sqlite_version() AS v").get().v,
  ) &&
  typeof probe.setAuthorizer === "function" &&
  typeof probe.enableDefensive === "function";
probe.close();

describe.skipIf(!qualified)(
  "GitHub Action on the bundled SQLite sample",
  () => {
    it("builds the baseline from committed records and rehearses the pending migration", async () => {
      const temporary = await directory("rehearsal-action-sample-");
      const sample = await materializeTrySample({
        temporaryDirectory: temporary,
      });
      directories.push(sample.root);
      await mkdir(join(sample.projectRoot, "node_modules/@rehearsal-db"), {
        recursive: true,
      });
      await symlink(
        repositoryRoot,
        join(sample.projectRoot, "node_modules/@rehearsal-db/core"),
      );
      const files = await actionFiles();
      const exitCode = await runAction({
        projectRoot: sample.projectRoot,
        environment: {
          ...process.env,
          REHEARSAL_USER_STATE_DIRECTORY: sample.stateDirectory,
          ...files.environment({
            REHEARSAL_ACTION_RECORDS: "data/library.sqlite",
            REHEARSAL_ACTION_LEDGER: "rehearsal/sqlite-ledger.json",
          }),
        },
      });
      expect(exitCode).toBe(0);
      const outputs = await files.outputs();
      expect(outputs.outcome).toBe("passed");
      expect(outputs["candidate-count"]).toBe("1");
      expect(outputs["result-line"]).toMatch(
        /^✓ Rehearsed 1 migration · proof passed \(node proof\.mjs\)/u,
      );
      expect(await files.summary()).toContain(
        "`20260102000000_add_loan_due_dates.sql`",
      );
    }, 120_000);
  },
);
