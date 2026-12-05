/** Core-owned process boundary. Only reviewed SDK JSON artifacts cross this boundary. */
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { parsePrisma8ArtifactJson } from "./prisma8_artifacts.mjs";
import {
  parsePrisma8CompiledBundle,
  readPrisma8CompiledFiles,
  PRISMA8_INVENTORY_LIMITS,
} from "./prisma8_inventory.mjs";
import type { Prisma8Toolchain } from "./prisma8_toolchain.mjs";
const invalid = () =>
  new Error("Prisma 8 worker refused an invalid or unsupported request.");
const importReviewed = (path: string) => import(pathToFileURL(path).href);
async function components(toolchain: Prisma8Toolchain) {
  const [api, family, target, adapter, driver, hashing, snapshots] =
    await Promise.all(
      [
        toolchain.controlApiPath,
        toolchain.familyPath,
        toolchain.targetPath,
        toolchain.adapterPath,
        toolchain.driverPath,
        toolchain.hashingPath,
        toolchain.snapshotStorePath,
      ].map(importReviewed),
    );
  return {
    api,
    family: family.default,
    target: target.default,
    adapter: adapter.default,
    driver: driver.default,
    hashing,
    snapshots,
  };
}
async function main() {
  const [mode, descriptor, directory, targetHash] = process.argv.slice(2);
  if (
    (mode !== "inspect" && mode !== "migrate") ||
    !descriptor ||
    descriptor.length > 32 * 1024
  )
    throw invalid();
  const toolchain = JSON.parse(descriptor) as Prisma8Toolchain;
  const expected = [
    "sha256",
    "cliPath",
    "controlApiPath",
    "familyPath",
    "targetPath",
    "adapterPath",
    "driverPath",
    "hashingPath",
    "snapshotStorePath",
  ].sort();
  if (
    !toolchain ||
    Object.keys(toolchain).sort().join() !== expected.join() ||
    !/^[a-f0-9]{64}$/u.test(toolchain.sha256)
  )
    throw invalid();
  for (const key of expected.filter((key) => key !== "sha256")) {
    const path = toolchain[key as keyof Prisma8Toolchain];
    if (
      typeof path !== "string" ||
      !isAbsolute(path) ||
      !path.endsWith(".mjs") ||
      /[\r\n\0]/u.test(path)
    )
      throw invalid();
  }
  const sdk = await components(toolchain);
  const verifier = sdk.snapshots.createSnapshotContentVerifier(
    sdk.target.contractSerializer.hashCanonicalizationHooks,
  );
  const inspect = (bytes: Uint8Array) => {
    const raw = parsePrisma8ArtifactJson(
      bytes,
      PRISMA8_INVENTORY_LIMITS.maximumFileBytes,
    ) as Record<string, unknown>;
    if (!raw || raw.schemaVersion !== "1") throw invalid();
    const contract = sdk.target.contractSerializer.deserializeContract(raw);
    if (
      contract.target !== "postgres" ||
      contract.targetFamily !== "sql" ||
      Object.keys(contract.extensions).length !== 0
    )
      throw invalid();
    verifier.assertSnapshotContentMatches(
      contract,
      contract.storage.storageHash,
      "contract.json",
    );
    // Pinned rc.25 SQL emitter deliberately hashes the empty capability matrix.
    // See orm-family-sql/derived-checks computeProfileHash call.
    const profileHash = sdk.hashing.computeProfileHash({
      target: contract.target,
      targetFamily: contract.targetFamily,
      capabilities: {},
    });
    if (profileHash !== contract.profileHash) throw invalid();
    return {
      storageHash: contract.storage.storageHash as string,
      profileHash: profileHash as string,
    };
  };
  if (mode === "inspect") {
    if (directory !== undefined || process.argv.length !== 4) throw invalid();
    const chunks: Buffer[] = [];
    let count = 0;
    for await (const chunk of process.stdin) {
      const bytes = Buffer.from(chunk);
      count += bytes.length;
      if (count > PRISMA8_INVENTORY_LIMITS.maximumFileBytes) throw invalid();
      chunks.push(bytes);
    }
    return inspect(Buffer.concat(chunks));
  }
  if (
    !directory ||
    !isAbsolute(directory) ||
    !targetHash ||
    !/^[a-f0-9]{64}$/u.test(targetHash) ||
    process.argv.length !== 6
  )
    throw invalid();
  const url = new URL(process.env.REHEARSAL_NATIVE_DATABASE_URL ?? "");
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !["127.0.0.1", "[::1]"].includes(url.hostname) ||
    !url.port ||
    !url.username ||
    !url.password ||
    url.pathname.length < 2 ||
    url.hash
  )
    throw invalid();
  const bundle = parsePrisma8CompiledBundle(
    await readPrisma8CompiledFiles(pathToFileURL(`${directory}/`)),
  );
  if (bundle.binding.storageHash !== targetHash) throw invalid();
  for (const [name, bytes] of bundle.files)
    if (name === "contract.json" || name.startsWith("snapshots/"))
      inspect(bytes);
  const client = sdk.api.createControlClient({
    family: sdk.family,
    target: sdk.target,
    adapter: sdk.adapter,
    driver: sdk.driver,
    extensions: [],
    connection: url.href,
  });
  try {
    const result = await client.migrate({
      invocation: { cwd: directory, configPath: undefined, dbGiven: true },
      contract: parsePrisma8ArtifactJson(
        bundle.files.get("contract.json")!,
        PRISMA8_INVENTORY_LIMITS.maximumFileBytes,
      ),
      migrationsDir: directory,
      target: { kind: "hash", hash: targetHash },
      permitPolicyChange: false,
    });
    if (!result || result.ok !== true) throw invalid();
    return { schemaVersion: 1, storageHash: targetHash };
  } finally {
    await client.close();
  }
}
// Nothing emitted by a dependency may disclose SQL, identifiers, credentials, or private diagnostics.
const write = process.stdout.write.bind(process.stdout);
const discard = (() => true) as typeof process.stdout.write;
process.stdout.write = discard;
process.stderr.write = discard;
try {
  write(JSON.stringify(await main()));
} catch {
  process.exitCode = 1;
}
