import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { describe, it, expect, vi } from "vitest";
import {
  inspectPrisma8Contract,
  inspectPrisma8Toolchain,
  prisma8MigrationWorkerArgs,
} from "../../../../../../dist/src/runtime/migrations/native/prisma8/prisma8_toolchain.mjs";
const storageHash = "a".repeat(64),
  profileHash = "b".repeat(64);
const bytes = Buffer.from(
  JSON.stringify({
    schemaVersion: "1",
    target: "postgres",
    targetFamily: "sql",
    extensions: {},
    storage: { storageHash },
    profileHash,
  }),
);
async function setup({ corrupt = false, hang = false, expectedNodeMode } = {}) {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-prisma8-worker-"));
  const module = join(root, "sdk.mjs");
  await writeFile(
    module,
    `
 ${
   expectedNodeMode === undefined
     ? ""
     : `if ((process.env.ELECTRON_RUN_AS_NODE === '1') !== ${expectedNodeMode}) throw Error('bootstrap mode mismatch');
 if (['NODE_OPTIONS', 'REHEARSAL_WORKER_PRIVATE_CANARY', 'REHEARSAL_NATIVE_DATABASE_URL'].some(key => process.env[key] !== undefined)) throw Error('ambient environment leaked');`
 }
 console.log('private SQL canary'); console.error('private credentials canary'); ${hang ? "await new Promise(()=>{});" : ""}
 export default {contractSerializer:{hashCanonicalizationHooks:{},deserializeContract:({schemaVersion,...contract})=>contract}};
 export function createSnapshotContentVerifier(){return {assertSnapshotContentMatches(){}}}
 export function computeProfileHash(x){if(Object.keys(x.capabilities).length!==0)throw Error('wrong profile boundary');return '${corrupt ? "c".repeat(64) : profileHash}'};
 `,
  );
  return {
    root,
    toolchain: {
      sha256: "d".repeat(64),
      cliPath: fileURLToPath(
        new URL(
          "../../../../../../dist/src/runtime/migrations/native/prisma8/prisma8_worker.mjs",
          import.meta.url,
        ),
      ),
      controlApiPath: module,
      familyPath: module,
      targetPath: module,
      adapterPath: module,
      driverPath: module,
      hashingPath: module,
      snapshotStorePath: module,
    },
  };
}
describe("Prisma 8 worker boundary", () => {
  it("accepts the SDK internal contract without schemaVersion and returns only the owned receipt", async () => {
    const f = await setup();
    try {
      expect(
        await inspectPrisma8Contract({
          toolchain: f.toolchain,
          contractBytes: bytes,
          runtimeWorkdir: f.root,
        }),
      ).toEqual({ storageHash, profileHash });
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  });
  it.each([
    ["explicit Electron Node bootstrap", "1", true],
    ["ordinary Node", undefined, false],
    ["unrecognized bootstrap flag", "true", false],
  ])(
    "preserves only %s without ambient environment",
    async (_, flag, expectedNodeMode) => {
      const f = await setup({ expectedNodeMode });
      try {
        vi.stubEnv("ELECTRON_RUN_AS_NODE", flag);
        vi.stubEnv("NODE_OPTIONS", "--no-warnings");
        vi.stubEnv("REHEARSAL_WORKER_PRIVATE_CANARY", "private canary");
        vi.stubEnv("REHEARSAL_NATIVE_DATABASE_URL", "private database canary");
        expect(
          await inspectPrisma8Contract({
            toolchain: f.toolchain,
            contractBytes: bytes,
            runtimeWorkdir: f.root,
          }),
        ).toEqual({ storageHash, profileHash });
      } finally {
        vi.unstubAllEnvs();
        await rm(f.root, { recursive: true, force: true });
      }
    },
  );
  it("refuses profile corruption with a fixed private error", async () => {
    const f = await setup({ corrupt: true });
    try {
      await expect(
        inspectPrisma8Contract({
          toolchain: f.toolchain,
          contractBytes: bytes,
          runtimeWorkdir: f.root,
        }),
      ).rejects.toThrow("private details are withheld");
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  });
  it("requires the published raw schemaVersion before deserialization", async () => {
    const f = await setup();
    try {
      const raw = JSON.parse(bytes.toString());
      delete raw.schemaVersion;
      await expect(
        inspectPrisma8Contract({
          toolchain: f.toolchain,
          contractBytes: Buffer.from(JSON.stringify(raw)),
          runtimeWorkdir: f.root,
        }),
      ).rejects.toThrow("private details are withheld");
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  });
  it("refuses malformed JSON without private parser detail", async () => {
    const f = await setup();
    try {
      await expect(
        inspectPrisma8Contract({
          toolchain: f.toolchain,
          contractBytes: Buffer.from("private SQL canary"),
          runtimeWorkdir: f.root,
        }),
      ).rejects.toThrow("private details are withheld");
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  });
  it("honors an already aborted inspection", async () => {
    const f = await setup();
    try {
      const controller = new AbortController();
      controller.abort();
      await expect(
        inspectPrisma8Contract({
          toolchain: f.toolchain,
          contractBytes: bytes,
          runtimeWorkdir: f.root,
          signal: controller.signal,
        }),
      ).rejects.toThrow("private details are withheld");
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  });
  it("has no database credential argument and requires a target hash", async () => {
    const f = await setup();
    try {
      const args = prisma8MigrationWorkerArgs(f.toolchain, f.root, storageHash);
      expect(args.at(-1)).toBe(storageHash);
      expect(args.join(" ")).not.toContain("postgresql://");
      expect(() =>
        prisma8MigrationWorkerArgs(f.toolchain, f.root, "private canary"),
      ).toThrow();
    } finally {
      await rm(f.root, { recursive: true, force: true });
    }
  });
});

describe("Prisma 8 process-local exact-evidence reuse", () => {
  it("refuses drift, overridden target versions and nested component frameworks", async () => {
    const root = await mkdtemp(join(tmpdir(), "prisma8-evidence-"));
    try {
      for (const name of [
        "orm-toolchain",
        "orm-postgres",
        "orm-framework",
        "orm-family-sql",
        "orm-target-postgres",
      ]) {
        const directory = join(root, "node_modules/@prisma", name);
        await mkdir(join(directory, "dist"), { recursive: true });
        await writeFile(
          join(directory, "package.json"),
          JSON.stringify({
            name: `@prisma/${name}`,
            version: "8.0.0-rc.25",
            exports: {
              "./contract/hashing": "./dist/contract__hashing.mjs",
              "./family/control": "./dist/family__control.mjs",
              "./target/control": "./dist/target__control.mjs",
              "./adapter/control": "./dist/adapter__control.mjs",
              "./driver/control": "./dist/driver__control.mjs",
            },
          }),
        );
        const files = [
          "contract__hashing.mjs",
          "family__control.mjs",
          "target__control.mjs",
          "adapter__control.mjs",
          "driver__control.mjs",
          "cli__control-api.mjs",
          "migration-tools__contract-snapshot-store.mjs",
        ];
        for (const file of files)
          await writeFile(join(directory, "dist", file), "export {};\n");
      }
      const input = {
        projectRoot: root,
        tool: {
          ormVersion: "8.0.0-rc.25",
          packageDirectory: "node_modules/@prisma/orm-toolchain",
          postgresPackageDirectory: "node_modules/@prisma/orm-postgres",
        },
      };
      const first = await inspectPrisma8Toolchain(input);
      expect((await inspectPrisma8Toolchain(input)).sha256).toBe(first.sha256);
      await writeFile(
        join(
          root,
          "node_modules/@prisma/orm-postgres/dist/target__control.mjs",
        ),
        "export const changed = true;\n",
      );
      await expect(inspectPrisma8Toolchain(input)).rejects.toThrow(
        "private details are withheld",
      );
      expect((await inspectPrisma8Toolchain(input)).sha256).not.toBe(
        first.sha256,
      );
      // A fresh observation must refuse an npm override of the actual selected target.
      const targetManifest = join(
        root,
        "node_modules/@prisma/orm-target-postgres/package.json",
      );
      const targetMetadata = JSON.parse(await readFile(targetManifest, "utf8"));
      await writeFile(
        targetManifest,
        JSON.stringify({ ...targetMetadata, version: "8.0.0-rc.26" }),
      );
      await expect(inspectPrisma8Toolchain(input)).rejects.toThrow();
      await expect(inspectPrisma8Toolchain(input)).rejects.toThrow();
      await writeFile(targetManifest, JSON.stringify(targetMetadata));
      // A nested component framework must not differ from the control API's framework.
      const nestedFramework = join(
        root,
        "node_modules/@prisma/orm-target-postgres/node_modules/@prisma/orm-framework",
      );
      await mkdir(join(nestedFramework, "dist"), { recursive: true });
      await writeFile(
        join(nestedFramework, "package.json"),
        JSON.stringify({
          name: "@prisma/orm-framework",
          version: "8.0.0-rc.26",
          exports: { "./contract/hashing": "./dist/contract__hashing.mjs" },
        }),
      );
      await writeFile(
        join(nestedFramework, "dist/contract__hashing.mjs"),
        "export {};\n",
      );
      await expect(inspectPrisma8Toolchain(input)).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
