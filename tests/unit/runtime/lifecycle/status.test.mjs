import { describe, expect, it } from "vitest";
import { afterEach, vi } from "vitest";
import {
  emitRuntimeStatusSnapshot,
  parseRuntimeStatusSnapshot,
  renderRuntimeStatusSnapshot,
} from "../../../../dist/src/runtime/lifecycle/status.mjs";

const runningSupabase = {
  schemaVersion: 1,
  state: "running",
  reason: null,
  runtimeTarget: "supabase",
  projectId: "fixture-rehearsal",
  verifiedRuntimeAvailable: true,
  migrationFailureKept: false,
  endpoint: { kind: "http", url: "http://127.0.0.1:54321" },
  baselineGenerationId: "20261009T120000Z-example",
  candidateSha256: "a".repeat(64),
  candidates: ["20261009000100_add_widget.sql"],
};

describe("structured runtime status", () => {
  it("keeps SQLite's file endpoint opaque and its schema separate from server targets", () => {
    const sqlite = {
      ...runningSupabase,
      schemaVersion: 2,
      runtimeTarget: "sqlite",
      endpoint: { kind: "embedded-file", bindingSha256: "b".repeat(64) },
    };
    const status = parseRuntimeStatusSnapshot(sqlite);
    expect(status.endpoint).toEqual(sqlite.endpoint);
    expect(renderRuntimeStatusSnapshot(status)).toContain(
      "owned file available",
    );
    expect(renderRuntimeStatusSnapshot(status)).toContain(
      "not a database daemon",
    );
    expect(
      renderRuntimeStatusSnapshot(status, { availabilityNote: false }),
    ).not.toContain("not a database daemon");
    expect(() =>
      parseRuntimeStatusSnapshot({ ...sqlite, schemaVersion: 1 }),
    ).toThrow("schema version");
    expect(() =>
      parseRuntimeStatusSnapshot({ ...runningSupabase, schemaVersion: 2 }),
    ).toThrow("schema version");
    expect(() =>
      parseRuntimeStatusSnapshot({
        ...sqlite,
        endpoint: { kind: "http", url: "http://127.0.0.1:54321" },
      }),
    ).toThrow("does not match");
    expect(() =>
      parseRuntimeStatusSnapshot({
        ...sqlite,
        endpoint: {
          kind: "embedded-file",
          bindingSha256: "/private/source.sqlite",
        },
      }),
    ).toThrow();
    expect(
      parseRuntimeStatusSnapshot({
        ...sqlite,
        state: "unavailable",
        reason: "sqlite_backend_unavailable",
        endpoint: null,
      }),
    ).toMatchObject({ reason: "sqlite_backend_unavailable" });
    expect(() =>
      parseRuntimeStatusSnapshot({
        ...sqlite,
        state: "unavailable",
        reason: "container_engine_unavailable",
        endpoint: null,
      }),
    ).toThrow("reason does not match");
  });
  it("accepts and renders a running loopback runtime", () => {
    const status = parseRuntimeStatusSnapshot(runningSupabase);

    expect(status).toEqual(runningSupabase);
    expect(renderRuntimeStatusSnapshot(status)).toContain(
      "Local Rehearsal Supabase: running at http://127.0.0.1:54321",
    );
    expect(renderRuntimeStatusSnapshot(status)).toContain(
      "20261009000100_add_widget.sql",
    );
  });

  it.each([
    ["stopped", "runtime_not_running"],
    ["unavailable", "container_engine_unavailable"],
    ["unhealthy", "health_check_failed"],
  ])("accepts the %s state without an endpoint", (state, reason) => {
    expect(
      parseRuntimeStatusSnapshot({
        ...runningSupabase,
        state,
        reason,
        endpoint: null,
      }),
    ).toMatchObject({ state, reason, endpoint: null });
  });

  it("refuses remote endpoints before they reach public JSON", () => {
    expect(() =>
      parseRuntimeStatusSnapshot({
        ...runningSupabase,
        endpoint: { kind: "http", url: "https://database.example.com" },
      }),
    ).toThrow("non-loopback");
  });

  it("requires an explicit verified-runtime availability signal", () => {
    const { verifiedRuntimeAvailable: _omitted, ...missing } = runningSupabase;
    expect(() => parseRuntimeStatusSnapshot(missing)).toThrow(
      "verifiedRuntimeAvailable must be a boolean",
    );
  });

  it("requires an explicit kept-migration-failure signal", () => {
    const { migrationFailureKept: _omitted, ...missing } = runningSupabase;
    for (const value of [
      missing,
      { ...runningSupabase, migrationFailureKept: "false" },
    ])
      expect(() => parseRuntimeStatusSnapshot(value)).toThrow(
        "migrationFailureKept must be a boolean",
      );
  });

  it("tells a client to reset a sandbox that keeps a failed migration, never that it is verified", () => {
    const kept = {
      ...runningSupabase,
      state: "stopped",
      reason: "runtime_not_running",
      runtimeTarget: "postgresql",
      endpoint: null,
      verifiedRuntimeAvailable: false,
      migrationFailureKept: true,
    };
    const status = parseRuntimeStatusSnapshot(kept);
    expect(status).toEqual(kept);
    const text = renderRuntimeStatusSnapshot(status);
    expect(text).toContain("Verified runtime receipt: not available");
    expect(text).toContain(
      "A failed or interrupted migration is kept for review. Run rehearsal reset before you use this sandbox again.",
    );
    expect(
      renderRuntimeStatusSnapshot(
        parseRuntimeStatusSnapshot({ ...kept, migrationFailureKept: false }),
      ),
    ).not.toContain("rehearsal reset");
    expect(() =>
      parseRuntimeStatusSnapshot({ ...kept, verifiedRuntimeAvailable: true }),
    ).toThrow("cannot be reported as verified");
  });

  it("requires endpoints only for running runtimes", () => {
    expect(() =>
      parseRuntimeStatusSnapshot({ ...runningSupabase, endpoint: null }),
    ).toThrow("must include its local endpoint");
    expect(() =>
      parseRuntimeStatusSnapshot({
        ...runningSupabase,
        state: "stopped",
        reason: "runtime_not_running",
      }),
    ).toThrow("Only a running runtime status");
  });

  it("requires each state to use its exact public reason", () => {
    expect(() =>
      parseRuntimeStatusSnapshot({
        ...runningSupabase,
        state: "unhealthy",
        reason: "runtime_not_running",
        endpoint: null,
      }),
    ).toThrow("reason does not match");
  });

  it("accepts a credential-free PostgreSQL endpoint", () => {
    expect(
      parseRuntimeStatusSnapshot({
        ...runningSupabase,
        runtimeTarget: "postgresql",
        endpoint: {
          kind: "postgresql",
          host: "127.0.0.1",
          port: 55432,
          database: "postgres",
        },
      }).endpoint,
    ).toEqual({
      kind: "postgresql",
      host: "127.0.0.1",
      port: 55432,
      database: "postgres",
    });
  });

  it("refuses an endpoint kind that does not match the runtime target", () => {
    expect(() =>
      parseRuntimeStatusSnapshot({
        ...runningSupabase,
        runtimeTarget: "postgresql",
      }),
    ).toThrow("endpoint does not match");
  });

  it("accepts a credential-free MySQL endpoint and renders it", () => {
    const endpoint = {
      kind: "mysql",
      host: "127.0.0.1",
      port: 59436,
      database: "app",
    };
    const status = parseRuntimeStatusSnapshot({
      ...runningSupabase,
      runtimeTarget: "mysql",
      endpoint,
    });
    expect(status.endpoint).toEqual(endpoint);
    expect(renderRuntimeStatusSnapshot(status)).toContain(
      "Local Rehearsal MySQL: running on 127.0.0.1:59436",
    );
    // A PostgreSQL endpoint never describes a MySQL sandbox, or the reverse.
    expect(() =>
      parseRuntimeStatusSnapshot({
        ...runningSupabase,
        runtimeTarget: "mysql",
        endpoint: { ...endpoint, kind: "postgresql" },
      }),
    ).toThrow("endpoint does not match");
    expect(() =>
      parseRuntimeStatusSnapshot({
        ...runningSupabase,
        runtimeTarget: "postgresql",
        endpoint,
      }),
    ).toThrow("endpoint does not match");
    expect(() =>
      parseRuntimeStatusSnapshot({
        ...runningSupabase,
        runtimeTarget: "mysql",
        endpoint: { ...endpoint, host: "10.0.0.5" },
      }),
    ).toThrow("non-loopback MySQL host");
  });

  it("describes a MariaDB sandbox by name over the shared MySQL protocol endpoint", () => {
    const endpoint = {
      kind: "mysql",
      host: "127.0.0.1",
      port: 59437,
      database: "app",
    };
    const status = parseRuntimeStatusSnapshot({
      ...runningSupabase,
      runtimeTarget: "mariadb",
      endpoint,
    });
    expect(status.runtimeTarget).toBe("mariadb");
    expect(renderRuntimeStatusSnapshot(status)).toContain(
      "Local Rehearsal MariaDB: running on 127.0.0.1:59437",
    );
    expect(() =>
      parseRuntimeStatusSnapshot({
        ...runningSupabase,
        runtimeTarget: "mariadb",
        endpoint: { ...endpoint, kind: "postgresql" },
      }),
    ).toThrow("endpoint does not match");
  });
});

describe("human runtime status after an action", () => {
  afterEach(() => vi.restoreAllMocks());
  it("explains SQLite file availability on status only", () => {
    const status = parseRuntimeStatusSnapshot({
      ...runningSupabase,
      schemaVersion: 2,
      runtimeTarget: "sqlite",
      endpoint: { kind: "embedded-file", bindingSha256: "b".repeat(64) },
    });
    const printed = (action) => {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      emitRuntimeStatusSnapshot({ status, structured: false, action });
      const text = log.mock.calls.map((call) => call.join(" ")).join("\n");
      log.mockRestore();
      return text;
    };
    for (const action of ["status", undefined])
      expect(printed(action)).toContain("not a database daemon");
    for (const action of ["start", "run", "verify", "reset", "stop"])
      expect(printed(action)).not.toContain("not a database daemon");
  });
});
