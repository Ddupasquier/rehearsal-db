import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { inspectMysqlRuntimeStatus } from "../../../../dist/src/targets/mysql/mysql_status.mjs";

const directories = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

/** Inspect a stopped sandbox whose runtime receipt matches the active baseline. */
const inspect = async (target, migrationFailureKept) => {
  const directory = await mkdtemp(join(tmpdir(), `${target}-status-`));
  directories.push(directory);
  const identity = {
    target,
    generationId: "20261009T120000Z-example",
    dataSha256: "b".repeat(64),
    image: `${target}:fixture`,
    sqlMode: "STRICT_ALL_TABLES",
    collation: "utf8mb4_0900_ai_ci",
  };
  const runtimeMarkerPath = join(directory, "baseline.json");
  await writeFile(
    runtimeMarkerPath,
    JSON.stringify({ ...identity, databasePassword: "f".repeat(48) }),
  );
  return inspectMysqlRuntimeStatus({
    engineAvailable: async () => true,
    inspectState: async () => "stopped",
    serving: async () => false,
    identity,
    runtimeMarkerPath,
    migrationFailureKept,
    projectId: "fixture-rehearsal",
    databasePort: 59436,
    database: "app",
    candidateSha256: "a".repeat(64),
    candidates: [],
  });
};

it.each(["mysql", "mariadb"])(
  "reports a %s sandbox that keeps a failed migration as unverified, and verified once it is gone",
  async (target) => {
    expect(await inspect(target, true)).toMatchObject({
      runtimeTarget: target,
      state: "stopped",
      verifiedRuntimeAvailable: false,
      migrationFailureKept: true,
    });
    expect(await inspect(target, false)).toMatchObject({
      runtimeTarget: target,
      state: "stopped",
      verifiedRuntimeAvailable: true,
      migrationFailureKept: false,
    });
  },
);
