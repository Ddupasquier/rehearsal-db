import { describe, expect, it } from "vitest";
import {
  THROWAWAY_LABEL,
  dockerRunArguments,
  parseThrowawayArguments,
} from "../../../scripts/verification/throwaway_postgres.mjs";

describe("throwaway PostgreSQL for development", () => {
  it("keeps the data folder in memory, labels the container and never pulls", () => {
    const args = dockerRunArguments({
      name: "rehearsal-dev-postgres-0123abcd",
      port: 55990,
      image: "postgres:17-alpine",
      password: "secret",
    });
    expect(args).toContain("--pull=never");
    expect(
      args.slice(args.indexOf("--tmpfs"), args.indexOf("--tmpfs") + 2),
    ).toEqual(["--tmpfs", "/var/lib/postgresql/data:rw,size=1g"]);
    expect(
      args.slice(args.indexOf("--label"), args.indexOf("--label") + 2),
    ).toEqual(["--label", THROWAWAY_LABEL]);
    // --rm would race the forced remove in cleanup and keep the anonymous volume.
    expect(args).not.toContain("--rm");
    expect(args.some((arg) => arg === "--volume" || arg === "-v")).toBe(false);
    expect(args).toContain("127.0.0.1:55990:5432");
    expect(args.at(-1)).toBe("postgres:17-alpine");
  });

  it("takes a port, an image and a command after --", () => {
    expect(parseThrowawayArguments([])).toEqual({
      port: 55990,
      image: "postgres:17-alpine",
      command: [],
    });
    expect(
      parseThrowawayArguments([
        "--port=56001",
        "--image=postgres:16-alpine",
        "--",
        "node",
        "spike.mjs",
        "--port=1",
      ]),
    ).toEqual({
      port: 56001,
      image: "postgres:16-alpine",
      command: ["node", "spike.mjs", "--port=1"],
    });
    for (const bad of [
      ["--port=80"],
      ["--port=70000"],
      ["--rm"],
      ["--image=a b"],
    ])
      expect(() => parseThrowawayArguments(bad)).toThrow(/Unknown option/u);
  });
});
