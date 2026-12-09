import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  redirectStdoutToStderr,
  writeStdoutResult,
} from "../../../dist/src/shared/stdout_redirection.mjs";

let stdout;
let stderr;
let realStdoutWrite;
let realStderrWrite;
let fakeStdoutWrite;

beforeEach(() => {
  stdout = [];
  stderr = [];
  realStdoutWrite = process.stdout.write;
  realStderrWrite = process.stderr.write;
  fakeStdoutWrite = (chunk) => {
    stdout.push(String(chunk));
    return true;
  };
  process.stdout.write = fakeStdoutWrite;
  process.stderr.write = (chunk) => {
    stderr.push(String(chunk));
    return true;
  };
});

afterEach(() => {
  process.stdout.write = realStdoutWrite;
  process.stderr.write = realStderrWrite;
});

describe("stdout redirection", () => {
  it("moves stdout writes to stderr and counts their bytes", () => {
    const redirection = redirectStdoutToStderr();
    process.stdout.write("café\n");
    process.stdout.write(Buffer.from("raw"));
    redirection.restore();
    process.stdout.write("after\n");

    expect(stderr).toEqual(["café\n", "raw"]);
    expect(stdout).toEqual(["after\n"]);
    expect(redirection.redirectedBytes()).toBe(9);
    expect(process.stdout.write).toBe(fakeStdoutWrite);
  });

  it("writes Rehearsal's own result to the real stdout while redirected", () => {
    const redirection = redirectStdoutToStderr();
    process.stdout.write("stray\n");
    writeStdoutResult('{"status":"success"}');
    redirection.restore();

    expect(stdout).toEqual(['{"status":"success"}\n']);
    expect(stderr).toEqual(["stray\n"]);
  });

  it("keeps stdout redirected until every overlapping scope closes", () => {
    const outer = redirectStdoutToStderr();
    const inner = redirectStdoutToStderr();
    process.stdout.write("both\n");
    outer.restore();
    process.stdout.write("inner only\n");
    expect(stdout).toEqual([]);
    inner.restore();
    process.stdout.write("restored\n");

    expect(stderr).toEqual(["both\n", "inner only\n"]);
    expect(stdout).toEqual(["restored\n"]);
    expect(outer.redirectedBytes()).toBe(5);
    expect(inner.redirectedBytes()).toBe(16);
    expect(process.stdout.write).toBe(fakeStdoutWrite);
  });

  it("ignores repeated restores and keeps a writer installed meanwhile", () => {
    const redirection = redirectStdoutToStderr();
    const replacement = () => true;
    process.stdout.write = replacement;
    redirection.restore();
    redirection.restore();

    expect(process.stdout.write).toBe(replacement);
    writeStdoutResult("result");
    expect(stdout).toEqual([]);
  });
});
