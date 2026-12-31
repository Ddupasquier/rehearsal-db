/** Persistent application-session checks shared by installed-consumer scenarios. */

import { spawn as spawnProcess } from "node:child_process";
import { join } from "node:path";
import { spawn as spawnTerminal } from "@lydell/node-pty";
import { createCleanProcessEnvironment } from "../../../dist/src/shared/process_environment.mjs";

// `rehearsal open` starts and verifies the database runtime, then starts the
// application and waits for its own readiness check before it prints SANDBOX
// READY. On a slow WSL2 runner the two runtime steps alone took 23 to 30
// seconds, so the time before SANDBOX READY has its own, longer limit.
const OPEN_START_LIMIT_MS = 120_000;
// After SANDBOX READY the application has passed Rehearsal's readiness check,
// so its address must answer within this limit.
const READY_RESPONSE_LIMIT_MS = 30_000;

const waitForReady = async ({ childExited, output, url }) => {
  const started = Date.now();
  let deadline = started + OPEN_START_LIMIT_MS;
  let sandboxReady = false;
  let attempts = 0;
  let lastStatus = null;
  let lastError = "none";
  // The response limit starts when SANDBOX READY first appears.
  const noteSandboxReady = () => {
    if (!sandboxReady && output().includes("SANDBOX READY")) {
      sandboxReady = true;
      deadline = Date.now() + READY_RESPONSE_LIMIT_MS;
    }
    return sandboxReady;
  };
  while (Date.now() < deadline) {
    if (childExited?.()) break;
    noteSandboxReady();
    try {
      attempts += 1;
      const response = await fetch(url, { signal: AbortSignal.timeout(500) });
      lastStatus = response.status;
      lastError = "none";
      if (response.status === 200 && noteSandboxReady()) return;
    } catch (error) {
      const code = error?.cause?.code ?? error?.code;
      lastError = [
        "ECONNREFUSED",
        "ECONNRESET",
        "ENOTFOUND",
        "EAI_AGAIN",
        "ETIMEDOUT",
      ].includes(code)
        ? code
        : error?.name === "TimeoutError"
          ? "timeout"
          : "unknown";
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    `Persistent application did not become ready: ${output() || "no output"}; SANDBOX READY=${sandboxReady ? "yes" : "no"}; waited=${((Date.now() - started) / 1_000).toFixed(1)}s; attempts=${attempts}; last HTTP status=${lastStatus ?? "none"}; last error=${lastError}`,
  );
};

const assertClosed = async (url) => {
  try {
    await fetch(url, { signal: AbortSignal.timeout(500) });
    throw new Error(
      "Persistent application child remained reachable after exit.",
    );
  } catch (error) {
    if (
      error?.message ===
      "Persistent application child remained reachable after exit."
    ) {
      throw error;
    }
  }
};

const assertShutdownReceipt = (output) => {
  if (
    !output.includes("Application stopped after SIGINT.") ||
    !output.includes("database and Storage changes were preserved")
  ) {
    throw new Error(
      `Persistent application shutdown receipt is invalid: ${output}`,
    );
  }
};

const assertApplicationAddress = (output, url) => {
  if (!output.split(/\r?\n/u).includes(`Application: ${url}`)) {
    throw new Error(`Persistent application URL receipt is invalid: ${output}`);
  }
};

export const openApplicationSession = async ({ cwd, url, whileReady }) => {
  const child = spawnProcess(
    join(cwd, "node_modules/.bin/rehearsal"),
    ["open", "--plain"],
    {
      cwd,
      env: createCleanProcessEnvironment(),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const exit = new Promise((resolve) =>
    child.once("exit", (status, signal) => resolve({ status, signal })),
  );
  try {
    await waitForReady({
      childExited: () => child.exitCode !== null,
      output: () => stdout || stderr,
      url,
    });
    await whileReady?.();
  } catch (error) {
    child.kill("SIGTERM");
    await exit;
    throw error;
  } finally {
    if (child.exitCode === null) child.kill("SIGINT");
  }
  const ended = await exit;
  if (ended.status !== 0) {
    throw new Error(
      `Persistent application session failed: ${stdout || stderr || `exit ${ended.status ?? ended.signal}`}`,
    );
  }
  assertApplicationAddress(stdout, url);
  assertShutdownReceipt(stdout);
  await assertClosed(url);
  return stdout;
};

export const openApplicationTerminalSession = async ({ cwd, url }) => {
  // Exercise the exact installed CLI's PTY lifecycle, not npm's wrapper/spinner.
  const terminal = spawnTerminal(
    join(cwd, "node_modules/.bin/rehearsal"),
    ["open", "--plain"],
    {
      name: "xterm-256color",
      cols: 100,
      rows: 40,
      cwd,
      env: createCleanProcessEnvironment(),
    },
  );
  let output = "";
  let exited = false;
  terminal.onData((chunk) => {
    output += chunk;
  });
  const exit = new Promise((resolve) =>
    terminal.onExit((result) => {
      exited = true;
      resolve(result);
    }),
  );
  try {
    await waitForReady({
      childExited: () => exited,
      output: () => output,
      url,
    });
  } catch (error) {
    terminal.kill();
    let killTimeout;
    await Promise.race([
      exit,
      new Promise((resolve) => {
        killTimeout = setTimeout(resolve, 1_000);
      }),
    ]).finally(() => clearTimeout(killTimeout));
    throw error;
  }
  let ended;
  try {
    terminal.write("\u0003");
    // The application must close promptly. Database retirement starts only
    // after holdApplicationSession returns; its graceful stop and receipt
    // verification are a separate, fixed fixture phase, not app shutdown.
    const applicationDeadline = Date.now() + 10_000;
    while (!exited) {
      if (output.includes("Stopping the disposable local runtime")) {
        await assertClosed(url);
        break;
      }
      if (Date.now() >= applicationDeadline)
        throw new Error(
          `Terminal Ctrl+C application shutdown timed out: ${output}`,
        );
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    let cleanupTimeout;
    ended = await Promise.race([
      exit,
      new Promise((_, reject) => {
        cleanupTimeout = setTimeout(
          () =>
            reject(
              new Error(`Terminal owned runtime cleanup timed out: ${output}`),
            ),
          60_000,
        );
      }),
    ]).finally(() => clearTimeout(cleanupTimeout));
  } catch (error) {
    if (!exited) {
      terminal.kill();
      let killTimeout;
      await Promise.race([
        exit,
        new Promise((resolve) => {
          killTimeout = setTimeout(resolve, 1_000);
        }),
      ]).finally(() => clearTimeout(killTimeout));
    }
    throw error;
  }
  if (ended.exitCode !== 0) {
    throw new Error(
      `Terminal Ctrl+C exited ${ended.exitCode}: ${output || "no output"}`,
    );
  }
  assertApplicationAddress(output, url);
  assertShutdownReceipt(output);
  await assertClosed(url);
  return output;
};

const waitForTerminalText = async ({
  output,
  childExited,
  text,
  timeoutMs = 30_000,
}) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (output().includes(text)) return;
    if (childExited()) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    `Interactive identity connection did not reach ${text}: ${output() || "no output"}`,
  );
};

export const connectIdentityTerminalSession = async ({
  cwd,
  url,
  environment,
  alreadyConnected = false,
  confirm = true,
}) => {
  const terminal = spawnTerminal(
    join(cwd, "node_modules/.bin/rehearsal"),
    ["identity", "connect", "--identity=approved-owner", "--plain"],
    {
      name: "xterm-256color",
      cols: 110,
      rows: 40,
      cwd,
      env: createCleanProcessEnvironment({ overrides: environment }),
    },
  );
  let output = "";
  let exited = false;
  terminal.onData((chunk) => {
    output += chunk;
  });
  const exit = new Promise((resolve) =>
    terminal.onExit((result) => {
      exited = true;
      resolve(result);
    }),
  );
  try {
    if (alreadyConnected) {
      await waitForTerminalText({
        output: () => output,
        childExited: () => exited,
        text: "COPIED ACCOUNT — ALREADY CONNECTED",
        timeoutMs: 60_000,
      });
    } else {
      await waitForTerminalText({
        output: () => output,
        childExited: () => exited,
        text: "Connect my copied account using exactly this plan? (y/N)",
        timeoutMs: 60_000,
      });
      terminal.write(confirm ? "y\r" : "n\r");
      await waitForTerminalText({
        output: () => output,
        childExited: () => exited,
        text: confirm
          ? "COPIED ACCOUNT — CONNECTED"
          : "COPIED ACCOUNT — CANCELLED",
        timeoutMs: 90_000,
      });
    }
    if (!confirm) {
      const ended = await exit;
      if (ended.exitCode !== 0 || !output.includes("Nothing was changed")) {
        throw new Error(
          `Declined identity connection was unsafe: ${output || `exit ${ended.exitCode}`}`,
        );
      }
      await assertClosed(url);
      return output;
    }
    const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
    if (response.status !== 200) {
      throw new Error(
        `Connected application returned HTTP ${response.status}.`,
      );
    }
  } catch (error) {
    terminal.kill();
    await exit;
    throw error;
  }
  terminal.write("\u0003");
  let exitTimeout;
  const ended = await Promise.race([
    exit,
    new Promise((_, reject) => {
      exitTimeout = setTimeout(
        () =>
          reject(new Error(`Identity connection Ctrl+C timed out: ${output}`)),
        10_000,
      );
    }),
  ]).finally(() => clearTimeout(exitTimeout));
  if (ended.exitCode !== 0) {
    throw new Error(
      `Interactive identity connection exited ${ended.exitCode}: ${output || "no output"}`,
    );
  }
  await assertClosed(url);
  return output;
};

export const cancelIdentityTerminalSession = async ({
  cwd,
  url,
  environment,
  control = "z",
}) => {
  const terminal = spawnTerminal(
    join(cwd, "node_modules/.bin/rehearsal"),
    ["identity", "connect", "--identity=approved-owner", "--plain"],
    {
      name: "xterm-256color",
      cols: 110,
      rows: 40,
      cwd,
      env: createCleanProcessEnvironment({ overrides: environment }),
    },
  );
  let output = "";
  let exited = false;
  terminal.onData((chunk) => {
    output += chunk;
  });
  const exit = new Promise((resolve) =>
    terminal.onExit((result) => {
      exited = true;
      resolve(result);
    }),
  );
  try {
    await waitForTerminalText({
      output: () => output,
      childExited: () => exited,
      text: "SIGN IN TO THE SANDBOX",
      timeoutMs: 60_000,
    });
    const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
    if (response.status !== 200) {
      throw new Error(
        `Identity connection application returned HTTP ${response.status}.`,
      );
    }
  } catch (error) {
    terminal.kill();
    await exit;
    throw error;
  }
  terminal.write(control === "c" ? "\u0003" : "\u001a");
  let exitTimeout;
  const ended = await Promise.race([
    exit,
    new Promise((_, reject) => {
      exitTimeout = setTimeout(
        () =>
          reject(
            new Error(`Identity connection cancellation timed out: ${output}`),
          ),
        10_000,
      );
    }),
  ]).finally(() => clearTimeout(exitTimeout));
  if (
    ended.exitCode !== 0 ||
    !output.includes("COPIED ACCOUNT CONNECTION CANCELLED") ||
    !output.includes("Nothing was changed")
  ) {
    throw new Error(
      `Interactive identity cancellation was unsafe: ${output || `exit ${ended.exitCode}`}`,
    );
  }
  await assertClosed(url);
  return output;
};
