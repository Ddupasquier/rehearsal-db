import { afterEach, describe, expect, it, vi } from "vitest";
import {
  sqliteOpenHandleInspector,
  sqliteOpenHandleInspectorRemedy,
  sqliteOpenHandleInspectorResponds,
} from "../../../../dist/src/targets/sqlite/sqlite_open_handles.mjs";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("SQLite open-handle inspector", () => {
  it("names the fixed lsof the sandbox runs and how to provide it on each platform", () => {
    expect(sqliteOpenHandleInspector("darwin")).toBe("/usr/sbin/lsof");
    expect(sqliteOpenHandleInspector("linux")).toBe("/usr/bin/lsof");
    expect(sqliteOpenHandleInspector("win32")).toBeNull();
    expect(sqliteOpenHandleInspectorResponds("win32")).toBe(false);
    expect(sqliteOpenHandleInspectorRemedy("darwin")).toBe(
      "macOS includes /usr/sbin/lsof; check that /usr/sbin/lsof -v runs",
    );
    expect(sqliteOpenHandleInspectorRemedy("linux")).toBe(
      "Install lsof so /usr/bin/lsof exists, for example with sudo apt install lsof on Debian, Ubuntu or WSL 2",
    );
  });

  it.runIf(process.platform === "darwin")(
    "finds macOS lsof when /usr/sbin is not on PATH",
    () => {
      vi.stubEnv("PATH", "/usr/bin:/bin");
      expect(sqliteOpenHandleInspectorResponds()).toBe(true);
    },
  );
});
