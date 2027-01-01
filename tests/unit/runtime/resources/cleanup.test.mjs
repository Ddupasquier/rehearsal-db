import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAndActivateBaseline } from "../../../../dist/src/baseline/artifact.mjs";
import {
  applyRehearsalCleanup,
  planRehearsalCleanup,
  parsePosixDiskUsage,
  selectOlderUnusedSupabaseImages,
} from "../../../../dist/src/runtime/resources/cleanup.mjs";
import {
  readRecordedRuntimes,
  recordRuntime,
} from "../../../../dist/src/runtime/resources/runtime_record.mjs";
import { normalizeReportedCliFailure } from "../../../../dist/src/cli/presentation/failure_output.mjs";
import { RehearsalError } from "../../../../dist/src/shared/diagnostics.mjs";

const roots = [];
const PREVIEW_AGAIN =
  "Run the same cleanup without --write to preview it again, then confirm with the digest it prints.";

/** A refused cleanup is a classified refusal with its own next step, as the CLI reports it too. */
const expectCleanupRefusal = async (
  attempt,
  { code, message, suggestion = PREVIEW_AGAIN },
) => {
  const error = await attempt.then(
    () => undefined,
    (caught) => caught,
  );
  expect(error).toBeInstanceOf(RehearsalError);
  expect(error.message).toContain(message);
  for (const failure of [error, normalizeReportedCliFailure(error)])
    expect({
      category: failure.category,
      code: failure.code,
      exitCode: failure.exitCode,
      suggestions: failure.suggestions,
    }).toEqual({
      category: "configuration_invalid",
      code,
      exitCode: 2,
      suggestions: [suggestion],
    });
};
const makeTreeWritable = async (path) => {
  await chmod(path, 0o700).catch(() => undefined);
  for (const entry of await readdir(path, { withFileTypes: true }).catch(
    () => [],
  )) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) await makeTreeWritable(child);
    else if (!entry.isSymbolicLink()) await chmod(child, 0o600);
  }
};
const metadata = {
  migrationCutoff: "20260101000000",
  migrationHistorySha256: "a".repeat(64),
  sanitizationPolicySha256: "b".repeat(64),
};
const isolatedInspection = Object.freeze({
  inspectDockerUsage: () => ({ available: false, resources: [], disk: null }),
  runtimeDetected: async () => false,
});

const makeProject = async () => {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-cleanup-test-"));
  roots.push(root);
  await mkdir(join(root, "supabase/migrations"), { recursive: true });
  await writeFile(
    join(root, "rehearsal.config.mjs"),
    `export default {
      schemaVersion: 1,
      project: { name: "cleanup-test" },
      supabase: {
        workdir: ".",
        migrationDirectory: "supabase/migrations",
        rehearsalConfig: "supabase/config.toml",
        runtimeWorkdir: ".rehearsal/runtime",
      },
      baseline: {
        artifactDirectory: ".rehearsal",
        sanitizationPolicy: "rehearsal/policy.json",
      },
      cleanup: { retainBaselineGenerations: 2 },
      application: { startCommand: "npm run dev", proofCommand: "npm test" },
      runtime: {
        applicationUrl: "http://localhost:5175",
        projectId: "cleanup-test-rehearsal",
        apiPort: 58321,
        databasePort: 58322,
        studioPort: 58323,
      },
      safety: { hostedAccess: "disabled", outboundNetwork: "deny" },
    };\n`,
  );
  for (const generationId of [
    "20261002T120000Z-aaaaaaaaaaaa",
    "20261002T120100Z-bbbbbbbbbbbb",
    "20261002T120200Z-cccccccccccc",
  ]) {
    await createAndActivateBaseline({
      artifactRoot: join(root, ".rehearsal"),
      generationId,
      metadata,
      records: [],
    });
  }
  return root;
};

// Never read or write the developer's own per-machine runtime record.
beforeEach(async () => {
  const state = await mkdtemp(join(tmpdir(), "rehearsal-cleanup-state-"));
  roots.push(state);
  vi.stubEnv("REHEARSAL_USER_STATE_DIRECTORY", state);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(
    roots.splice(0).map(async (root) => {
      await makeTreeWritable(root);
      await rm(root, { recursive: true, force: true });
    }),
  );
});

describe("Rehearsal cleanup", () => {
  it("reviews only explicitly selected images without selecting baselines or runtime data", async () => {
    const projectRoot = await makeProject();
    const id = `sha256:${"a".repeat(64)}`;
    let candidates = [
      {
        id,
        tags: ["public.ecr.aws/supabase/postgres:old"],
        createdAt: "2026-09-01T00:00:00Z",
        bytes: 100,
      },
    ];
    const inspection = {
      inspectDockerUsage: () => ({
        available: true,
        resources: [],
        disk: null,
      }),
      runtimeDetected: async () => {
        throw new Error("Image-only review must not inspect the runtime");
      },
      inspectUnusedImages: () => candidates,
    };
    const plan = await planRehearsalCleanup({
      projectRoot,
      imagesOnly: true,
      includeImages: true,
      selectedImageIds: [id],
      inspection,
    });
    expect(plan.baselines.removed).toEqual([]);
    expect(plan.runtime).toMatchObject({ included: false, detected: false });
    expect(plan.images.candidates.map((i) => i.id)).toEqual([id]);
    candidates = [];
    await expectCleanupRefusal(
      applyRehearsalCleanup({
        projectRoot,
        plan,
        confirmation: plan.digest,
        inspection,
      }),
      {
        code: "CLEANUP_TARGETS_CHANGED",
        message: "no longer an eligible",
        suggestion:
          "Run rehearsal cleanup --include-images to see which images are still eligible, then select from that preview.",
      },
    );
    expect(
      await readdir(join(projectRoot, ".rehearsal/generations")),
    ).toHaveLength(3);
    await expect(
      planRehearsalCleanup({
        projectRoot,
        imagesOnly: true,
        includeRuntime: true,
        inspection,
      }),
    ).rejects.toThrow("cannot include a database");
  });
  it("rejects protected runtime cleanup while preserving ordinary baseline policy", async () => {
    const projectRoot = await makeProject();
    const source = await import("node:fs/promises").then((fs) =>
      fs.readFile(join(projectRoot, "rehearsal.config.mjs"), "utf8"),
    );
    await writeFile(
      join(projectRoot, "rehearsal.config.mjs"),
      source.replace("runtime: {", "runtime: { protected: true,"),
    );
    await expect(
      planRehearsalCleanup({
        projectRoot,
        includeRuntime: true,
        inspection: isolatedInspection,
      }),
    ).rejects.toThrow("protected");
    expect(
      (
        await planRehearsalCleanup({
          projectRoot,
          inspection: isolatedInspection,
        })
      ).runtime.protected,
    ).toBe(true);
  });
  it("parses container disk capacity without depending on localized labels", () => {
    expect(
      parsePosixDiskUsage(
        "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/vdb1 41943040 37748736 1468006 97% /var/lib/docker\n",
      ),
    ).toEqual({
      totalBytes: 42_949_672_960,
      usedBytes: 38_654_705_664,
      availableBytes: 1_503_238_144,
      usedPercent: 97,
    });
  });

  it("previews and removes only baseline generations outside configured retention", async () => {
    const projectRoot = await makeProject();
    const plan = await planRehearsalCleanup({
      projectRoot,
      inspection: isolatedInspection,
    });

    expect(plan.baselines).toMatchObject({
      available: true,
      retained: [
        "20261002T120200Z-cccccccccccc",
        "20261002T120100Z-bbbbbbbbbbbb",
      ],
      removed: ["20261002T120000Z-aaaaaaaaaaaa"],
    });
    expect(plan.runtime.included).toBe(false);
    expect(plan.images).toMatchObject({ requested: false, inspected: false });

    const removeRuntime = vi.fn();
    const result = await applyRehearsalCleanup({
      plan,
      confirmation: plan.digest,
      projectRoot,
      removeRuntime,
      inspection: isolatedInspection,
    });

    expect(removeRuntime).not.toHaveBeenCalled();
    expect(result.baselines.removed).toEqual(["20261002T120000Z-aaaaaaaaaaaa"]);
    expect(
      (await readdir(join(projectRoot, ".rehearsal/generations"))).sort(),
    ).toEqual([
      "20261002T120100Z-bbbbbbbbbbbb",
      "20261002T120200Z-cccccccccccc",
    ]);
  });

  it("restores the self-ignoring .gitignore when it records the resource review", async () => {
    const projectRoot = await makeProject();
    const ignorePath = join(projectRoot, ".rehearsal/.gitignore");
    const ignore = await readFile(ignorePath, "utf8");
    expect(ignore.split("\n")).toContain("*");
    await rm(ignorePath);
    const plan = await planRehearsalCleanup({
      projectRoot,
      inspection: isolatedInspection,
    });
    await applyRehearsalCleanup({
      plan,
      confirmation: plan.digest,
      projectRoot,
      removeRuntime: vi.fn(),
      inspection: isolatedInspection,
    });
    expect(await readFile(ignorePath, "utf8")).toBe(ignore);
    expect(
      (
        await stat(join(projectRoot, ".rehearsal/resource-review-receipt.json"))
      ).isFile(),
    ).toBe(true);
  });

  it("refuses cleanup when the selected baseline set changes after preview", async () => {
    const projectRoot = await makeProject();
    const plan = await planRehearsalCleanup({
      projectRoot,
      inspection: isolatedInspection,
    });
    await createAndActivateBaseline({
      artifactRoot: join(projectRoot, ".rehearsal"),
      generationId: "20261002T120300Z-dddddddddddd",
      metadata,
      records: [],
    });

    await expectCleanupRefusal(
      applyRehearsalCleanup({
        plan,
        confirmation: plan.digest,
        projectRoot,
        inspection: isolatedInspection,
      }),
      { code: "CLEANUP_TARGETS_CHANGED", message: "changed after the preview" },
    );
    await expect(
      stat(
        join(
          projectRoot,
          ".rehearsal/generations/20261002T120000Z-aaaaaaaaaaaa",
        ),
      ),
    ).resolves.toBeTruthy();
  });

  it("requires the exact cleanup digest before applying anything", async () => {
    const projectRoot = await makeProject();
    const plan = await planRehearsalCleanup({
      projectRoot,
      inspection: isolatedInspection,
    });

    // Missing, then wrong.
    for (const confirmation of [undefined, "not-the-reviewed-plan"])
      await expectCleanupRefusal(
        applyRehearsalCleanup({
          plan,
          ...(confirmation === undefined ? {} : { confirmation }),
          projectRoot,
          inspection: isolatedInspection,
        }),
        {
          code: "CLEANUP_CONFIRMATION_MISMATCH",
          message:
            "Cleanup requires the exact --confirm-cleanup digest from a fresh preview. Nothing was removed.",
        },
      );
    await expect(
      stat(
        join(
          projectRoot,
          ".rehearsal/generations/20261002T120000Z-aaaaaaaaaaaa",
        ),
      ),
    ).resolves.toBeTruthy();
  });

  it("selects only older, unused Supabase images and keeps each newest version", () => {
    const images = [
      {
        Id: "sha256:new",
        Created: "2026-10-02T12:00:00Z",
        Size: 200,
        RepoTags: ["public.ecr.aws/supabase/studio:new"],
      },
      {
        Id: "sha256:used",
        Created: "2026-10-01T12:00:00Z",
        Size: 150,
        RepoTags: ["public.ecr.aws/supabase/studio:used"],
      },
      {
        Id: "sha256:old",
        Created: "2026-09-01T12:00:00Z",
        Size: 100,
        RepoTags: ["public.ecr.aws/supabase/studio:old"],
      },
      {
        Id: "sha256:other",
        Created: "2026-08-01T12:00:00Z",
        Size: 90,
        RepoTags: ["example.com/private/studio:old"],
      },
    ];

    expect(
      selectOlderUnusedSupabaseImages({
        images,
        usedImageIds: new Set(["sha256:used"]),
      }),
    ).toEqual([
      {
        id: "sha256:old",
        createdAt: "2026-09-01T12:00:00Z",
        bytes: 100,
        tags: ["public.ecr.aws/supabase/studio:old"],
      },
    ]);
  });

  it("selects the same newest tag when Docker returns equal timestamps in any order", () => {
    const images = [
      {
        Id: "sha256:v16.1",
        Created: "2026-08-02T15:45:07Z",
        Size: 101,
        RepoTags: ["public.ecr.aws/supabase/postgrest:v16.1"],
      },
      {
        Id: "sha256:v16.4",
        Created: "2026-08-02T15:45:07Z",
        Size: 104,
        RepoTags: ["public.ecr.aws/supabase/postgrest:v16.4"],
      },
      {
        Id: "sha256:v16.2",
        Created: "2026-08-02T15:45:07Z",
        Size: 102,
        RepoTags: ["public.ecr.aws/supabase/postgrest:v16.2"],
      },
    ];
    const select = (input) =>
      selectOlderUnusedSupabaseImages({
        images: input,
        usedImageIds: new Set(),
      }).map(({ id }) => id);

    expect(select(images)).toEqual(["sha256:v16.1", "sha256:v16.2"]);
    expect(select([...images].reverse())).toEqual([
      "sha256:v16.1",
      "sha256:v16.2",
    ]);
  });
});

const boundCleanupFixture = () => {
  const oldId = "sha256:" + "a".repeat(64),
    newestId = "sha256:" + "b".repeat(64);
  const oldTag = "public.ecr.aws/supabase/postgres:old";
  const state = {
    context: "reviewed",
    endpoint: "unix:///synthetic/cleanup.sock",
    daemon: "reviewed-daemon",
    afterTag: () => {},
  };
  const calls = [],
    removed = [];
  const run = (_command, args, _cwd, env) => {
    calls.push({ args: [...args], env });
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (args[0] === "context") {
      if (args[1] === "show") return ok(state.context);
      if (args[1] === "ls") return ok(state.context);
      return ok(
        args[3] ===
          "{{if or .TLSMaterial .Endpoints.docker.SkipTLSVerify}}true{{else}}false{{end}}"
          ? "false"
          : JSON.stringify(state.endpoint),
      );
    }
    expect(args[0]).toBe("--host");
    expect(env.DOCKER_HOST).toBe(args[1]);
    const a = args.slice(2);
    if (a[0] === "info") return ok(JSON.stringify(state.daemon));
    if (a[0] === "system") return ok();
    if (a[0] === "container" && a[1] === "ls") return ok();
    if (a[0] === "image" && a[1] === "ls") return ok(oldId + "\n" + newestId);
    if (a[0] === "image" && a[1] === "inspect" && a[3] === "{{json .}}")
      return ok(
        [
          {
            Id: oldId,
            Created: "2026-01-01T00:00:00Z",
            Size: 100,
            RepoTags: [oldTag],
          },
          {
            Id: newestId,
            Created: "2026-02-01T00:00:00Z",
            Size: 100,
            RepoTags: ["public.ecr.aws/supabase/postgres:new"],
          },
        ]
          .map(JSON.stringify)
          .join("\n"),
      );
    if (a[0] === "image" && a[1] === "inspect" && a[3] === "{{.Id}}") {
      state.afterTag();
      return ok(oldId);
    }
    if (a[0] === "image" && a[1] === "rm") {
      removed.push(a[2]);
      return ok();
    }
    throw new Error("Unexpected synthetic cleanup command");
  };
  return { state, calls, removed, inspection: { run }, oldTag };
};
describe("selected cleanup engine binding", () => {
  it("preserves explicit context/config and removes only reviewed unused tags on the pinned host", async () => {
    const root = await makeProject(),
      f = boundCleanupFixture();
    vi.stubEnv("DOCKER_CONTEXT", f.state.context);
    vi.stubEnv("DOCKER_HOST", "ssh://ignored-by-context");
    vi.stubEnv("DOCKER_CONFIG", root);
    const plan = await planRehearsalCleanup({
      projectRoot: root,
      includeImages: true,
      imagesOnly: true,
      inspection: f.inspection,
    });
    expect(plan.docker).toMatchObject({
      engineIdentity: expect.stringMatching(/^[a-f0-9]{64}$/),
      daemonId: f.state.daemon,
      disk: null,
    });
    const done = await applyRehearsalCleanup({
      projectRoot: root,
      plan,
      confirmation: plan.digest,
      inspection: f.inspection,
    });
    expect(done.imagesRemoved).toEqual([f.oldTag]);
    expect(f.removed).toEqual([f.oldTag]);
    const canonical = await realpath(root);
    expect(
      f.calls.every(
        ({ env }) => env.DOCKER_CONFIG === canonical && !env.DOCKER_CONTEXT,
      ),
    ).toBe(true);
    expect(
      f.calls
        .filter(({ args }) => args[0] !== "context")
        .every(
          ({ args }) =>
            args.slice(0, 2).join(" ") === `--host ${f.state.endpoint}`,
        ),
    ).toBe(true);
    expect(JSON.stringify(plan)).not.toContain(canonical);
    expect(
      f.calls.some(
        ({ args }) => args.includes("prune") || args.includes("--force"),
      ),
    ).toBe(false);
  });
  it.each(["endpoint", "daemon"])(
    "refuses %s drift after preview before removing any image",
    async (field) => {
      const root = await makeProject(),
        f = boundCleanupFixture();
      const plan = await planRehearsalCleanup({
        projectRoot: root,
        includeImages: true,
        imagesOnly: true,
        inspection: f.inspection,
      });
      if (field === "endpoint")
        f.state.endpoint = "unix:///synthetic/replacement.sock";
      else f.state.daemon = "replacement-daemon";
      await expect(
        applyRehearsalCleanup({
          projectRoot: root,
          plan,
          confirmation: plan.digest,
          inspection: f.inspection,
        }),
      ).rejects.toThrow("changed after the preview");
      expect(f.removed).toEqual([]);
    },
  );
  it.each(["endpoint", "daemon"])(
    "rechecks %s immediately before mutation",
    async (field) => {
      const root = await makeProject(),
        f = boundCleanupFixture();
      const plan = await planRehearsalCleanup({
        projectRoot: root,
        includeImages: true,
        imagesOnly: true,
        inspection: f.inspection,
      });
      f.state.afterTag = () => {
        if (field === "endpoint")
          f.state.endpoint = "unix:///synthetic/replacement.sock";
        else f.state.daemon = "replacement-daemon";
      };
      await expect(
        applyRehearsalCleanup({
          projectRoot: root,
          plan,
          confirmation: plan.digest,
          inspection: f.inspection,
        }),
      ).rejects.toThrow("daemon changed after preview");
      expect(f.removed).toEqual([]);
    },
  );
  it("refuses a legacy unbound image plan and unknown daemon identity", async () => {
    const root = await makeProject(),
      f = boundCleanupFixture();
    const plan = await planRehearsalCleanup({
      projectRoot: root,
      includeImages: true,
      imagesOnly: true,
      inspection: f.inspection,
    });
    const legacyIdentity = {
      projectId: plan.projectId,
      engineIdentity: plan.docker.engineIdentity,
      imagesOnly: plan.imagesOnly,
      protectedRuntime: plan.runtime.protected,
      retainBaselineGenerations: plan.retainBaselineGenerations,
      baselineGenerations: plan.baselines.removed,
      runtime: plan.runtime.included && plan.runtime.detected,
      images: plan.images.candidates.map(({ id, tags }) => ({ id, tags })),
    };
    const legacy = {
      ...plan,
      docker: { ...plan.docker, daemonId: undefined },
      digest: createHash("sha256")
        .update(JSON.stringify(legacyIdentity))
        .digest("hex"),
    };
    await expect(
      applyRehearsalCleanup({
        projectRoot: root,
        plan: legacy,
        confirmation: legacy.digest,
        inspection: f.inspection,
      }),
    ).rejects.toThrow();
    expect(f.removed).toEqual([]);
    f.state.daemon = "";
    const unknown = await planRehearsalCleanup({
      projectRoot: root,
      includeImages: true,
      imagesOnly: true,
      inspection: f.inspection,
    });
    expect(unknown.docker.available).toBe(false);
    expect(unknown.images.inspected).toBe(false);
  });
  it("keeps baseline-only preview usable when Docker is unknown without contacting fallback", async () => {
    const root = await makeProject();
    const run = vi.fn(() => ({ status: 1, stdout: "", stderr: "" }));
    const plan = await planRehearsalCleanup({
      projectRoot: root,
      inspection: { run },
    });
    expect(plan.docker).toMatchObject({ available: false, disk: null });
    expect(plan.baselines.available).toBe(true);
    expect(run.mock.calls.every(([, args]) => args[0] === "context")).toBe(
      true,
    );
  });
  it.each([{ DOCKER_HOST: "ssh://remote" }, { DOCKER_TLS_VERIFY: "1" }])(
    "refuses explicit foreign selection without fallback: %s",
    async (env) => {
      const root = await makeProject(),
        f = boundCleanupFixture();
      for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
      await expect(
        planRehearsalCleanup({
          projectRoot: root,
          includeImages: true,
          inspection: f.inspection,
        }),
      ).rejects.toThrow();
      expect(f.calls).toEqual([]);
      expect(f.removed).toEqual([]);
    },
  );
});

/** A synthetic engine with labelled resources for earlier-runtime cleanup. */
const earlierRuntimeFixture = () => {
  const state = {
    context: "reviewed",
    endpoint: "unix:///synthetic/cleanup.sock",
    daemon: "reviewed-daemon",
  };
  const resources = [];
  const calls = [];
  const add = (kind, name, runtimeId, created) =>
    resources.push({
      kind,
      name,
      labels: { "com.supabase.cli.project": runtimeId },
      created,
    });
  const labelValue = (args) => {
    const index = args.indexOf("--filter");
    if (index < 0) return null;
    const filter = args[index + 1].slice("label=".length);
    return filter.slice(filter.indexOf("=") + 1);
  };
  const run = (_command, args) => {
    calls.push([...args]);
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    if (args[0] === "context") {
      if (args[1] === "show" || args[1] === "ls") return ok(state.context);
      return ok(
        args[3] ===
          "{{if or .TLSMaterial .Endpoints.docker.SkipTLSVerify}}true{{else}}false{{end}}"
          ? "false"
          : JSON.stringify(state.endpoint),
      );
    }
    const a = args.slice(2);
    if (a[0] === "info") return ok(JSON.stringify(state.daemon));
    if (a[0] === "system" && a.includes("--verbose"))
      return ok(
        JSON.stringify({
          Volumes: resources
            .filter((r) => r.kind === "volume")
            .map((r) => ({ Name: r.name, Size: "250MB" })),
        }),
      );
    if (a[0] === "system") return ok();
    if (a[1] === "ls") {
      const runtimeId = labelValue(a);
      return ok(
        resources
          .filter(
            (r) =>
              r.kind === a[0] &&
              (runtimeId === null ||
                r.labels["com.supabase.cli.project"] === runtimeId),
          )
          .map((r) => r.name)
          .join("\n"),
      );
    }
    if (a[1] === "inspect")
      return ok(
        a
          .slice(4)
          .map((name) => {
            const r = resources.find((x) => x.kind === a[0] && x.name === name);
            return JSON.stringify({ labels: r.labels, created: r.created });
          })
          .join("\n"),
      );
    if (a[1] === "rm") {
      for (const name of a.slice(2).filter((x) => !x.startsWith("--"))) {
        const index = resources.findIndex(
          (r) => r.kind === a[0] && r.name === name,
        );
        if (index >= 0) resources.splice(index, 1);
      }
      return ok();
    }
    throw new Error(`Unexpected synthetic cleanup command: ${a.join(" ")}`);
  };
  return { state, resources, calls, add, inspection: { run } };
};

describe("earlier runtimes", () => {
  const recordFor = async (root, runtimeId) =>
    recordRuntime({
      target: "supabase",
      runtimeId,
      projectRoot: root,
      configPath: join(root, "rehearsal.config.mjs"),
      now: new Date("2026-10-01T00:00:00Z"),
    });

  it("previews a runtime the configuration no longer names, then removes it and its record", async () => {
    const root = await makeProject(),
      f = earlierRuntimeFixture();
    await recordFor(root, "cleanup-test-old");
    await recordFor(root, "cleanup-test-rehearsal");
    f.add(
      "container",
      "a".repeat(64),
      "cleanup-test-old",
      "2026-10-14T09:00:00Z",
    );
    f.add(
      "volume",
      "supabase_db_cleanup-test-old",
      "cleanup-test-old",
      "2026-10-12T08:00:00Z",
    );
    f.add(
      "network",
      "b".repeat(64),
      "cleanup-test-old",
      "2026-10-12T08:00:00Z",
    );
    f.add(
      "volume",
      "supabase_db_cleanup-test-rehearsal",
      "cleanup-test-rehearsal",
      "2026-12-01T00:00:00Z",
    );
    const plan = await planRehearsalCleanup({
      projectRoot: root,
      inspection: f.inspection,
    });
    expect(plan.orphanedRuntimes).toEqual({
      requested: true,
      inspected: true,
      runtimes: [
        {
          target: "supabase",
          runtimeId: "cleanup-test-old",
          configPath: "rehearsal.config.mjs",
          configRemoved: false,
          recordedAt: "2026-10-01T00:00:00.000Z",
          createdAt: "2026-10-12T08:00:00.000Z",
          bytes: 250_000_000,
          containers: ["a".repeat(64)],
          volumes: ["supabase_db_cleanup-test-old"],
          networks: ["b".repeat(64)],
        },
      ],
    });
    expect(JSON.stringify(plan)).not.toContain(await realpath(root));
    expect(f.calls.some((args) => args.includes("rm"))).toBe(false);
    const done = await applyRehearsalCleanup({
      projectRoot: root,
      plan,
      confirmation: plan.digest,
      inspection: f.inspection,
    });
    expect(done.orphanedRuntimesRemoved).toEqual(["cleanup-test-old"]);
    expect(f.resources.map((r) => r.name)).toEqual([
      "supabase_db_cleanup-test-rehearsal",
    ]);
    expect(
      (await readRecordedRuntimes()).records.map((r) => r.runtimeId),
    ).toEqual(["cleanup-test-rehearsal"]);
  });

  it("refuses to remove an earlier runtime that changed after the preview", async () => {
    const root = await makeProject(),
      f = earlierRuntimeFixture();
    await recordFor(root, "cleanup-test-old");
    f.add(
      "volume",
      "supabase_db_cleanup-test-old",
      "cleanup-test-old",
      "2026-10-12T08:00:00Z",
    );
    const plan = await planRehearsalCleanup({
      projectRoot: root,
      inspection: f.inspection,
    });
    f.add(
      "volume",
      "supabase_storage_cleanup-test-old",
      "cleanup-test-old",
      "2026-12-12T00:00:00Z",
    );
    await expect(
      applyRehearsalCleanup({
        projectRoot: root,
        plan,
        confirmation: plan.digest,
        inspection: f.inspection,
      }),
    ).rejects.toThrow("changed after the preview");
    expect(f.resources).toHaveLength(2);
  });

  it("reports earlier runtimes as uninspected without Docker and skips them for image-only cleanup", async () => {
    const root = await makeProject();
    await recordFor(root, "cleanup-test-old");
    const plan = await planRehearsalCleanup({
      projectRoot: root,
      inspection: isolatedInspection,
    });
    expect(plan.orphanedRuntimes).toEqual({
      requested: true,
      inspected: false,
      unavailable: "docker",
      runtimes: [],
    });
    expect(plan.baselines.removed).toHaveLength(1);
    const imagesOnly = await planRehearsalCleanup({
      projectRoot: root,
      includeImages: true,
      imagesOnly: true,
      inspection: isolatedInspection,
    });
    expect(imagesOnly.orphanedRuntimes).toEqual({
      requested: false,
      inspected: false,
      runtimes: [],
    });
  });
});
