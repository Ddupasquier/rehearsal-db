import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  inspectOrphanedRuntimes,
  parseDockerSize,
  removeOrphanedRuntime,
  selectOrphanCandidates,
} from "../../../../dist/src/runtime/resources/orphaned_runtimes.mjs";

const roots = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
const project = async () => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "rehearsal-orphans-")),
  );
  roots.push(root);
  await mkdir(join(root, "shop"));
  const configPath = join(root, "shop", "rehearsal.config.mjs");
  const publication = join(root, "shop", "rehearsal.publication.config.mjs");
  await writeFile(configPath, "export default {};\n");
  await writeFile(publication, "export default {};\n");
  return { root, projectRoot: join(root, "shop"), configPath, publication };
};
const record = (overrides) => ({
  schemaVersion: 1,
  target: "supabase",
  runtimeId: "shop-old",
  recordedAt: "2026-10-01T00:00:00.000Z",
  ...overrides,
});

const id = (character) => character.repeat(64);
/** A tiny engine keyed by ownership label, enough for list/inspect/rm. */
const engine = () => {
  const resources = [];
  const calls = [];
  let df = null;
  const add = (kind, name, labels, created) =>
    resources.push({ kind, name, labels, created });
  const labelFilter = (args) => {
    const filter = args[args.indexOf("--filter") + 1].slice("label=".length);
    const index = filter.indexOf("=");
    return [filter.slice(0, index), filter.slice(index + 1)];
  };
  const query = (args, allowFailure = false) => {
    calls.push([...args]);
    const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
    const [kind, verb] = args;
    if (kind === "system" && verb === "df")
      return df === null ? { status: 1, stdout: "", stderr: "" } : ok(df);
    if (verb === "ls") {
      const [key, value] = labelFilter(args);
      return ok(
        resources
          .filter((r) => r.kind === kind && r.labels[key] === value)
          .map((r) => r.name)
          .join("\n"),
      );
    }
    if (verb === "inspect") {
      const names = args.slice(4);
      const found = names.map((name) =>
        resources.find((r) => r.kind === kind && r.name === name),
      );
      if (found.some((r) => !r)) {
        if (allowFailure) return { status: 1, stdout: "", stderr: "" };
        throw new Error("missing");
      }
      return ok(
        found
          .map((r) => JSON.stringify({ labels: r.labels, created: r.created }))
          .join("\n"),
      );
    }
    if (verb === "rm") {
      const names = args.slice(2).filter((arg) => !arg.startsWith("--"));
      for (const name of names) {
        const index = resources.findIndex(
          (r) => r.kind === kind && r.name === name,
        );
        if (index >= 0) resources.splice(index, 1);
      }
      return ok();
    }
    throw new Error(`Unexpected command ${args.join(" ")}`);
  };
  return {
    resources,
    calls,
    add,
    query,
    setDf: (value) => {
      df = value;
    },
  };
};
const supabaseLabels = (runtimeId) => ({
  "com.supabase.cli.project": runtimeId,
  "com.docker.compose.project": runtimeId,
});

describe("earlier runtime selection", () => {
  it("selects only this project's unreferenced runtimes from its own or removed configurations", async () => {
    const { root, projectRoot, configPath, publication } = await project();
    const removedConfig = join(projectRoot, "rehearsal.old.config.mjs");
    const records = [
      record({ runtimeId: "shop-old", projectRoot, configPath }),
      record({ runtimeId: "shop-current", projectRoot, configPath }),
      record({ runtimeId: "shop-elsewhere", projectRoot: root, configPath }),
      record({
        runtimeId: "shop-publication-old",
        projectRoot,
        configPath: publication,
      }),
      record({
        runtimeId: "shop-retired",
        projectRoot,
        configPath: removedConfig,
      }),
      record({
        target: "postgresql",
        runtimeId: "shop-current",
        projectRoot,
        configPath,
      }),
    ];
    const selected = await selectOrphanCandidates({
      records,
      projectRoot,
      referenced: [
        { target: "supabase", runtimeId: "shop-current", configPath },
      ],
    });
    expect(
      selected.map(({ record: r, configRemoved }) => [
        r.target,
        r.runtimeId,
        configRemoved,
      ]),
    ).toEqual([
      ["supabase", "shop-old", false],
      ["supabase", "shop-retired", true],
      ["postgresql", "shop-current", false],
    ]);
    // The publication configuration still exists, so only a topology that
    // declares it may judge its runtimes.
    const withTopology = await selectOrphanCandidates({
      records,
      projectRoot,
      referenced: [
        { target: "supabase", runtimeId: "shop-current", configPath },
        {
          target: "supabase",
          runtimeId: "shop-publication",
          configPath: publication,
        },
      ],
    });
    expect(withTopology.map(({ record: r }) => r.runtimeId)).toContain(
      "shop-publication-old",
    );
  });

  it("parses Docker's decimal sizes and rejects anything else", () => {
    expect(parseDockerSize("0B")).toBe(0);
    expect(parseDockerSize("4.096kB")).toBe(4096);
    expect(parseDockerSize("52.43MB")).toBe(52_430_000);
    expect(parseDockerSize("1.2GB")).toBe(1_200_000_000);
    for (const value of ["N/A", "", "12", "1.2 GiB", null, 12])
      expect(parseDockerSize(value)).toBeNull();
  });
});

describe("earlier runtime inspection and removal", () => {
  const candidate = async (overrides = {}) => {
    const { projectRoot, configPath } = await project();
    return {
      projectRoot,
      candidates: [
        {
          record: record({ projectRoot, configPath, ...overrides }),
          configRemoved: false,
        },
      ],
    };
  };

  it("describes owned resources with their size and earliest creation date", async () => {
    const docker = engine();
    const labels = supabaseLabels("shop-old");
    docker.add("container", id("a"), labels, "2026-10-14T09:00:00Z");
    docker.add(
      "volume",
      "supabase_db_shop-old",
      labels,
      "2026-10-12T08:00:00Z",
    );
    docker.add(
      "volume",
      "supabase_storage_shop-old",
      labels,
      "2026-10-12T08:00:01Z",
    );
    docker.add("network", id("b"), labels, "2026-10-12T07:59:59Z");
    docker.add(
      "volume",
      "supabase_db_shop-current",
      supabaseLabels("shop-current"),
      "2026-12-01T00:00:00Z",
    );
    docker.setDf(
      JSON.stringify({
        Volumes: [
          { Name: "supabase_db_shop-old", Size: "1.2GB" },
          { Name: "supabase_storage_shop-old", Size: "300MB" },
          { Name: "supabase_db_shop-current", Size: "9GB" },
        ],
      }),
    );
    const { projectRoot, candidates } = await candidate();
    const [runtime, ...rest] = await inspectOrphanedRuntimes({
      query: docker.query,
      candidates,
      projectRoot,
    });
    expect(rest).toEqual([]);
    expect(runtime).toEqual({
      target: "supabase",
      runtimeId: "shop-old",
      configPath: "rehearsal.config.mjs",
      configRemoved: false,
      recordedAt: "2026-10-01T00:00:00.000Z",
      createdAt: "2026-10-12T07:59:59.000Z",
      bytes: 1_500_000_000,
      containers: [id("a")],
      volumes: ["supabase_db_shop-old", "supabase_storage_shop-old"],
      networks: [id("b")],
    });
    expect(docker.calls.flat()).not.toContain("rm");
  });

  it("leaves the size unknown when Docker cannot measure every volume", async () => {
    const docker = engine();
    const labels = supabaseLabels("shop-old");
    docker.add(
      "volume",
      "supabase_db_shop-old",
      labels,
      "2026-10-12T08:00:00Z",
    );
    const { projectRoot, candidates } = await candidate();
    const [unmeasured] = await inspectOrphanedRuntimes({
      query: docker.query,
      candidates,
      projectRoot,
    });
    expect(unmeasured.bytes).toBeNull();
    docker.setDf("not json");
    const [garbled] = await inspectOrphanedRuntimes({
      query: docker.query,
      candidates,
      projectRoot,
    });
    expect(garbled.bytes).toBeNull();
  });

  it("never selects a runtime with conflicting ownership or nothing left to remove", async () => {
    const docker = engine();
    docker.add(
      "volume",
      "supabase_db_shop-old",
      { ...supabaseLabels("shop-old"), "com.rehearsal-db.project": "foreign" },
      "2026-10-12T08:00:00Z",
    );
    const { projectRoot, candidates } = await candidate();
    expect(
      await inspectOrphanedRuntimes({
        query: docker.query,
        candidates,
        projectRoot,
      }),
    ).toEqual([]);
    const empty = engine();
    expect(
      await inspectOrphanedRuntimes({
        query: empty.query,
        candidates,
        projectRoot,
      }),
    ).toEqual([]);
  });

  it("finds PostgreSQL runtimes by Rehearsal's own label", async () => {
    const docker = engine();
    const labels = { "com.rehearsal-db.project": "shop-old" };
    docker.add("container", id("c"), labels, "2026-11-02T00:00:00Z");
    docker.add(
      "volume",
      "shop-old-postgresql-data",
      labels,
      "2026-11-02T00:00:00Z",
    );
    const { projectRoot, candidates } = await candidate({
      target: "postgresql",
    });
    const [runtime] = await inspectOrphanedRuntimes({
      query: docker.query,
      candidates,
      projectRoot,
    });
    expect(runtime).toMatchObject({
      target: "postgresql",
      containers: [id("c")],
      volumes: ["shop-old-postgresql-data"],
      networks: [],
    });
    expect(docker.calls.some(([kind]) => kind === "network")).toBe(false);
  });

  it("removes exactly the previewed resources and confirms they are gone", async () => {
    const docker = engine();
    const labels = supabaseLabels("shop-old");
    docker.add("container", id("a"), labels, "2026-10-14T09:00:00Z");
    docker.add(
      "volume",
      "supabase_db_shop-old",
      labels,
      "2026-10-12T08:00:00Z",
    );
    docker.add("network", id("b"), labels, "2026-10-12T07:59:59Z");
    docker.add(
      "volume",
      "keep_current",
      supabaseLabels("shop-current"),
      "2026-12-01T00:00:00Z",
    );
    const { projectRoot, candidates } = await candidate();
    const [runtime] = await inspectOrphanedRuntimes({
      query: docker.query,
      candidates,
      projectRoot,
    });
    let revalidated = 0;
    removeOrphanedRuntime({
      query: docker.query,
      revalidate: () => {
        revalidated += 1;
      },
      runtime,
    });
    expect(revalidated).toBe(4);
    expect(docker.calls.filter(([, verb]) => verb === "rm")).toEqual([
      ["container", "rm", "--force", "--volumes", id("a")],
      ["volume", "rm", "supabase_db_shop-old"],
      ["network", "rm", id("b")],
    ]);
    expect(docker.resources.map((r) => r.name)).toEqual(["keep_current"]);
  });

  it("stops before removing anything when the runtime changed after preview", async () => {
    const docker = engine();
    const labels = supabaseLabels("shop-old");
    docker.add(
      "volume",
      "supabase_db_shop-old",
      labels,
      "2026-10-12T08:00:00Z",
    );
    const { projectRoot, candidates } = await candidate();
    const [runtime] = await inspectOrphanedRuntimes({
      query: docker.query,
      candidates,
      projectRoot,
    });
    docker.add(
      "volume",
      "supabase_storage_shop-old",
      labels,
      "2026-12-11T00:00:00Z",
    );
    expect(() =>
      removeOrphanedRuntime({
        query: docker.query,
        revalidate: () => undefined,
        runtime,
      }),
    ).toThrow(/changed after the preview/);
    expect(docker.calls.some(([, verb]) => verb === "rm")).toBe(false);
    expect(docker.resources).toHaveLength(2);
  });
});
