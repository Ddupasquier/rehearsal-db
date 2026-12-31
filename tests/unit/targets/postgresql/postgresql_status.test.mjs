import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { inspectPostgresqlRuntimeStatus } from "../../../../dist/src/targets/postgresql/postgresql_status.mjs";

const directories = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

const baseline = {
  baselineGenerationId: "20261009T120000Z-example",
  baselineDataSha256: "b".repeat(64),
  image: "postgres:17-alpine",
};

// The engine answers, and the sandbox's container exists but is stopped.
const stoppedContainer = async (_command, args) =>
  args[0] === "info"
    ? { status: 0, stdout: "" }
    : args[0] === "container"
      ? { status: 0, stdout: "c".repeat(64) }
      : { status: 0, stdout: "false" };

/** Inspect a sandbox whose runtime receipt matches the active baseline. */
const inspect = async (migrationFailureKept) => {
  const directory = await mkdtemp(join(tmpdir(), "postgresql-status-"));
  directories.push(directory);
  const runtimeMarkerPath = join(directory, "baseline.json");
  await writeFile(
    runtimeMarkerPath,
    JSON.stringify({
      target: "postgresql",
      generationId: baseline.baselineGenerationId,
      dataSha256: baseline.baselineDataSha256,
      image: baseline.image,
      databasePassword: "p".repeat(48),
    }),
  );
  return inspectPostgresqlRuntimeStatus({
    runCommand: stoppedContainer,
    containerName: "fixture-postgresql",
    databaseUser: "postgres",
    database: "postgres",
    databasePort: 55432,
    projectId: "fixture-rehearsal",
    runtimeMarkerPath,
    migrationFailureKept,
    ...baseline,
    candidateSha256: "a".repeat(64),
    candidates: [],
  });
};

it("reports a sandbox that keeps a failed migration as unverified, though its runtime receipt matches", async () => {
  expect(await inspect(true)).toMatchObject({
    state: "stopped",
    reason: "runtime_not_running",
    verifiedRuntimeAvailable: false,
    migrationFailureKept: true,
  });
});

it("reports the same sandbox as verified without a kept failure, as after a reset", async () => {
  expect(await inspect(false)).toMatchObject({
    state: "stopped",
    verifiedRuntimeAvailable: true,
    migrationFailureKept: false,
  });
});
