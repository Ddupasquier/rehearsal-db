/**
 * Composite-action step: rehearse a pull request's pending migrations in CI.
 *
 * The step builds a baseline from committed synthetic or sanitized records,
 * checks readiness, lists the pending migrations and confirms exactly that
 * candidate digest, runs the rehearsal, then writes Rehearsal's one-line
 * result to the job summary. Inputs arrive as environment variables, never as
 * shell text. Nothing is uploaded or downloaded.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import {
  dirname,
  isAbsolute,
  normalize,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath } from "node:url";

export const MINIMUM_CORE_VERSION = "2.7.0";
const CORE_PACKAGE = "@rehearsal-db/core";
const MAXIMUM_STDOUT_BYTES = 16 * 1024 * 1024;
const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;

export class ActionInputError extends Error {}

/** A non-empty path inside the project, without `..` segments. */
export const projectPath = (value, label) => {
  const text = String(value ?? "").trim();
  if (!text) throw new ActionInputError(`Set the ${label} input.`);
  if (isAbsolute(text) || /[\x00-\x1f\x7f]/u.test(text))
    throw new ActionInputError(
      `The ${label} input must be a project-relative path.`,
    );
  const path = normalize(text);
  if (path === ".." || path.startsWith(`..${sep}`))
    throw new ActionInputError(
      `The ${label} input must stay inside the project.`,
    );
  return path;
};

/** Read and validate the action inputs from the environment. */
export const readInputs = (environment) => {
  const coreVersion = String(
    environment.REHEARSAL_ACTION_CORE_VERSION ?? "",
  ).trim();
  if (coreVersion && !EXACT_VERSION.test(coreVersion))
    throw new ActionInputError(
      "The core-version input must be an exact version such as 2.7.0, not a range.",
    );
  const config = String(environment.REHEARSAL_ACTION_CONFIG ?? "").trim();
  return {
    records: projectPath(environment.REHEARSAL_ACTION_RECORDS, "records"),
    ledger: projectPath(environment.REHEARSAL_ACTION_LEDGER, "ledger"),
    config: config ? projectPath(config, "config") : null,
    coreVersion: coreVersion || null,
  };
};

const versionParts = (version) =>
  String(version)
    .split("-")[0]
    .split(".")
    .map((part) => Number(part));

/** Release comparison on major.minor.patch; a prerelease counts as its release. */
export const versionAtLeast = (version, minimum) => {
  const left = versionParts(version);
  const right = versionParts(minimum);
  for (let index = 0; index < 3; index += 1) {
    const a = left[index] ?? 0;
    const b = right[index] ?? 0;
    if (Number.isNaN(a)) return false;
    if (a !== b) return a > b;
  }
  return true;
};

/** Escape text for one Markdown table cell or inline span. */
export const markdownText = (value) =>
  String(value)
    .replace(/[\r\n]+/gu, " ")
    .replace(/[\\`*_[\]<>|]/gu, (character) => `\\${character}`);

/**
 * Escape Core's prose for the summary, keeping its `command` spans as inline code.
 * A span holds no backtick or line break, so it cannot close early, and GitHub shows
 * code span text literally. An unmatched backtick is escaped with the other text.
 */
export const markdownProse = (value) =>
  String(value)
    .replace(/[\r\n]+/gu, " ")
    .split(/(`[^`]+`)/u)
    .map((part, index) => (index % 2 === 1 ? part : markdownText(part)))
    .join("");

/** One inline code span; Core's filenames and digests never contain backticks. */
export const codeSpan = (value) =>
  `\`${String(value)
    .replace(/[\r\n`]+/gu, " ")
    .replaceAll("|", "\\|")}\``;

/** Escape a GitHub workflow command message. */
export const workflowCommandText = (value) =>
  String(value)
    .replaceAll("%", "%25")
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A");

/** `name<<DELIMITER` blocks keep any output value from adding other outputs. */
export const formatOutputs = (
  outputs,
  delimiter = randomBytes(12).toString("hex"),
) =>
  Object.entries(outputs)
    .map(([name, value]) => {
      const text = String(value ?? "");
      if (text.includes(delimiter))
        throw new Error("An output value contained its delimiter.");
      return `${name}<<REHEARSAL_${delimiter}\n${text}\nREHEARSAL_${delimiter}\n`;
    })
    .join("");

/** The job summary for one action run. */
export const renderSummary = ({
  coreVersion,
  outcome,
  line,
  candidates,
  problem,
}) => {
  const lines = ["## Rehearsal", ""];
  if (line) lines.push(`**${markdownProse(line)}**`, "");
  if (problem) {
    lines.push(`**${markdownProse(problem.title)}**`, "");
    for (const detail of problem.details ?? [])
      lines.push(`- ${markdownProse(detail)}`);
    if (problem.details?.length) lines.push("");
  }
  if (outcome === "none")
    lines.push("No migrations are pending, so nothing was rehearsed.", "");
  if (candidates?.files.length) {
    lines.push(
      `Pending migrations: ${candidates.files.length}. The run confirmed exactly this set, candidate digest ${codeSpan(candidates.digest)}.`,
      "",
      "| Target | Migration | SHA-256 |",
      "| --- | --- | --- |",
      ...candidates.files.map(
        (file) =>
          `| ${markdownText(file.target)} | ${codeSpan(file.filename)} | ${codeSpan(file.sha256.slice(0, 12))} |`,
      ),
      "",
    );
  }
  lines.push(
    `Rehearsal Core ${markdownText(coreVersion ?? "unknown")}. The baseline came from the committed records; no data left the runner.`,
    "",
  );
  return lines.join("\n");
};

/** Read the candidate set from `candidates --json` data. */
export const candidateSet = (data) => {
  const digest = data?.candidateSha256;
  const count = data?.candidateCount;
  const entries = Array.isArray(data?.candidates) ? data.candidates : null;
  if (
    typeof digest !== "string" ||
    !/^[a-f0-9]{64}$/u.test(digest) ||
    !Number.isInteger(count) ||
    !entries ||
    entries.length !== count
  )
    throw new Error("Rehearsal returned an unreadable candidate list.");
  return {
    digest,
    files: entries.map((entry) =>
      typeof entry === "string"
        ? { target: "primary", filename: entry, sha256: "" }
        : {
            target: String(entry.target ?? "primary"),
            filename: String(entry.filename),
            sha256: String(entry.sha256 ?? ""),
          },
    ),
  };
};

const errorDetails = (envelope) => {
  const error = envelope?.error;
  if (!error) return [];
  return [
    error.message,
    ...(Array.isArray(error.suggestions) ? error.suggestions : []),
  ]
    .filter((text) => typeof text === "string" && text.length > 0)
    .slice(0, 8);
};

/** Locate the project's Core, installing the pinned version only when it is absent. */
export const resolveCore = ({
  projectRoot,
  coreVersion,
  install = installCore,
}) => {
  const manifestPath = resolve(
    projectRoot,
    "node_modules",
    CORE_PACKAGE,
    "package.json",
  );
  if (!existsSync(manifestPath)) {
    if (!coreVersion)
      throw new ActionInputError(
        `This project does not install ${CORE_PACKAGE}. Add it as a devDependency and install dependencies before this step, or set the core-version input.`,
      );
    install(projectRoot, coreVersion);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  if (manifest.name !== CORE_PACKAGE)
    throw new ActionInputError(
      `node_modules/${CORE_PACKAGE} is not Rehearsal Core.`,
    );
  if (coreVersion && manifest.version !== coreVersion)
    throw new ActionInputError(
      `The project installs Core ${manifest.version}, but core-version is ${coreVersion}. Update one of them so they match.`,
    );
  if (!versionAtLeast(manifest.version, MINIMUM_CORE_VERSION))
    throw new ActionInputError(
      `This action needs Core ${MINIMUM_CORE_VERSION} or later for its saved result; the project installs ${manifest.version}.`,
    );
  const binRelative =
    typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.rehearsal;
  const packageRoot = dirname(manifestPath);
  const bin = resolve(packageRoot, String(binRelative ?? ""));
  const inside = relative(packageRoot, bin);
  if (!binRelative || inside.startsWith("..") || isAbsolute(inside))
    throw new ActionInputError(
      "Rehearsal Core's package has no usable CLI entry.",
    );
  return { version: manifest.version, bin };
};

const installCore = (projectRoot, version) => {
  console.log(`Installing ${CORE_PACKAGE}@${version} without install scripts.`);
  const result = spawnSync(
    "npm",
    [
      "install",
      "--no-save",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      `${CORE_PACKAGE}@${version}`,
    ],
    { cwd: projectRoot, stdio: "inherit" },
  );
  if (result.error || result.status !== 0)
    throw new Error(`npm could not install ${CORE_PACKAGE}@${version}.`);
};

/** Run one Core command with --json; progress goes to the log, the envelope is parsed. */
export const runCore = (
  bin,
  args,
  { cwd = process.cwd(), environment = process.env } = {},
) =>
  new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [bin, ...args, "--json"], {
      cwd,
      env: environment,
      stdio: ["ignore", "pipe", "inherit"],
    });
    const chunks = [];
    let bytes = 0;
    child.stdout.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > MAXIMUM_STDOUT_BYTES) {
        child.kill("SIGTERM");
        return;
      }
      chunks.push(chunk);
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      const stdout = Buffer.concat(chunks).toString("utf8");
      let envelope = null;
      try {
        envelope = JSON.parse(stdout);
      } catch {
        envelope = null;
      }
      resolvePromise({
        exitCode: code ?? (signal ? 1 : 0),
        envelope,
      });
    });
  });

const appendFile = (path, text) => {
  if (path) appendFileSync(path, text);
};

/** Run the whole action; returns the process exit code. */
export const runAction = async ({
  environment = process.env,
  projectRoot = process.cwd(),
  run = runCore,
  install,
} = {}) => {
  const summaryPath = environment.GITHUB_STEP_SUMMARY;
  const outputPath = environment.GITHUB_OUTPUT;
  let coreVersion = null;
  const finish = ({
    exitCode,
    outcome,
    line = "",
    candidates = null,
    problem = null,
  }) => {
    appendFile(
      summaryPath,
      renderSummary({ coreVersion, outcome, line, candidates, problem }),
    );
    appendFile(
      outputPath,
      formatOutputs({
        outcome,
        "result-line": line,
        "candidate-sha256": candidates?.digest ?? "",
        "candidate-count": candidates?.files.length ?? 0,
      }),
    );
    const message = line || problem?.title;
    if (message) {
      console.log(message);
      // The same details as the job summary, one line each; "- " keeps a detail
      // from starting a workflow command.
      for (const detail of problem?.details ?? [])
        console.log(`- ${String(detail).replace(/[\r\n]+/gu, " ")}`);
      if (exitCode !== 0)
        console.log(`::error title=Rehearsal::${workflowCommandText(message)}`);
    }
    return exitCode;
  };
  let inputs;
  let core;
  try {
    inputs = readInputs(environment);
    core = resolveCore({
      projectRoot,
      coreVersion: inputs.coreVersion,
      ...(install ? { install } : {}),
    });
  } catch (error) {
    return finish({
      exitCode: 1,
      outcome: "failed",
      problem: {
        title: error instanceof Error ? error.message : String(error),
      },
    });
  }
  coreVersion = core.version;
  const config = inputs.config ? [`--config=${inputs.config}`] : [];
  const step = (args) =>
    run(core.bin, [...args, ...config], { cwd: projectRoot, environment });

  const baseline = await step([
    "baseline",
    "create",
    `--records=${inputs.records}`,
    `--ledger=${inputs.ledger}`,
  ]);
  if (baseline.exitCode !== 0)
    return finish({
      exitCode: baseline.exitCode || 1,
      outcome: "failed",
      problem: {
        title:
          "Rehearsal could not create the baseline from the committed records.",
        details: errorDetails(baseline.envelope),
      },
    });

  const doctor = await step(["doctor"]);
  if (doctor.envelope?.data?.state !== "READY")
    return finish({
      exitCode: doctor.exitCode || 1,
      outcome: "failed",
      problem: {
        title: "Rehearsal is not ready to run in this job.",
        details: [
          ...(Array.isArray(doctor.envelope?.data?.checks)
            ? doctor.envelope.data.checks
                .filter((check) => check?.status === "fail")
                .map((check) =>
                  [
                    check.label,
                    [check.detail, check.remediation].filter(Boolean).join(" "),
                  ]
                    .filter(Boolean)
                    .join(": "),
                )
            : []),
          ...errorDetails(doctor.envelope),
        ],
      },
    });

  const listed = await step(["candidates"]);
  let candidates;
  try {
    if (listed.exitCode !== 0)
      throw new Error(errorDetails(listed.envelope)[0] ?? "");
    candidates = candidateSet(listed.envelope?.data);
  } catch (error) {
    return finish({
      exitCode: listed.exitCode || 1,
      outcome: "failed",
      problem: {
        title: "Rehearsal could not list the pending migrations.",
        details: [
          error instanceof Error ? error.message : String(error),
        ].filter(Boolean),
      },
    });
  }
  if (candidates.files.length === 0)
    return finish({ exitCode: 0, outcome: "none", candidates });

  // CI confirms exactly the candidate set listed above from this checkout.
  const rehearsal = await step([
    "run",
    `--confirm-candidates=${candidates.digest}`,
  ]);
  const saved = await step(["result"]);
  const result = saved.envelope?.data?.result ?? null;
  const outcome =
    result?.outcome === "passed" ||
    result?.outcome === "failed" ||
    result?.outcome === "cancelled"
      ? result.outcome
      : rehearsal.exitCode === 0
        ? "passed"
        : "failed";
  const exitCode =
    rehearsal.exitCode !== 0
      ? rehearsal.exitCode
      : outcome === "passed"
        ? 0
        : 1;
  return finish({
    exitCode,
    outcome,
    line: typeof result?.line === "string" ? result.line : "",
    candidates,
    problem:
      exitCode === 0
        ? null
        : {
            title:
              typeof result?.line === "string"
                ? "The rehearsal did not pass."
                : "The rehearsal did not pass, and no saved result was found.",
            details: [
              ...new Set(
                [
                  result?.failure?.message,
                  ...(Array.isArray(result?.failure?.suggestions)
                    ? result.failure.suggestions
                    : []),
                  ...errorDetails(rehearsal.envelope),
                ].filter((text) => typeof text === "string" && text.length > 0),
              ),
            ].slice(0, 8),
          },
  });
};

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = await runAction();
}
