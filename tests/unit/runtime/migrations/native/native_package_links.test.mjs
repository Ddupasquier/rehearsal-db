/** Synthetic package-manager layouts only: no package code is executed. */
import {
  mkdir,
  mkdtemp,
  readlink,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectNativeToolchain } from "../../../../../dist/src/runtime/migrations/native/native_toolchain.mjs";
import { inspectKnexToolchain } from "../../../../../dist/src/runtime/migrations/native/knex/knex_toolchain.mjs";
import { inspectPrismaToolchain } from "../../../../../dist/src/runtime/migrations/native/prisma/prisma_toolchain.mjs";

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
const temporary = async (prefix) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  roots.push(root);
  return root;
};
const write = async (path, contents) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
};
const link = async (text, path) => {
  await mkdir(dirname(path), { recursive: true });
  await symlink(text, path, "dir");
};
const tool = {
  kind: "knex",
  version: "3.3.0",
  driver: "pg",
  driverVersion: "8.23.1",
  packageDirectory: "node_modules/knex",
  driverPackageDirectory: "node_modules/pg",
};

/** The shape `pnpm install knex@3.3.0 pg@8.23.1` gives, with a store per manager. */
async function linkedProject(store = ".pnpm", pgId = "pg@8.23.1") {
  const root = await temporary("linked-native-");
  const knexEntry = `${store}/knex@3.3.0_pg@8.23.1/node_modules/knex`,
    pgEntry = `${store}/${pgId}/node_modules/pg`;
  const knex = join(root, "node_modules", knexEntry),
    pg = join(root, "node_modules", pgEntry);
  await write(
    join(knex, "package.json"),
    JSON.stringify({
      name: "knex",
      version: "3.3.0",
      main: "knex.js",
      peerDependencies: { pg: "^8" },
    }),
  );
  await write(join(knex, "knex.js"), "throw Error('MUST_NOT_EXECUTE_SDK')");
  await write(
    join(pg, "package.json"),
    JSON.stringify({ name: "pg", version: "8.23.1", main: "index.js" }),
  );
  await write(join(pg, "index.js"), "throw Error('MUST_NOT_EXECUTE_PG')");
  // The dependency link pnpm puts beside each package in its store entry.
  await link(
    `../../${pgId}/node_modules/pg`,
    join(root, "node_modules", store, "knex@3.3.0_pg@8.23.1/node_modules/pg"),
  );
  await link(knexEntry, join(root, "node_modules/knex"));
  await link(pgEntry, join(root, "node_modules/pg"));
  return { root, knex, pg };
}

describe("package-manager links", () => {
  it.each([".pnpm", ".bun", ".store"])(
    "verifies the real folders behind %s links and binds each link",
    async (store) => {
      const f = await linkedProject(store);
      const first = await inspectKnexToolchain({ projectRoot: f.root, tool });
      expect(first.knexDirectory).toBe(f.knex);
      expect(first.driverDirectory).toBe(f.pg);
      expect(first.links.map((x) => relative(f.root, x.path)).sort()).toEqual(
        [
          "node_modules/knex",
          `node_modules/${store}/knex@3.3.0_pg@8.23.1/node_modules/pg`,
          "node_modules/pg",
        ].sort(),
      );
      expect(await inspectKnexToolchain({ projectRoot: f.root, tool })).toEqual(
        first,
      );
      await writeFile(join(f.pg, "index.js"), "changed");
      expect(
        (await inspectKnexToolchain({ projectRoot: f.root, tool })).sha256,
      ).not.toBe(first.sha256);
    },
  );

  it("binds what a link names, not only the bytes it reaches", async () => {
    // Identical bytes under another store entry are a different install.
    const first = await linkedProject(".pnpm", "pg@8.23.1");
    const second = await linkedProject(".pnpm", "pg@8.23.1_copy");
    const [a, b] = await Promise.all(
      [first, second].map((f) =>
        inspectKnexToolchain({ projectRoot: f.root, tool }),
      ),
    );
    expect(b.sha256).not.toBe(a.sha256);
  });

  it.each([
    [
      "an absolute link",
      async (f) => link(f.knex, join(f.root, "node_modules/knex")),
    ],
    [
      "a link to a folder outside a package store",
      async (f) => {
        await write(
          join(f.root, "vendor/knex/package.json"),
          JSON.stringify({ name: "knex", version: "3.3.0" }),
        );
        await link("../vendor/knex", join(f.root, "node_modules/knex"));
      },
    ],
    [
      "a link followed by another link",
      async (f) => {
        await link(
          "knex@3.3.0_pg@8.23.1/node_modules/knex",
          join(f.root, "node_modules/.pnpm/alias"),
        );
        await link(".pnpm/alias", join(f.root, "node_modules/knex"));
      },
    ],
    [
      "a link into a store outside the project",
      async (f) => {
        const outside = await temporary("global-store-");
        const entry = join(
          outside,
          "node_modules/.pnpm/knex@3.3.0/node_modules/knex",
        );
        await write(
          join(entry, "package.json"),
          JSON.stringify({ name: "knex", version: "3.3.0" }),
        );
        await link(
          relative(join(f.root, "node_modules"), entry),
          join(f.root, "node_modules/knex"),
        );
      },
    ],
    [
      "a dangling link",
      async (f) =>
        link(
          ".pnpm/knex@9.9.9/node_modules/knex",
          join(f.root, "node_modules/knex"),
        ),
    ],
  ])("refuses %s and says which link and why", async (_label, replace) => {
    const f = await linkedProject();
    await unlink(join(f.root, "node_modules/knex"));
    await replace(f);
    const refusal = await inspectKnexToolchain({
      projectRoot: f.root,
      tool,
    }).then(
      () => null,
      (error) => error,
    );
    expect(refusal).toMatchObject({
      name: "RehearsalError",
      code: "NATIVE_TOOL_LINK_REFUSED",
      category: "runtime_dependency_failure",
    });
    expect(refusal.message).toContain("node_modules/knex");
  });

  it("refuses a link outside a node_modules folder", async () => {
    const f = await linkedProject();
    await link(
      "../node_modules/.pnpm/knex@3.3.0_pg@8.23.1/node_modules/knex",
      join(f.root, "tools/knex"),
    );
    await expect(
      inspectKnexToolchain({
        projectRoot: f.root,
        tool: { ...tool, packageDirectory: "tools/knex" },
      }),
    ).rejects.toMatchObject({ code: "NATIVE_TOOL_LINK_REFUSED" });
  });

  it("refuses the run when a link is replaced after it was verified", async () => {
    const f = await linkedProject();
    const input = {
      projectRoot: f.root,
      profiles: [
        {
          label: "knex",
          directory: "node_modules/knex",
          name: "knex",
          version: "3.3.0",
        },
      ],
    };
    const evidence = await inspectNativeToolchain(input);
    await evidence.assertUnchanged();
    const path = join(
      f.root,
      "node_modules/.pnpm/knex@3.3.0_pg@8.23.1/node_modules/pg",
    );
    const text = await readlink(path);
    await unlink(path);
    await symlink(text, path);
    await expect(evidence.assertUnchanged()).rejects.toThrow();
    // A fresh inspection of the same text is accepted with the same digest.
    expect((await inspectNativeToolchain(input)).sha256).toBe(evidence.sha256);
  });

  it("keeps the digest of a layout without links", async () => {
    const root = await temporary("hoisted-native-");
    await write(
      join(root, "node_modules/tool/package.json"),
      JSON.stringify({ name: "tool", version: "1.0.0" }),
    );
    await write(join(root, "node_modules/tool/index.js"), "export {};\n");
    const evidence = await inspectNativeToolchain({
      projectRoot: root,
      profiles: [
        {
          label: "tool",
          directory: "node_modules/tool",
          name: "tool",
          version: "1.0.0",
        },
      ],
    });
    expect(evidence.links).toEqual([]);
    // The file list alone, exactly as releases before link support hashed it.
    const { createHash } = await import("node:crypto");
    const sha = (text) => createHash("sha256").update(text).digest("hex");
    const files = [
      { path: "tool/index.js", sha256: sha("export {};\n") },
      {
        path: "tool/package.json",
        sha256: sha(JSON.stringify({ name: "tool", version: "1.0.0" })),
      },
    ];
    expect(evidence.sha256).toBe(sha(JSON.stringify(files)));
  });

  it("lets a copy that recreates the links verify, and resolve, exactly like the project", async () => {
    const f = await linkedProject();
    const copy = await temporary("knex-sdk-copy-");
    const source = await inspectKnexToolchain({
      projectRoot: f.root,
      tool,
      onBytes: async (path, bytes) =>
        write(join(copy, relative(f.root, path)), bytes),
    });
    for (const entry of source.links)
      await link(entry.text, join(copy, relative(f.root, entry.path)));
    const copied = await inspectKnexToolchain({ projectRoot: copy, tool });
    expect(copied.sha256).toBe(source.sha256);
    const knexMain = createRequire(join(copy, "package.json")).resolve(
      join(copy, "node_modules/knex"),
    );
    const pgMain = createRequire(knexMain).resolve("pg");
    expect(relative(copy, knexMain).startsWith("node_modules/.pnpm/")).toBe(
      true,
    );
    expect(relative(copy, pgMain)).toBe(
      "node_modules/.pnpm/pg@8.23.1/node_modules/pg/index.js",
    );
  });

  it("finds Prisma's schema engine beside Prisma in the store", async () => {
    const root = await temporary("linked-prisma-");
    const entry = "node_modules/.pnpm/prisma@7.10.1/node_modules";
    await write(
      join(root, entry, "prisma/package.json"),
      JSON.stringify({
        name: "prisma",
        version: "7.10.1",
        bin: { prisma: "build/index.js" },
        dependencies: { "@prisma/engines": "7.10.1" },
      }),
    );
    await write(
      join(root, entry, "prisma/build/index.js"),
      "throw Error('MUST_NOT_EXECUTE')",
    );
    const engines = join(
      root,
      "node_modules/.pnpm/@prisma+engines@7.10.1/node_modules/@prisma/engines",
    );
    await write(
      join(engines, "package.json"),
      JSON.stringify({ name: "@prisma/engines", version: "7.10.1" }),
    );
    await write(
      join(engines, "schema-engine-darwin-arm64"),
      "#!/bin/sh\nexit 89\n",
    );
    await link(
      "../../../@prisma+engines@7.10.1/node_modules/@prisma/engines",
      join(root, entry, "@prisma/engines"),
    );
    await link(
      ".pnpm/prisma@7.10.1/node_modules/prisma",
      join(root, "node_modules/prisma"),
    );
    const result = await inspectPrismaToolchain({
      projectRoot: root,
      packageDirectory: "node_modules/prisma",
    });
    expect(result.cliPath).toBe(join(root, entry, "prisma/build/index.js"));
    expect(result.enginePath).toBe(join(engines, "schema-engine-darwin-arm64"));
  });
});

describe("Yarn Plug'n'Play", () => {
  it("refuses with the nodeLinker workaround when the packages are not in node_modules", async () => {
    const root = await temporary("plug-n-play-");
    await write(join(root, ".pnp.cjs"), "");
    await write(join(root, "package.json"), JSON.stringify({ name: "app" }));
    const refusal = await inspectKnexToolchain({
      projectRoot: root,
      tool,
    }).then(
      () => null,
      (error) => error,
    );
    expect(refusal).toMatchObject({
      code: "NATIVE_TOOL_PLUG_N_PLAY",
      category: "runtime_dependency_failure",
      message:
        "This project uses Yarn Plug'n'Play, which keeps packages in zip archives instead of node_modules, so Rehearsal can't verify node_modules/knex and node_modules/pg.",
      suggestions: [
        "Add nodeLinker: node-modules (or nodeLinker: pnpm) to .yarnrc.yml, run yarn install, then try again.",
      ],
    });
  });

  it("keeps the general refusal when nothing points at the install layout", async () => {
    const f = await linkedProject();
    await writeFile(
      join(f.pg, "package.json"),
      JSON.stringify({ name: "pg", version: "8.0.0", main: "index.js" }),
    );
    await expect(
      inspectKnexToolchain({ projectRoot: f.root, tool }),
    ).rejects.toThrow(/^Isolated Knex requires exact/u);
  });
});

describe("required packages nobody installed", () => {
  /** Knex declaring more than pnpm, npm or Bun would leave out, as Yarn leaves peers out. */
  const declaring = async (manifest, lockfile) => {
    const f = await linkedProject();
    await writeFile(
      join(f.knex, "package.json"),
      JSON.stringify({
        name: "knex",
        version: "3.3.0",
        main: "knex.js",
        ...manifest,
      }),
    );
    if (lockfile) await write(join(f.root, lockfile), "");
    return inspectKnexToolchain({ projectRoot: f.root, tool }).then(
      () => null,
      (error) => error,
    );
  };

  it.each([
    [
      "yarn.lock",
      "Yarn doesn't install peer dependencies. Run yarn add tarn, then try again.",
    ],
    ["pnpm-lock.yaml", "Run pnpm add tarn, then try again."],
    ["bun.lock", "Run bun add tarn, then try again."],
    [null, "Run npm install tarn, then try again."],
  ])(
    "names a missing peer and the add command for %s",
    async (lockfile, suggestion) => {
      const refusal = await declaring(
        { peerDependencies: { pg: "^8", tarn: "^3.0.2" } },
        lockfile,
      );
      expect(refusal).toMatchObject({
        code: "NATIVE_TOOL_PACKAGES_MISSING",
        category: "runtime_dependency_failure",
        message:
          "Rehearsal can't verify node_modules/knex and node_modules/pg, because tarn isn't installed. These packages, or packages they use, require it.",
        refused:
          "No migration tool code was loaded or run, and nothing was installed.",
        suggestions: [suggestion],
      });
    },
  );

  it("names every missing package, keeping an exact version a package requires", async () => {
    const refusal = await declaring(
      {
        dependencies: { "temporal-polyfill": "^0.3.0" },
        peerDependencies: { pg: "^8", "@prisma/cli-engine": "0.10.4" },
      },
      "yarn.lock",
    );
    expect(refusal).toMatchObject({
      code: "NATIVE_TOOL_PACKAGES_MISSING",
      message:
        "Rehearsal can't verify node_modules/knex and node_modules/pg, because @prisma/cli-engine and temporal-polyfill aren't installed. These packages, or packages they use, require them.",
      suggestions: [
        "Yarn doesn't install peer dependencies. Run yarn add @prisma/cli-engine@0.10.4 temporal-polyfill, then try again.",
      ],
    });
  });

  it("still lets optional peers and optional dependencies be absent", async () => {
    expect(
      await declaring({
        peerDependencies: { pg: "^8", tedious: "^18" },
        peerDependenciesMeta: { tedious: { optional: true } },
        optionalDependencies: { "pg-native": "^3" },
      }),
    ).toBeNull();
  });
});
