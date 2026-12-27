import { createServer } from "node:http";
import { EventEmitter } from "node:events";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildApplicationEnvironment,
  holdApplicationSession,
  runHttpProofs,
  startApplicationSession,
  summarizeProjectCommandFailure,
} from "../../../dist/src/application/session.mjs";
import { runApplicationSessionTask } from "../../../dist/src/application/interactive_task.mjs";
import { runWithOperationCancellation } from "../../../dist/src/shared/cancellation.mjs";
import {
  applicationArgumentCases,
  invalidApplicationCommandCases,
} from "../../helpers/application_command_cases.mjs";

const roots = [];
const servers = [];

const availablePort = async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
};

const applicationCommandFixture = async () => {
  const root = await mkdtemp(join(tmpdir(), "rehearsal-command-session-"));
  roots.push(root);
  const environmentPath = join(root, "runtime.env");
  await writeFile(environmentPath, "", { mode: 0o600 });
  const spawnImplementation = vi.fn(() => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.exitCode = null;
    child.signalCode = null;
    queueMicrotask(() => child.emit("spawn"));
    return child;
  });
  return {
    cwd: root,
    files: { primary: environmentPath },
    mappings: {},
    readiness: { url: "http://127.0.0.1:5275" },
    spawnImplementation,
    fetchImplementation: async () => ({ status: 200 }),
    signalTarget: new EventEmitter(),
    input: null,
    portPreflight: vi.fn(async () => undefined),
  };
};

const withDiagnosticChunks = async (chunks, check) => {
  const fixture = await applicationCommandFixture();
  const session = await startApplicationSession({
    ...fixture,
    command: "fixture-program",
  });
  const child = fixture.spawnImplementation.mock.results[0].value;
  try {
    for (const [stream, chunk] of chunks) child[stream].emit("data", chunk);
    await check(session, child);
  } finally {
    await session.stop();
  }
};

afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise((resolve) => server.close(resolve))),
  );
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true })),
  );
});

describe("package-owned application sessions", () => {
  describe.each(["stdout", "stderr"])("%s diagnostic byte counts", (stream) => {
    it.each(["é", "€", "🌱"])(
      "counts split UTF-8 %s as its original bytes",
      async (text) => {
        const bytes = Buffer.from(text);
        await withDiagnosticChunks(
          [...bytes].map((byte) => [stream, Buffer.from([byte])]),
          (session) => {
            expect(session.diagnostics()).toEqual({
              stdoutBytes: stream === "stdout" ? bytes.length : 0,
              stderrBytes: stream === "stderr" ? bytes.length : 0,
            });
          },
        );
      },
    );

    it.each([
      { bytes: [0xc3] },
      { bytes: [0xe2, 0x82] },
      { bytes: [0xf0, 0x9f, 0x8c] },
    ])(
      "counts incomplete trailing bytes $bytes without decoding",
      async ({ bytes }) => {
        await withDiagnosticChunks(
          bytes.map((byte) => [stream, Buffer.from([byte])]),
          (session, child) => {
            child[stream].emit("end");
            expect(session.diagnostics()).toEqual({
              stdoutBytes: stream === "stdout" ? bytes.length : 0,
              stderrBytes: stream === "stderr" ? bytes.length : 0,
            });
          },
        );
      },
    );

    it("counts output beyond the former retained tail", async () => {
      const bytes = Buffer.alloc(64 * 1024 + 17, 0x78);
      await withDiagnosticChunks([[stream, bytes]], (session, child) => {
        expect(session.diagnostics()[`${stream}Bytes`]).toBe(bytes.length);
        child[stream].emit("data", Buffer.from("🌱"));
        expect(session.diagnostics()[`${stream}Bytes`]).toBe(bytes.length + 4);
      });
    });
  });

  it("keeps raw byte counts independent for interleaved streams", async () => {
    await withDiagnosticChunks(
      [
        ["stdout", Buffer.from([0xf0])],
        ["stderr", Buffer.from([0xe2, 0x82])],
        ["stdout", Buffer.from([0x9f, 0x8c])],
        ["stderr", Buffer.from([0xac])],
        ["stdout", Buffer.from([0xb1])],
      ],
      (session) => {
        expect(session.diagnostics()).toEqual({
          stdoutBytes: 4,
          stderrBytes: 3,
        });
      },
    );
  });

  it("saturates diagnostic byte counts at the safe integer boundary", async () => {
    await withDiagnosticChunks([], (session, child) => {
      const chunk = Buffer.from([0x78]);
      // Synthetic byte sizes exercise the numeric bound without allocating petabytes.
      const byteLength = vi
        .spyOn(Buffer, "byteLength")
        .mockReturnValue(Number.MAX_SAFE_INTEGER - 1);
      let before;
      try {
        child.stdout.emit("data", chunk);
        child.stderr.emit("data", chunk);
        before = session.diagnostics();
        byteLength.mockReturnValue(10);
        child.stdout.emit("data", chunk);
        child.stderr.emit("data", chunk);
        byteLength.mockReturnValue(1);
        child.stdout.emit("data", chunk);
        child.stderr.emit("data", chunk);
      } finally {
        byteLength.mockRestore();
      }
      expect(before).toEqual({
        stdoutBytes: Number.MAX_SAFE_INTEGER - 1,
        stderrBytes: Number.MAX_SAFE_INTEGER - 1,
      });
      expect(session.diagnostics()).toEqual({
        stdoutBytes: Number.MAX_SAFE_INTEGER,
        stderrBytes: Number.MAX_SAFE_INTEGER,
      });
    });
  });

  it.each(applicationArgumentCases)(
    "preserves $name in application startup without a shell",
    async ({ source, args }) => {
      const fixture = await applicationCommandFixture();
      const session = await startApplicationSession({
        ...fixture,
        command: `fixture-program ${source}`,
      });
      try {
        expect(fixture.spawnImplementation.mock.calls[0].slice(0, 2)).toEqual([
          "fixture-program",
          args,
        ]);
        expect(
          fixture.spawnImplementation.mock.calls[0][2].shell ?? false,
        ).toBe(false);
      } finally {
        await session.stop();
      }
    },
  );

  it.each(invalidApplicationCommandCases)(
    "rejects $name before application startup",
    async ({ source, error }) => {
      const fixture = await applicationCommandFixture();
      await expect(
        startApplicationSession({ ...fixture, command: source }),
      ).rejects.toThrow(
        `Application command ${error === "empty" ? "is empty." : "contains an unmatched quote."}`,
      );
      expect(fixture.portPreflight).not.toHaveBeenCalled();
      expect(fixture.spawnImplementation).not.toHaveBeenCalled();
    },
  );

  it.each(["SIGINT", "SIGTSTP"])(
    "keeps ready %s as a handled close inside an outer Open cancellation boundary",
    async (signal) => {
      const signals = new EventEmitter();
      const input = new EventEmitter();
      input.isTTY = false;
      const session = {
        ready: { url: "http://127.0.0.1:5175", status: 200 },
        wait: () => new Promise(() => undefined),
        stop: vi.fn(async () => undefined),
        diagnostics: () => ({ stdoutBytes: 0, stderrBytes: 0 }),
      };
      await expect(
        runWithOperationCancellation({
          signalTarget: signals,
          input,
          task: () =>
            holdApplicationSession({
              session,
              signalTarget: signals,
              input,
              onReady: () => signals.emit(signal),
            }),
        }),
      ).resolves.toMatchObject({ signal });
      expect(session.stop).toHaveBeenCalledOnce();
      expect(signals.eventNames()).toEqual([]);
      expect(input.listenerCount("data")).toBe(0);
    },
  );

  it.each([false, true])(
    "retires an already-ready session on cancelled handoff; stop failure=%s",
    async (stopFails) => {
      const signals = new EventEmitter();
      const input = new EventEmitter();
      input.isTTY = false;
      const cleanupError = new Error("owned handoff stop failed");
      const onReady = vi.fn();
      const session = {
        ready: { url: "http://127.0.0.1:5175", status: 200 },
        wait: () => new Promise(() => undefined),
        stop: vi.fn(async () => {
          if (stopFails) throw cleanupError;
        }),
        diagnostics: () => ({ stdoutBytes: 0, stderrBytes: 0 }),
      };
      const operation = runWithOperationCancellation({
        signalTarget: signals,
        input,
        task: async () => {
          signals.emit("SIGINT");
          return holdApplicationSession({
            session,
            signalTarget: signals,
            input,
            onReady,
          });
        },
      });
      if (stopFails) {
        await expect(operation).rejects.toBeInstanceOf(AggregateError);
        await expect(operation).rejects.toMatchObject({
          errors: [
            expect.objectContaining({ code: "OPERATION_CANCELLED" }),
            cleanupError,
          ],
        });
      } else
        await expect(operation).rejects.toMatchObject({
          category: "operation_cancelled",
          code: "OPERATION_CANCELLED",
          exitCode: 130,
        });
      expect(onReady).not.toHaveBeenCalled();
      expect(session.stop).toHaveBeenCalledOnce();
      expect(signals.eventNames()).toEqual([]);
    },
  );

  it("reports exit status and byte counts without echoing project output", () => {
    const summary = summarizeProjectCommandFailure({
      status: 7,
      stdout: "private stdout failure",
      stderr: "",
    });
    expect(summary).toBe(
      "exit 7; stdout 22 bytes; stderr 0 bytes; output withheld",
    );
    expect(summary).not.toContain("private stdout");
    expect(
      summarizeProjectCommandFailure({
        status: 7,
        stdout: "private stdout failure",
        stderr: "",
        outputLocation:
          ".rehearsal/results/20261208T120000Z-proof-0123abcd.log",
      }),
    ).toBe(
      "exit 7; stdout 22 bytes; stderr 0 bytes; output saved privately in .rehearsal/results/20261208T120000Z-proof-0123abcd.log",
    );
  });

  it("maps only declared local runtime values and owns the launched process", async () => {
    const root = await mkdtemp(join(tmpdir(), "rehearsal-application-"));
    roots.push(root);
    const port = await availablePort();
    const environmentPath = join(root, "runtime.env");
    await writeFile(
      environmentPath,
      `DATABASE_URL=postgresql://local:local@127.0.0.1:55432/app\nAPP_PORT=${port}\n`,
      { mode: 0o600 },
    );
    await chmod(environmentPath, 0o600);
    await writeFile(
      join(root, "server.mjs"),
      `import { createServer } from "node:http";
if (process.env.LEAK_ME || !process.env.APP_DATABASE_URL) process.exit(9);
createServer((_request, response) => { response.end("ready"); })
  .listen(Number(process.env.PORT), "127.0.0.1");
`,
    );
    const session = await startApplicationSession({
      command: "node server.mjs",
      cwd: root,
      files: { primary: environmentPath },
      mappings: {
        APP_DATABASE_URL: "primary:DATABASE_URL",
        PORT: "primary:APP_PORT",
      },
      readiness: {
        url: `http://127.0.0.1:${port}`,
        expectedStatus: 200,
        timeoutSeconds: 5,
      },
      inheritedEnvironment: { ...process.env, LEAK_ME: "hosted-secret" },
    });
    expect(session.ready.status).toBe(200);
    await session.stop();
  });

  it("holds a ready session until interruption and then stops only its child", async () => {
    const root = await mkdtemp(join(tmpdir(), "rehearsal-application-"));
    roots.push(root);
    const port = await availablePort();
    const environmentPath = join(root, "runtime.env");
    await writeFile(environmentPath, `APP_PORT=${port}\n`, { mode: 0o600 });
    await writeFile(
      join(root, "server.mjs"),
      `import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
const server = createServer((_request, response) => response.end("ready"));
process.on("SIGTERM", () => server.close(() => {
  writeFileSync("stopped.txt", "yes");
  process.exit(0);
}));
server.listen(Number(process.env.PORT), "127.0.0.1");
`,
    );
    const session = await startApplicationSession({
      command: "node server.mjs",
      cwd: root,
      files: { primary: environmentPath },
      mappings: { PORT: "primary:APP_PORT" },
      readiness: {
        url: `http://127.0.0.1:${port}`,
        expectedStatus: 200,
        timeoutSeconds: 5,
      },
    });
    const signals = new EventEmitter();
    const held = holdApplicationSession({
      session,
      signalTarget: signals,
      input: null,
    });
    signals.emit("SIGINT");
    await expect(held).resolves.toMatchObject({ signal: "SIGINT" });
    expect(await readFile(join(root, "stopped.txt"), "utf8")).toBe("yes");
    await expect(
      fetch(`http://127.0.0.1:${port}`, {
        signal: AbortSignal.timeout(500),
      }),
    ).rejects.toThrow();
  });

  it("keeps interruption handlers active until application shutdown completes", async () => {
    const signals = new EventEmitter();
    let finishStop;
    const stopPending = new Promise((resolve) => {
      finishStop = resolve;
    });
    const session = {
      ready: { url: "http://127.0.0.1:5175", status: 200 },
      wait: () => new Promise(() => undefined),
      stop: vi.fn(async () => stopPending),
      diagnostics: () => ({ stdoutBytes: 0, stderrBytes: 0 }),
    };

    const held = holdApplicationSession({
      session,
      signalTarget: signals,
      input: null,
    });
    signals.emit("SIGINT");
    await vi.waitFor(() => expect(session.stop).toHaveBeenCalledOnce());

    expect(signals.listenerCount("SIGINT")).toBe(1);
    expect(() => signals.emit("SIGINT")).not.toThrow();

    finishStop();
    await expect(held).resolves.toMatchObject({ signal: "SIGINT" });
    expect(signals.listenerCount("SIGINT")).toBe(0);
  });

  it.each(["hold", "identity"])(
    "restores terminal input after %s readiness or shutdown errors",
    async (mode) => {
      for (const failure of ["ready", "stop"]) {
        const signals = new EventEmitter();
        const input = new EventEmitter();
        input.isTTY = true;
        input.isRaw = false;
        input.readableFlowing = false;
        input.setRawMode = vi.fn((enabled) => {
          input.isRaw = enabled;
        });
        input.resume = vi.fn(() => {
          input.readableFlowing = true;
        });
        input.pause = vi.fn(() => {
          input.readableFlowing = false;
        });
        const session = {
          ready: { url: "http://127.0.0.1:5175", status: 200 },
          wait: () => new Promise(() => undefined),
          stop: vi.fn(async () => {
            expect(input.isRaw).toBe(true);
            if (failure === "stop") throw new Error("owned stop failed");
          }),
          diagnostics: () => ({ stdoutBytes: 0, stderrBytes: 0 }),
        };
        const options = {
          session,
          input,
          signalTarget: signals,
          onReady: () => {
            if (failure === "ready")
              throw new Error("readiness rendering failed");
            input.emit("data", Buffer.from([0x1a]));
          },
        };
        const result =
          mode === "hold"
            ? holdApplicationSession(options)
            : runApplicationSessionTask({
                ...options,
                task: () => new Promise(() => undefined),
              });
        await expect(result).rejects.toThrow(
          failure === "ready"
            ? "readiness rendering failed"
            : "owned stop failed",
        );
        expect(input.isRaw).toBe(false);
        expect(input.readableFlowing).toBe(false);
        expect(input.listenerCount("data")).toBe(0);
        expect(signals.eventNames()).toEqual([]);
      }
    },
  );

  it("reports idle shutdown distinctly and aborts its monitor before stopping the owned child", async () => {
    const signals = new EventEmitter();
    let monitorSignal;
    const session = {
      ready: { url: "http://127.0.0.1:5175/health", status: 200 },
      wait: () => new Promise(() => undefined),
      stop: vi.fn(async () => expect(monitorSignal.aborted).toBe(true)),
      diagnostics: () => ({ stdoutBytes: 0, stderrBytes: 0 }),
    };
    const result = await holdApplicationSession({
      session,
      signalTarget: signals,
      input: null,
      activity: { url: "http://127.0.0.1:5175/activity" },
      idleTimeoutSeconds: 30,
      idleMonitorImplementation: async ({ signal }) => {
        monitorSignal = signal;
        return { reason: "idle-timeout" };
      },
    });
    expect(result).toMatchObject({ reason: "idle-timeout", signal: null });
    expect(session.stop).toHaveBeenCalledOnce();
    expect(signals.listenerCount("SIGINT")).toBe(0);
  });

  it("aborts activity requests on interruption and leaves no monitor after the session ends", async () => {
    const signals = new EventEmitter();
    let monitorSignal;
    const session = {
      ready: { url: "http://127.0.0.1:5175/health", status: 200 },
      wait: () => new Promise(() => undefined),
      stop: vi.fn(async () => undefined),
      diagnostics: () => ({ stdoutBytes: 0, stderrBytes: 0 }),
    };
    const pending = holdApplicationSession({
      session,
      signalTarget: signals,
      input: null,
      activity: { url: "http://127.0.0.1:5175/activity" },
      idleTimeoutSeconds: 30,
      idleMonitorImplementation: ({ signal }) => {
        monitorSignal = signal;
        return new Promise((_resolve, reject) =>
          signal.addEventListener(
            "abort",
            () => reject(new Error("monitor closed")),
            { once: true },
          ),
        );
      },
    });
    signals.emit("SIGINT");
    await expect(pending).resolves.toMatchObject({
      reason: "interrupted",
      signal: "SIGINT",
    });
    expect(monitorSignal.aborted).toBe(true);
    expect(session.stop).toHaveBeenCalledOnce();
    expect(signals.listenerCount("SIGINT")).toBe(0);
  });

  it("runs identity discovery while the application stays available", async () => {
    const signals = new EventEmitter();
    const stop = vi.fn(async () => undefined);
    const session = {
      ready: { url: "http://127.0.0.1:5175", status: 200 },
      wait: () => new Promise(() => undefined),
      stop,
      diagnostics: () => ({ stdoutBytes: 0, stderrBytes: 0 }),
    };
    const task = vi.fn(async (signal) => {
      expect(signal.aborted).toBe(false);
      return { provider: "google" };
    });

    await expect(
      runApplicationSessionTask({
        session,
        task,
        signalTarget: signals,
        input: null,
      }),
    ).resolves.toMatchObject({
      completed: true,
      value: { provider: "google" },
    });
    expect(stop).not.toHaveBeenCalled();
    expect(signals.listenerCount("SIGINT")).toBe(0);
  });

  it.each([
    ["SIGINT", "SIGINT"],
    ["SIGTSTP", "SIGTSTP"],
  ])(
    "aborts identity discovery and stops the app on %s",
    async (event, signal) => {
      const signals = new EventEmitter();
      let observedSignal;
      const session = {
        ready: { url: "http://127.0.0.1:5175", status: 200 },
        wait: () => new Promise(() => undefined),
        stop: vi.fn(async () => undefined),
        diagnostics: () => ({ stdoutBytes: 0, stderrBytes: 0 }),
      };
      const task = (signal) =>
        new Promise((_resolve, reject) => {
          observedSignal = signal;
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          });
        });
      const running = runApplicationSessionTask({
        session,
        task,
        signalTarget: signals,
        input: null,
      });
      signals.emit(event);

      await expect(running).resolves.toMatchObject({
        completed: false,
        signal,
      });
      expect(observedSignal.aborted).toBe(true);
      expect(session.stop).toHaveBeenCalledOnce();
      expect(signals.listenerCount(event)).toBe(0);
    },
  );

  it("reports an application that exits during an open session without leaking output", async () => {
    const root = await mkdtemp(join(tmpdir(), "rehearsal-application-"));
    roots.push(root);
    const port = await availablePort();
    const environmentPath = join(root, "runtime.env");
    await writeFile(environmentPath, `APP_PORT=${port}\n`, { mode: 0o600 });
    await writeFile(
      join(root, "server.mjs"),
      `import { createServer } from "node:http";
const server = createServer((_request, response) => response.end("ready"));
server.listen(Number(process.env.PORT), "127.0.0.1", () => {
  setTimeout(() => {
    console.error("private application output");
    process.exit(7);
  }, 600);
});
`,
    );
    const session = await startApplicationSession({
      command: "node server.mjs",
      cwd: root,
      files: { primary: environmentPath },
      mappings: { PORT: "primary:APP_PORT" },
      readiness: {
        url: `http://127.0.0.1:${port}`,
        expectedStatus: 200,
        timeoutSeconds: 5,
      },
    });
    const result = holdApplicationSession({
      session,
      signalTarget: new EventEmitter(),
      input: null,
    });
    await expect(result).rejects.toThrow(
      "Application exited before the sandbox was closed (exit 7;",
    );
    await expect(result).rejects.not.toThrow("private application output");
  });

  it("requires meaningful positive and negative HTTP results", async () => {
    const server = createServer((request, response) => {
      response.setHeader("content-type", "application/json");
      if (request.url === "/known") {
        response.end(JSON.stringify({ items: [{ id: 1 }] }));
      } else if (request.url === "/empty") {
        response.end(JSON.stringify({ items: [] }));
      } else if (request.url === "/wrong") {
        response.end(JSON.stringify({ items: [{ id: 999 }] }));
      } else {
        response.statusCode = 404;
        response.end(JSON.stringify({ error: "not found" }));
      }
    });
    servers.push(server);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const results = await runHttpProofs({
      checks: [
        {
          name: "known record",
          kind: "positive",
          url: `http://127.0.0.1:${port}/known`,
          expectedStatus: 200,
          json: { path: ["items"], minimumItems: 1 },
        },
        {
          name: "missing record",
          kind: "negative",
          url: `http://127.0.0.1:${port}/missing`,
          expectedStatus: 404,
          json: { path: ["error"], equals: "not found" },
        },
      ],
    });
    expect(results).toHaveLength(2);
    for (const [path, assertion, message] of [
      ["empty", { path: ["items"], minimumItems: 1 }, "too few"],
      ["wrong", { path: ["items", "0", "id"], equals: 1 }, "required value"],
    ]) {
      await expect(
        runHttpProofs({
          checks: [
            {
              name: `${path} positive`,
              kind: "positive",
              url: `http://127.0.0.1:${port}/${path}`,
              expectedStatus: 200,
              json: assertion,
            },
            {
              name: "missing record",
              kind: "negative",
              url: `http://127.0.0.1:${port}/missing`,
              expectedStatus: 404,
              json: { path: ["error"], equals: "not found" },
            },
          ],
        }),
      ).rejects.toThrow(message);
    }
    await expect(
      runHttpProofs({
        checks: [
          {
            name: "empty false positive",
            kind: "positive",
            url: `http://127.0.0.1:${port}/missing`,
            expectedStatus: 404,
          },
        ],
      }),
    ).rejects.toThrow("positive and negative");
  });

  it("refuses hosted mapped endpoints and broad environment files", async () => {
    const root = await mkdtemp(join(tmpdir(), "rehearsal-application-"));
    roots.push(root);
    const path = join(root, "runtime.env");
    await writeFile(
      path,
      "DATABASE_URL=postgresql://user:pass@hosted.example.com/db\n",
      {
        mode: 0o600,
      },
    );
    await expect(
      buildApplicationEnvironment({
        files: { primary: path },
        mappings: { APP_DATABASE_URL: "primary:DATABASE_URL" },
      }),
    ).rejects.toThrow("not local");

    await writeFile(
      path,
      "DATABASE_URL=mysql://user:pass@hosted.example.com/db\n",
      { mode: 0o600 },
    );
    await expect(
      buildApplicationEnvironment({
        files: { primary: path },
        mappings: { APP_DATABASE_URL: "primary:DATABASE_URL" },
      }),
    ).rejects.toThrow("not local");
    await writeFile(
      path,
      "DATABASE_URL=mysql://rehearsal:pass@127.0.0.1:59436/app\n",
      { mode: 0o600 },
    );
    await expect(
      buildApplicationEnvironment({
        files: { primary: path },
        mappings: { DATABASE_URL: "primary:DATABASE_URL" },
      }),
    ).resolves.toEqual({
      DATABASE_URL: "mysql://rehearsal:pass@127.0.0.1:59436/app",
    });

    await writeFile(path, "APP_URL=ftp://localhost/private\n", {
      mode: 0o600,
    });
    await expect(
      buildApplicationEnvironment({
        files: { primary: path },
        mappings: { APP_URL: "primary:APP_URL" },
      }),
    ).rejects.toThrow("not local");
  });

  it("reports early exit and stops an owned child after readiness timeout", async () => {
    const root = await mkdtemp(join(tmpdir(), "rehearsal-application-"));
    roots.push(root);
    const port = await availablePort();
    const environmentPath = join(root, "runtime.env");
    await writeFile(environmentPath, "LOCAL_VALUE=ready\n", { mode: 0o600 });
    await writeFile(join(root, "exit.mjs"), "process.exit(7);\n");
    await expect(
      startApplicationSession({
        command: "node exit.mjs",
        cwd: root,
        files: { primary: environmentPath },
        mappings: {},
        readiness: {
          url: `http://127.0.0.1:${port}`,
          expectedStatus: 200,
          timeoutSeconds: 1,
        },
      }),
    ).rejects.toThrow("exited before becoming ready");

    await writeFile(
      join(root, "wait.mjs"),
      `import { writeFileSync } from "node:fs";
process.on("SIGTERM", () => { writeFileSync("stopped.txt", "yes"); process.exit(0); });
setInterval(() => {}, 1000);
`,
    );
    await expect(
      startApplicationSession({
        command: "node wait.mjs",
        cwd: root,
        files: { primary: environmentPath },
        mappings: {},
        readiness: {
          url: `http://127.0.0.1:${port}`,
          expectedStatus: 200,
          timeoutSeconds: 0.2,
        },
      }),
    ).rejects.toMatchObject({
      category: "application_proof_failure",
      code: "APPLICATION_READINESS_TIMEOUT",
      message: "The application did not become ready within 0.2 s.",
    });
    expect(await readFile(join(root, "stopped.txt"), "utf8")).toBe("yes");
  });

  it("reports readiness evidence and saves the startup output privately", async () => {
    const root = await mkdtemp(join(tmpdir(), "rehearsal-application-"));
    roots.push(root);
    const port = await availablePort();
    const environmentPath = join(root, "runtime.env");
    await writeFile(environmentPath, "LOCAL_VALUE=ready\n", { mode: 0o600 });
    await writeFile(
      join(root, "slow.mjs"),
      [
        'console.log("booting with postgresql://app:s3cret@127.0.0.1:5432/app");',
        'console.error("still compiling");',
        "setInterval(() => {}, 1000);",
      ].join("\n"),
    );
    await writeFile(
      join(root, "crash.mjs"),
      'console.error("Error: Cannot find module ./server.js");\nprocess.exit(1);\n',
    );
    const saved = [];
    const saveStartupOutput = async (output) => {
      saved.push(output);
      return { location: ".rehearsal/results/app.log", notSaved: null };
    };
    const start = (command, readiness, fetchImplementation) =>
      startApplicationSession({
        command,
        cwd: root,
        files: { primary: environmentPath },
        mappings: {},
        readiness: { url: `http://127.0.0.1:${port}/health`, ...readiness },
        saveStartupOutput,
        ...(fetchImplementation ? { fetchImplementation } : {}),
      }).then(
        () => null,
        (error) => error,
      );

    const refused = await start("node slow.mjs", {
      expectedStatus: 200,
      timeoutSeconds: 0.6,
    });
    expect(refused).toMatchObject({
      category: "application_proof_failure",
      code: "APPLICATION_READINESS_TIMEOUT",
      expected: `http://127.0.0.1:${port}/health returns HTTP 200 within 0.6 s`,
      context: {
        command: "node slow.mjs",
        readiness: {
          url: `http://127.0.0.1:${port}/health`,
          expectedStatus: 200,
          timeoutSeconds: 0.6,
          lastStatus: null,
          lastError: "ECONNREFUSED",
          outputFile: ".rehearsal/results/app.log",
        },
      },
    });
    expect(refused.actual).toMatch(
      /^no connection \(ECONNREFUSED\) after 0\.\d s; stdout 56 bytes; stderr 16 bytes; output saved privately in \.rehearsal\/results\/app\.log$/u,
    );
    expect(refused.suggestions).toEqual([
      "Read the application's output in .rehearsal/results/app.log; connection strings, tokens and keys are masked.",
      "If the application needs longer to start, raise application.readiness.timeoutSeconds (now 0.6).",
      `Check that node slow.mjs serves http://127.0.0.1:${port}/health with HTTP 200 once it is ready.`,
    ]);
    expect(saved[0]).toMatchObject({
      command: "node slow.mjs",
      stdout: "booting with postgresql://app:s3cret@127.0.0.1:5432/app\n",
      stderr: "still compiling\n",
      stdoutByteCount: 56,
      stderrByteCount: 16,
    });

    const wrongStatus = await start(
      "node slow.mjs",
      { expectedStatus: 200, timeoutSeconds: 0.4 },
      async () => ({ status: 503 }),
    );
    expect(wrongStatus.context.readiness).toMatchObject({
      lastStatus: 503,
      lastError: null,
    });
    expect(wrongStatus.actual).toMatch(/^last response HTTP 503 after /u);

    const crashed = await start("node crash.mjs", {
      expectedStatus: 200,
      timeoutSeconds: 5,
    });
    expect(crashed).toMatchObject({
      category: "application_proof_failure",
      code: "APPLICATION_EXITED_BEFORE_READY",
      message: "The application exited before becoming ready.",
    });
    expect(crashed.actual).toMatch(
      /^exit 1 after \d+\.\d s; stdout 0 bytes; stderr 38 bytes; output saved privately in /u,
    );
    expect(crashed.suggestions.at(-1)).toBe(
      `Fix the start command (node crash.mjs) so it keeps running and serves http://127.0.0.1:${port}/health, then rehearse again.`,
    );
    expect(saved.at(-1)).toMatchObject({
      status: 1,
      stderr: "Error: Cannot find module ./server.js\n",
    });
  });

  it("stops the owned child when application startup is interrupted", async () => {
    const root = await mkdtemp(join(tmpdir(), "rehearsal-application-"));
    roots.push(root);
    const port = await availablePort();
    const environmentPath = join(root, "runtime.env");
    await writeFile(environmentPath, "LOCAL_VALUE=ready\n", { mode: 0o600 });
    await writeFile(
      join(root, "wait.mjs"),
      `import { writeFileSync } from "node:fs";
process.on("SIGTERM", () => { writeFileSync("interrupted.txt", "yes"); process.exit(0); });
writeFileSync("signal-handler-ready.txt", "ready");
setInterval(() => {}, 1000);
`,
    );
    const signals = new EventEmitter();
    const starting = startApplicationSession({
      command: "node wait.mjs",
      cwd: root,
      files: { primary: environmentPath },
      mappings: {},
      readiness: {
        url: `http://127.0.0.1:${port}`,
        expectedStatus: 200,
        timeoutSeconds: 5,
      },
      signalTarget: signals,
    });
    const interrupted = expect(starting).rejects.toMatchObject({
      category: "operation_cancelled",
      code: "OPERATION_CANCELLED",
      exitCode: 130,
      context: { signal: "SIGINT" },
    });
    try {
      await vi.waitFor(
        async () => {
          expect(
            await readFile(join(root, "signal-handler-ready.txt"), "utf8"),
          ).toBe("ready");
        },
        { timeout: 2000, interval: 20 },
      );
    } finally {
      signals.emit("SIGINT");
    }
    await interrupted;
    expect(await readFile(join(root, "interrupted.txt"), "utf8")).toBe("yes");
    expect(signals.listenerCount("SIGINT")).toBe(0);
  });
});
