import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { spawn } from "@lydell/node-pty";
import { REHEARSAL_VERSION } from "../../dist/src/shared/diagnostics.mjs";
import { executePublicCli } from "../helpers/public_cli.mjs";

const roots = new Set();
const retainedRoots = new Set();
const cliUrl = pathToFileURL(
  join(process.cwd(), "dist/src/cli/rehearsal.mjs"),
).href;
const [major, minor, patch] = REHEARSAL_VERSION.split(/[.+-]/u);
const available = `${major}.${minor}.${Number(patch) + 1}`;

afterEach(async () => {
  for (const root of roots) {
    if (!retainedRoots.has(root))
      await rm(root, { recursive: true, force: true });
  }
  roots.clear();
});

const fixture = async () => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "rehearsal-startup-updates-")),
  );
  roots.add(root);
  const wrapper = join(root, "entry.mjs");
  const calls = join(root, "metadata.jsonl");
  await mkdir(join(root, "empty-path"));
  await writeFile(join(root, "package.json"), '{"private":true}\n');
  await writeFile(calls, "");
  await writeFile(
    wrapper,
    `import { appendFileSync } from "node:fs";
globalThis.fetch = async (url) => {
  appendFileSync(${JSON.stringify(calls)}, JSON.stringify(url) + "\\n");
  if (!/^https:\\/\\/registry\\.npmjs\\.org\\/@rehearsal-db%2Fcore\\/(latest|beta)$/u.test(String(url)))
    throw new Error("Unexpected test transport.");
  const response = new Response(JSON.stringify({
    name: "@rehearsal-db/core", version: ${JSON.stringify(available)},
    dist: {
      tarball: ${JSON.stringify(`https://registry.npmjs.org/@rehearsal-db/core/-/core-${available}.tgz`)},
      integrity: "sha512-" + Buffer.alloc(64).toString("base64")
    }
  }), { headers: { "content-type": "application/json" } });
  Object.defineProperty(response, "url", { value: String(url) });
  return response;
};
await import(${JSON.stringify(cliUrl)});
`,
  );
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !["CI", "CODEX_CI", "NODE_OPTIONS", "NODE_PATH"].includes(key),
    ),
  );
  return {
    root,
    wrapper,
    calls,
    environment: {
      ...environment,
      // Discover may inspect available tools; none can start in this fixture.
      PATH: join(root, "empty-path"),
      REHEARSAL_UPDATE_CHECK: "on",
      REHEARSAL_UPDATE_STATE_DIR: join(root, "cache"),
      TERM: "xterm-256color",
      NO_COLOR: "1",
    },
  };
};

const runInPty = (input, args) =>
  new Promise((resolve, reject) => {
    const terminal = spawn(process.execPath, [input.wrapper, ...args], {
      name: "xterm-256color",
      cols: 160,
      rows: 40,
      cwd: input.root,
      env: input.environment,
    });
    let output = "";
    let failure;
    let settled = false;
    let exitObserved = false;
    let forceTimer, exitTimer;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearTimeout(forceTimer);
      clearTimeout(exitTimer);
      data.dispose();
      exited.dispose();
      if (error) reject(error);
      else resolve(output);
    };
    const stop = (message) => {
      if (failure || settled) return;
      failure = new Error(message);
      try {
        terminal.kill();
      } catch {
        // Exit must be observed even if signalling fails.
      }
      if (settled) return;
      forceTimer = setTimeout(() => {
        if (exitObserved) return;
        try {
          terminal.kill("SIGKILL");
        } catch {
          // Preserve the fixture when process exit cannot be established.
        }
        if (!settled)
          exitTimer = setTimeout(() => {
            retainedRoots.add(input.root);
            finish(
              new AggregateError(
                [failure],
                `CLI terminal exit unconfirmed; fixture retained: ${input.root}`,
              ),
            );
          }, 500);
      }, 500);
    };
    const timeout = setTimeout(() => stop("CLI terminal timed out."), 10_000);
    const data = terminal.onData((chunk) => {
      if (failure || settled) return;
      output += chunk;
      if (Buffer.byteLength(output) > 65_536)
        stop("CLI terminal exceeded its output limit.");
    });
    const exited = terminal.onExit(({ exitCode }) => {
      exitObserved = true;
      finish(failure ?? (exitCode === 0 ? undefined : new Error(output)));
    });
  });

const expectReadOnly = async (input) => {
  expect(await readFile(join(input.root, "package.json"), "utf8")).toBe(
    '{"private":true}\n',
  );
  expect((await readdir(input.root)).sort()).toEqual([
    "empty-path",
    "entry.mjs",
    "metadata.jsonl",
    "package.json",
  ]);
};

describe("public CLI startup update notices", () => {
  it("warns in a real terminal and still completes ordinary discovery", async () => {
    const input = await fixture();
    const output = await runInPty(input, ["discover"]);
    expect(output).toContain(
      `Rehearsal update available: ${REHEARSAL_VERSION} → ${available}.`,
    );
    expect(output).toContain(
      `https://github.com/Ddupasquier/rehearsal-db/releases/tag/v${available}`,
    );
    expect(output).toContain(
      "https://ddupasquier.github.io/rehearsal-db/updating/",
    );
    expect(output).toContain("PROJECT PROFILE — READ ONLY");
    expect(output.indexOf("Rehearsal update available:")).toBeLessThan(
      output.indexOf("PROJECT PROFILE — READ ONLY"),
    );
    expect(
      (await readFile(input.calls, "utf8")).trim().split("\n"),
    ).toHaveLength(REHEARSAL_VERSION.includes("-") ? 2 : 1);
    await expectReadOnly(input);
  });

  it("keeps piped output and its command network-free", async () => {
    const input = await fixture();
    const { stdout, stderr } = await executePublicCli(
      process.execPath,
      [input.wrapper, "discover"],
      {
        cwd: input.root,
        env: input.environment,
        timeout: 10_000,
        killSignal: "SIGKILL",
      },
    );
    expect(stdout).toContain("PROJECT PROFILE — READ ONLY");
    expect(stdout).not.toContain("update available");
    expect(stderr).toBe("");
    expect(await readFile(input.calls, "utf8")).toBe("");
    await expectReadOnly(input);
  });

  it("keeps JSON valid and network-free even in a real terminal", async () => {
    const input = await fixture();
    const output = await runInPty(input, ["discover", "--json"]);
    const result = JSON.parse(output);
    expect(result).toMatchObject({ command: "discover", status: "success" });
    expect(result.data.safety).toMatchObject({
      projectCodeExecuted: false,
      environmentFilesRead: false,
      databaseContacted: false,
      containerEngineStarted: false,
    });
    expect(await readFile(input.calls, "utf8")).toBe("");
    await expectReadOnly(input);
  });
});
