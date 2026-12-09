import { describe, expect, it } from "vitest";
import { renderDiscovery } from "../../../../dist/src/cli/presentation/renderers.mjs";

const result = (configuration) => ({
  schemaVersion: 1,
  project: { name: "fixture", packageManifest: "present" },
  detected: [
    {
      category: "detected",
      id: "database.migrationDirectories",
      label: "Migration directories",
      value: ["migrations", "db/migrations"],
      evidence: [{ kind: "file", source: "migrations", detail: "present" }],
    },
    {
      category: "detected",
      id: "container.options",
      label: "Local engine options",
      value: [],
      evidence: [],
    },
  ],
  suggested: [
    {
      category: "suggested",
      id: "database.target",
      label: "Database target",
      value: "postgresql",
      confidence: "high",
      review: "Confirm the services this project needs.",
      evidence: [],
    },
  ],
  decisions: [
    {
      category: "decision",
      id: "application.startCommand",
      label: "Application start command",
      value: "Not detected",
      question: "Which command starts the application locally?",
      reason: "No script.",
      evidence: [],
      configPath: "application.startCommand",
    },
  ],
  configuration: {
    activePath: null,
    discoveredPaths: [],
    fields: [],
    ...configuration,
  },
  safety: {
    projectCodeExecuted: false,
    environmentFilesRead: false,
    databaseContacted: false,
    containerEngineStarted: false,
  },
});

describe("discover's human output", () => {
  it("names each finding with its value, confidence and question", () => {
    const text = renderDiscovery(result({ state: "missing" }));
    expect(text.split("\n")).toEqual([
      "PROJECT PROFILE — READ ONLY",
      "",
      "Detected",
      "  Migration directories: migrations, db/migrations",
      "  Local engine options: none",
      "",
      "Suggested (review before using)",
      "  Database target: postgresql (high confidence). Confirm the services this project needs.",
      "",
      "Your decision",
      "  Application start command: Which command starts the application locally?",
      "",
      "Configuration: missing",
      "",
      "Next: run rehearsal setup to preview a configuration for this project. Use rehearsal discover --json for the evidence behind each item.",
    ]);
    expect(text).not.toContain("Detected: 2");
  });

  it("points an existing or ambiguous configuration to its next step", () => {
    expect(
      renderDiscovery(
        result({
          state: "present_unvalidated",
          activePath: "rehearsal.config.mjs",
          discoveredPaths: ["rehearsal.config.mjs"],
        }),
      ),
    ).toContain(
      "Configuration: present unvalidated (rehearsal.config.mjs)\n\nNext: run rehearsal doctor",
    );
    expect(
      renderDiscovery(
        result({
          state: "ambiguous",
          discoveredPaths: [
            "rehearsal.config.mjs",
            "infrastructure/rehearsal/rehearsal.config.mjs",
          ],
        }),
      ),
    ).toContain(
      "Next: keep one of rehearsal.config.mjs, infrastructure/rehearsal/rehearsal.config.mjs, then run rehearsal doctor.",
    );
  });
});
