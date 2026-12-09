import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  probeCommand,
  probeLocation,
  probeSeconds,
  resolveProbeExecutable,
} from "../../../../dist/src/runtime/lifecycle/command_probe.mjs";
import {
  checkPostgresqlImage,
  checkSupabaseCli,
  DoctorCheckFailure,
} from "../../../../dist/src/runtime/lifecycle/doctor_command_checks.mjs";

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

/** A project with one fixture executable in node_modules/.bin, as npm installs it. */
const project = async (name, script) => {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-probe-"));
  roots.push(root);
  const bin = join(root, "node_modules", ".bin");
  const empty = join(root, "empty");
  await mkdir(bin, { recursive: true });
  await mkdir(empty);
  if (script) {
    await writeFile(join(bin, name), `#!/bin/sh\n${script}\n`);
    await chmod(join(bin, name), 0o755);
  }
  return {
    root,
    bin,
    environment: { PATH: `${bin}:/usr/bin:/bin` },
    absent: { PATH: empty },
  };
};
const failure = (run) => {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(DoctorCheckFailure);
    return { message: error.message, remediation: error.remediation };
  }
  throw new Error("expected the check to fail");
};

describe.skipIf(process.platform === "win32")("command probes", () => {
  it("reports an answering CLI's first output line and where it lives", async () => {
    const fixture = await project(
      "supabase",
      'echo "2.119.0"; echo "A new version is available" >&2',
    );
    const probe = probeCommand({
      command: "supabase",
      args: ["--version"],
      environment: fixture.environment,
    });
    expect(probe).toMatchObject({
      state: "answered",
      output: "2.119.0",
      executable: join(fixture.bin, "supabase"),
    });
    expect(
      checkSupabaseCli({
        projectRoot: fixture.root,
        environment: fixture.environment,
      }),
    ).toBe("2.119.0 at node_modules/.bin/supabase");
  });

  it("reads a version printed only on stderr", async () => {
    const fixture = await project("supabase", 'echo "1.2.3" >&2');
    expect(
      checkSupabaseCli({
        projectRoot: fixture.root,
        environment: fixture.environment,
      }),
    ).toBe("1.2.3 at node_modules/.bin/supabase");
  });

  it("reports a slow CLI as timed out, never as unavailable", async () => {
    const fixture = await project("supabase", "exec sleep 5");
    const started = Date.now();
    const result = failure(() =>
      checkSupabaseCli({
        projectRoot: fixture.root,
        environment: fixture.environment,
        timeoutMs: 300,
      }),
    );
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(result.message).toBe(
      "Supabase CLI at node_modules/.bin/supabase did not answer `supabase --version` within 300 ms.",
    );
    expect(result.message).not.toMatch(/unavailable|not found/u);
    expect(result.remediation).toMatch(/installed but did not answer in time/u);
    expect(result.remediation).not.toMatch(/^Install/u);
  });

  it("reports a CLI that exits with an error, with its code and time", async () => {
    const fixture = await project("supabase", "echo broken >&2; exit 3");
    const result = failure(() =>
      checkSupabaseCli({
        projectRoot: fixture.root,
        environment: fixture.environment,
      }),
    );
    expect(result.message).toMatch(
      /^Supabase CLI at node_modules\/\.bin\/supabase exited with code 3 for `supabase --version` after \d+ ms\.$/u,
    );
    expect(result.message).not.toContain("broken");
    expect(result.remediation).toBe(
      "Run `node_modules/.bin/supabase --version` to see the CLI's own error, then repair or reinstall it and retry.",
    );
  });

  it("reports a CLI stopped by a signal", async () => {
    const fixture = await project("supabase", "kill -9 $$");
    expect(
      failure(() =>
        checkSupabaseCli({
          projectRoot: fixture.root,
          environment: fixture.environment,
        }),
      ).message,
    ).toMatch(/ was stopped by SIGKILL for `supabase --version` after /u);
  });

  it("reports a missing CLI as not found, with install guidance", async () => {
    const fixture = await project("supabase");
    expect(
      probeCommand({
        command: "supabase",
        args: ["--version"],
        environment: fixture.absent,
      }),
    ).toMatchObject({ state: "not-found" });
    expect(
      failure(() =>
        checkSupabaseCli({
          projectRoot: fixture.root,
          environment: fixture.absent,
        }),
      ),
    ).toEqual({
      message: "Supabase CLI was not found on PATH.",
      remediation: "Install the Supabase CLI in the project and retry.",
    });
  });

  it("classifies the PostgreSQL image inspection the same way", async () => {
    const check = async (script, environment, timeoutMs) => {
      const fixture = await project("docker", script);
      return failure(() =>
        checkPostgresqlImage({
          image: "postgres:17-alpine",
          endpoint: "unix:///var/run/docker.sock",
          environment: environment?.(fixture) ?? fixture.environment,
          ...(timeoutMs ? { timeoutMs } : {}),
        }),
      );
    };
    expect(await check("exit 1")).toEqual({
      message: "PostgreSQL image postgres:17-alpine is unavailable locally.",
      remediation: "Pull and review postgres:17-alpine, then retry.",
    });
    expect((await check("exit 125")).message).toMatch(
      /^Docker exited with code 125 for `image inspect postgres:17-alpine` after /u,
    );
    expect(await check("exec sleep 5", undefined, 300)).toEqual({
      message:
        "Docker did not answer `image inspect postgres:17-alpine` within 300 ms.",
      remediation:
        "Check that the selected local engine responds (`docker info`), then retry.",
    });
    expect(await check(undefined, (fixture) => fixture.absent)).toEqual({
      message: "Docker CLI was not found on PATH.",
      remediation: "Install the Docker CLI for your local engine, then retry.",
    });
    const fixture = await project("docker", "exit 0");
    expect(
      checkPostgresqlImage({
        image: "postgres:17-alpine",
        endpoint: "unix:///var/run/docker.sock",
        environment: fixture.environment,
      }),
    ).toBe("postgres:17-alpine");
  });
});

describe("probe locations", () => {
  it("names the file PATH resolves, skipping non-executable entries", async () => {
    const fixture = await project("supabase", "true");
    const shadow = join(fixture.root, "shadow");
    await mkdir(shadow);
    await writeFile(join(shadow, "supabase"), "not executable\n");
    await chmod(join(shadow, "supabase"), 0o644);
    if (process.platform !== "win32")
      expect(
        resolveProbeExecutable("supabase", {
          PATH: `${shadow}:${fixture.bin}`,
        }),
      ).toBe(join(fixture.bin, "supabase"));
    expect(resolveProbeExecutable("supabase", fixture.absent)).toBeNull();
  });

  it("applies PATHEXT on Windows", async () => {
    const fixture = await project("supabase.CMD", "true");
    expect(
      resolveProbeExecutable(
        "supabase",
        { Path: fixture.bin, PATHEXT: ".EXE;.CMD" },
        "win32",
      ),
    ).toBe(join(fixture.bin, "supabase.CMD"));
  });

  it.skipIf(process.platform === "win32")(
    "shows project files relative to the project and others in full",
    () => {
      expect(
        probeLocation("/work/app/node_modules/.bin/supabase", "/work/app"),
      ).toBe("node_modules/.bin/supabase");
      expect(probeLocation("/opt/homebrew/bin/supabase", "/work/app")).toBe(
        "/opt/homebrew/bin/supabase",
      );
      expect(probeLocation("/work/application/bin/supabase", "/work/app")).toBe(
        "/work/application/bin/supabase",
      );
      expect(probeLocation(null, "/work/app")).toBeNull();
    },
  );
});

it("reports probe times in milliseconds under a second, else seconds", () => {
  expect([0, 31.4, 999, 1000, 3225, 10000].map(probeSeconds)).toEqual([
    "0 ms",
    "31 ms",
    "999 ms",
    "1.0 s",
    "3.2 s",
    "10.0 s",
  ]);
});
