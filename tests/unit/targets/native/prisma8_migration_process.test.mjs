import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { deployPrisma8Migrations } from "../../../../dist/src/targets/native/prisma8_migration_process.mjs";
import {
  readPrisma8CompiledFiles,
  parsePrisma8CompiledBundle,
} from "../../../../dist/src/runtime/migrations/native/prisma8/prisma8_inventory.mjs";
// Only executable-dependency admission is synthetic. Real inventory, private-copy
// validation, owned child execution and the shipped Prisma8 worker remain active.
const admitted = vi.hoisted(() => ({ toolchain: null }));
vi.mock(
  "../../../../dist/src/runtime/migrations/native/prisma8/prisma8_toolchain.mjs",
  async (original) => ({
    ...(await original()),
    inspectPrisma8Toolchain: async () => admitted.toolchain,
  }),
);
const roots = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  admitted.toolchain = null;
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
const sha = (value) => createHash("sha256").update(value).digest("hex");
const canonical = (value) =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, canonical(value[key])]),
        )
      : value;
const digest = (value) => sha(JSON.stringify(canonical(value)));
async function fixture(expectedNodeMode) {
  const root = await mkdtemp(join(tmpdir(), "prisma8-execution-bootstrap-"));
  roots.push(root);
  const directory = join(root, "migrations"),
    runtimeWorkdir = join(root, "runtime"),
    module = join(root, "sdk.mjs"),
    witness = join(root, "worker.json");
  const storageHash = "a".repeat(64),
    profileHash = "b".repeat(64),
    toolchainSha256 = "c".repeat(64);
  const metadata = {
      from: null,
      to: storageHash,
      providedInvariants: [],
      createdAt: "2026-05-09T04:27:33.360Z",
    },
    ops = [
      {
        id: "synthetic",
        label: "synthetic",
        operationClass: "additive",
        execute: [],
      },
    ];
  const contract = {
    schemaVersion: "1",
    target: "postgres",
    targetFamily: "sql",
    profileHash,
    extensions: {},
    storage: { storageHash },
  };
  for (const [name, value] of [
    ["contract.json", contract],
    [
      "app/first/migration.json",
      { ...metadata, migrationHash: digest([digest(metadata), digest(ops)]) },
    ],
    ["app/first/ops.json", ops],
    [`snapshots/${storageHash}/contract.json`, contract],
  ]) {
    await mkdir(join(directory, name, ".."), { recursive: true });
    await writeFile(join(directory, name), JSON.stringify(value));
  }
  await mkdir(runtimeWorkdir);
  await writeFile(
    module,
    `
import fs from 'node:fs/promises';
if((process.env.ELECTRON_RUN_AS_NODE==='1')!==${expectedNodeMode})throw Error('bootstrap mismatch');
if(['NODE_OPTIONS','REHEARSAL_EXECUTION_PRIVATE_CANARY','PGHOST'].some(key=>key in process.env))throw Error('ambient environment leaked');
export default {contractSerializer:{hashCanonicalizationHooks:{},deserializeContract:({schemaVersion,...contract})=>contract}};
export function createSnapshotContentVerifier(){return {assertSnapshotContentMatches(){}}}
export function computeProfileHash(){return '${profileHash}'}
export function createControlClient(){return {async migrate(input){
  if(input.permitPolicyChange!==false||input.invocation.configPath!==undefined||input.target.hash!=='${storageHash}')throw Error('worker contract mismatch');
  const url=new URL(process.env.REHEARSAL_NATIVE_DATABASE_URL);
  await fs.writeFile(${JSON.stringify(witness)},JSON.stringify({nodeMode:process.env.ELECTRON_RUN_AS_NODE??null,privateWorkspace:process.cwd().startsWith(${JSON.stringify(runtimeWorkdir)}+'/'),loopback:url.hostname==='127.0.0.1',policyChange:input.permitPolicyChange}));
  return {ok:true};
},async close(){}}}
`,
  );
  const toolchain = {
    sha256: toolchainSha256,
    cliPath: fileURLToPath(
      new URL(
        "../../../../dist/src/runtime/migrations/native/prisma8/prisma8_worker.mjs",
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
  };
  admitted.toolchain = toolchain;
  const inventory = parsePrisma8CompiledBundle(
    await readPrisma8CompiledFiles(pathToFileURL(directory + "/")),
  );
  return {
    witness,
    runtimeWorkdir,
    options: {
      phase: "candidate",
      projectRoot: root,
      tool: {
        kind: "prisma8",
        ormVersion: "8.0.0-rc.25",
        packageDirectory: "node_modules/@prisma/orm-toolchain",
        postgresPackageDirectory: "node_modules/@prisma/orm-postgres",
        contractFile: "migrations/contract.json",
      },
      directory,
      contractFile: join(directory, "contract.json"),
      runtimeWorkdir,
      entries: inventory.entries,
      binding: { ...inventory.binding, toolchainSha256 },
      databaseUrl:
        "postgresql://rehearsal:synthetic-password@127.0.0.1:58322/rehearsal",
      assertOwnedTarget: async () => "d".repeat(64),
      assertExpectedBaseline: async () => {},
    },
  };
}
it.each([
  ["explicit Electron Node mode", "1", true],
  ["ordinary Node", undefined, false],
  ["unrecognized ambient mode", "true", false],
])(
  "runs the real compiled migration worker with %s and no ambient credentials",
  async (_, flag, expectedNodeMode) => {
    const f = await fixture(expectedNodeMode);
    vi.stubEnv("ELECTRON_RUN_AS_NODE", flag);
    vi.stubEnv("NODE_OPTIONS", "--no-warnings");
    vi.stubEnv("REHEARSAL_EXECUTION_PRIVATE_CANARY", "private canary");
    vi.stubEnv("PGHOST", "hosted.example");
    await deployPrisma8Migrations(f.options);
    expect(JSON.parse(await readFile(f.witness, "utf8"))).toEqual({
      nodeMode: expectedNodeMode ? "1" : null,
      privateWorkspace: true,
      loopback: true,
      policyChange: false,
    });
    expect(await readdir(f.runtimeWorkdir)).toEqual([]);
  },
);
