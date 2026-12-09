/** Keep a failed project command's or application start's output privately in `.rehearsal/results/`. */
import { randomBytes } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { redactDiagnosticValue } from "../../shared/diagnostics.mjs";
import {
  ensureResultsDirectory,
  replaceAtomically,
} from "./run_result_storage.mjs";

export const MAX_RETAINED_PROOF_OUTPUTS = 20;
/** Characters kept from the end of each stream; earlier output is dropped. */
export const PROOF_OUTPUT_TAIL_CHARACTERS = 64 * 1024;
const PROOF_OUTPUT_FILE = /^\d{8}T\d{6}Z-(?:proof|app)-[a-f0-9]{8}\.log$/u;
const TERMINAL_ESCAPE = /\u001b\[[0-?]*[ -/]*[@-~]/gu;

export interface ProofOutputInput {
  /** `startup` is the application's own start command, which failed to become ready. */
  readonly kind: "preparation" | "dependent" | "application" | "startup";
  readonly target: string;
  readonly command: string;
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly stdoutByteCount: number;
  readonly stderrByteCount: number;
}

const tail = (value: string): { text: string; dropped: boolean } => {
  const text = value.replace(TERMINAL_ESCAPE, "");
  return text.length > PROOF_OUTPUT_TAIL_CHARACTERS
    ? { text: text.slice(-PROOF_OUTPUT_TAIL_CHARACTERS), dropped: true }
    : { text, dropped: false };
};

const section = (name: string, bytes: number, value: string): string => {
  const { text, dropped } = tail(value);
  const masked = String(redactDiagnosticValue(text));
  const heading = dropped
    ? `--- ${name} (${bytes} bytes; last ${PROOF_OUTPUT_TAIL_CHARACTERS} characters kept) ---`
    : `--- ${name} (${bytes} bytes) ---`;
  return `${heading}\n${masked}${masked.endsWith("\n") || masked === "" ? "" : "\n"}`;
};

/** Plain text: a short header, then each stream's masked tail. */
export const renderProofOutput = (input: ProofOutputInput): string => {
  const outcome = input.signal
    ? `signal ${input.signal}`
    : `exit ${Number.isInteger(input.status) ? input.status : "unknown"}`;
  return [
    input.kind === "startup"
      ? "Rehearsal application startup output"
      : "Rehearsal project command output",
    `Command: ${String(redactDiagnosticValue(input.command))}`,
    `Kind: ${input.kind === "startup" ? "application start command" : input.kind}`,
    `Target: ${input.target}`,
    `Outcome: ${outcome}`,
    "Connection strings, JWTs, bearer tokens and Supabase keys are masked.",
    "",
    section("stdout", input.stdoutByteCount, input.stdout),
    section("stderr", input.stderrByteCount, input.stderr),
  ].join("\n");
};

/** Lines and characters per line a printed proof tail may show for each stream. */
export const PRINTED_TAIL_LINES = 12;
export const PRINTED_TAIL_LINE_CHARACTERS = 240;
// C0 controls other than tab, plus DEL and C1 controls, could restyle or move the terminal.
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu;

/** The last masked lines of each stream, for a project that declared its proof output safe to show. */
export const renderProofOutputTail = (
  input: Pick<
    ProofOutputInput,
    "stdout" | "stderr" | "stdoutByteCount" | "stderrByteCount"
  >,
): string[] => {
  const stream = (name: string, bytes: number, value: string): string[] => {
    // Mask before splitting so a multi-line secret is matched whole.
    const lines = String(redactDiagnosticValue(tail(value).text))
      .replace(/\r\n?/gu, "\n")
      .split("\n")
      .map((line) => line.replace(CONTROL_CHARACTERS, "").trimEnd());
    while (lines.length > 0 && lines.at(-1) === "") lines.pop();
    if (lines.length === 0) return [];
    const shown = lines.slice(-PRINTED_TAIL_LINES);
    return [
      shown.length === lines.length
        ? `${name} (${bytes} bytes):`
        : `${name} (${bytes} bytes), last ${shown.length} lines:`,
      ...shown.map(
        (line) =>
          `  ${line.length > PRINTED_TAIL_LINE_CHARACTERS ? `${line.slice(0, PRINTED_TAIL_LINE_CHARACTERS)}…` : line}`,
      ),
    ];
  };
  const streams = [
    ...stream("stderr", input.stderrByteCount, input.stderr),
    ...stream("stdout", input.stdoutByteCount, input.stdout),
  ];
  return streams.length === 0
    ? []
    : [
        "Proof output (connection strings, tokens and keys masked):",
        ...streams.map((line) => `  ${line}`),
      ];
};

/** Keep the newest outputs; one undeletable entry never fails a saved output. */
const pruneProofOutputs = async (directory: string): Promise<void> => {
  const outputs = (await readdir(directory))
    .filter((name) => PROOF_OUTPUT_FILE.test(name))
    .sort();
  for (const name of outputs.slice(
    0,
    Math.max(0, outputs.length - MAX_RETAINED_PROOF_OUTPUTS),
  ))
    await rm(join(directory, name), { force: true }).catch(() => undefined);
};

/** Save one owner-only output file and return its absolute path. */
export const writeProofOutput = async ({
  artifactDirectory,
  output,
  now = new Date(),
}: {
  readonly artifactDirectory: string;
  readonly output: ProofOutputInput;
  readonly now?: Date;
}): Promise<string> => {
  const directory = await ensureResultsDirectory(artifactDirectory);
  const stamp = now
    .toISOString()
    .replace(/[-:]/gu, "")
    .replace(/\.\d{3}Z$/u, "Z");
  const prefix = output.kind === "startup" ? "app" : "proof";
  const path = join(
    directory,
    `${stamp}-${prefix}-${randomBytes(4).toString("hex")}.log`,
  );
  await replaceAtomically(path, renderProofOutput(output));
  await pruneProofOutputs(directory);
  return path;
};
