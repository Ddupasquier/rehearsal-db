import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const boundary = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("node:child_process", async (original) => ({
  ...(await original()),
  spawnSync: () => ({ status: 1, stdout: "", stderr: "", error: undefined }),
}));
vi.mock("../../../../dist/src/shared/host_platform.mjs", () => ({
  inspectHostPlatform: async () => ({ supported: true, detail: "synthetic" }),
}));
vi.mock("../../../../dist/src/runtime/engines/engine_discovery.mjs", () => ({
  inspectContainerEngineOptions: async () => ({ options: [] }),
}));
vi.mock("../../../../dist/src/project/configuration.mjs", async (original) => ({
  ...(await original()),
  loadRehearsalConfig: boundary.load,
}));
import { runRehearsalDoctor } from "../../../../dist/src/runtime/lifecycle/plan.mjs";
import { createAndActivateBaseline } from "../../../../dist/src/baseline/artifact.mjs";

const GENERATION = "20260101T000000Z-bbbbbbbbbbbb";
const CUTOFF = "20260101000000";
const HISTORICAL = {
  filename: `${CUTOFF}_create_widgets.sql`,
  content: "create table widgets(id integer);\n",
};

let root;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "doctor-count-wording-"));
  boundary.load.mockResolvedValue({
    projectRoot: root,
    paths: {
      artifactDirectory: join(root, ".rehearsal"),
      migrationDirectory: join(root, "migrations"),
      sanitizationPolicy: join(root, "rehearsal", "sanitization-policy.json"),
      runtimeWorkdir: root,
      serviceEnvironment: join(root, "service"),
      identityPolicy: null,
    },
    config: {
      project: { name: "synthetic" },
      runtime: {
        target: "postgresql",
        projectId: "synthetic",
        ports: { database: 58322 },
      },
      postgresql: { image: "postgres:17-alpine" },
      application: { startCommand: "npm run dev", proofCommand: "npm test" },
      lifecycle: {
        run: "stop-after-run",
        open: "stop-on-application-exit",
        openIdleTimeoutSeconds: null,
      },
      cleanup: { retainBaselineGenerations: 1 },
      preparation: null,
      safety: {
        blockedEnvironmentVariables: [],
        hostedAccess: "disabled",
        outboundNetwork: "deny",
        authenticationProviders: [],
      },
    },
  });
});
afterEach(async () => {
  vi.clearAllMocks();
  await rm(root, { recursive: true, force: true });
});

/** A reviewed project with the given number of tables, baseline rows and candidates. */
const project = async ({ tables = 1, rows = 1, candidates = 0 }) => {
  const names = Array.from(
    { length: tables },
    (_, index) => `widgets_${index}`,
  );
  const policySource = `${JSON.stringify({
    policyVersion: 1,
    migrationCutoff: CUTOFF,
    tables: names.map((name) => ({
      name,
      sourceRows: "STREAM AND SANITIZE",
      columns: [
        {
          name: "id",
          action: "KEEP",
          generated: "NEVER",
          identity: "NO",
          foreignKey: null,
        },
      ],
    })),
  })}\n`;
  await mkdir(join(root, "migrations"));
  await mkdir(join(root, "rehearsal"));
  await writeFile(
    join(root, "rehearsal", "sanitization-policy.json"),
    policySource,
  );
  await writeFile(
    join(root, "migrations", HISTORICAL.filename),
    HISTORICAL.content,
  );
  for (let index = 1; index <= candidates; index += 1)
    await writeFile(
      join(
        root,
        "migrations",
        `2026010100${String(index).padStart(2, "0")}00_change.sql`,
      ),
      `alter table widgets_0 add column note_${index} text;\n`,
    );
  await createAndActivateBaseline({
    artifactRoot: join(root, ".rehearsal"),
    generationId: GENERATION,
    records: Array.from({ length: rows }, (_, index) => ({
      table: names[0],
      row: { id: index + 1 },
    })),
    metadata: {
      migrationCutoff: CUTOFF,
      migrationHistorySha256: "a".repeat(64),
      sanitizationPolicySha256: createHash("sha256")
        .update(policySource)
        .digest("hex"),
    },
    expectedTables: names,
    migrationFiles: [HISTORICAL],
  });
  const { checks } = await runRehearsalDoctor({ projectRoot: root });
  return (id) => checks.find((entry) => entry.id === id);
};

it.each([
  [1, "1 table classification"],
  [2, "2 table classifications"],
])("counts %i reviewed table in the right number", async (tables, expected) => {
  const check = await project({ tables });
  expect(check("sanitization-policy")).toMatchObject({
    status: "pass",
    detail: `${expected} reviewed through ${CUTOFF}`,
  });
});

it.each([
  [0, "0 rows"],
  [1, "1 row"],
  [2, "2 rows"],
])("counts %i baseline rows in the right number", async (rows, expected) => {
  const check = await project({ rows });
  expect(check("baseline")).toMatchObject({
    status: "pass",
    detail: `${GENERATION}; ${expected}; checksums verified`,
  });
});

it.each([
  [0, "0 candidates"],
  [1, "1 candidate"],
  [2, "2 candidates"],
])("counts %i candidates in the right number", async (candidates, expected) => {
  const check = await project({ candidates });
  const history = check("migration-history");
  expect(history).toMatchObject({ status: "pass" });
  expect(history.detail).toMatch(
    new RegExp(`^1 represented; ${expected}; digest [0-9a-f]{64}$`),
  );
});
