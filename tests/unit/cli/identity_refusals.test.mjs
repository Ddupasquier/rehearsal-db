import { spawnSync } from "node:child_process";
import {
  access,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createCleanProcessEnvironment } from "../../../dist/src/shared/process_environment.mjs";

const cli = fileURLToPath(
  new URL("../../../dist/src/cli/rehearsal.mjs", import.meta.url),
);
const directories = [];
afterEach(async () => {
  for (const path of directories.splice(0))
    await rm(path, { recursive: true, force: true });
});
const directory = async (prefix) => {
  const path = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  directories.push(path);
  return path;
};

/** A Supabase project whose local sandbox was never created. */
const project = async () => {
  const root = await directory("rehearsal-identity-refusal-");
  const state = await directory("rehearsal-identity-state-");
  await mkdir(join(root, "supabase/migrations"), { recursive: true });
  await writeFile(
    join(root, "rehearsal.config.mjs"),
    `export default {
      schemaVersion: 1,
      project: { name: "identity-refusal" },
      supabase: {
        workdir: ".",
        migrationDirectory: "supabase/migrations",
        rehearsalConfig: "supabase/config.toml",
        runtimeWorkdir: ".rehearsal/runtime",
      },
      baseline: {
        artifactDirectory: ".rehearsal",
        sanitizationPolicy: "rehearsal/policy.json",
      },
      application: { startCommand: "npm run dev", proofCommand: "npm test" },
      runtime: {
        applicationUrl: "http://localhost:5175",
        projectId: "identity-refusal-rehearsal",
        apiPort: 58331,
        databasePort: 58332,
        studioPort: 58333,
      },
      safety: { hostedAccess: "disabled", outboundNetwork: "deny" },
    };\n`,
  );
  return { root, state };
};

// PATH holds only Node, so no command can reach a container engine or a database tool.
const invoke = ({ root, state }, args) => {
  const result = spawnSync(process.execPath, [cli, ...args, "--json"], {
    cwd: root,
    encoding: "utf8",
    timeout: 60_000,
    env: createCleanProcessEnvironment({
      overrides: {
        PATH: dirname(process.execPath),
        REHEARSAL_USER_STATE_DIRECTORY: state,
      },
    }),
  });
  const { error } = JSON.parse(result.stdout);
  return {
    status: result.status,
    category: error.category,
    code: error.code,
    message: error.message,
    suggestions: error.suggestions,
  };
};

const draftedPolicy = (root) =>
  access(join(root, "infrastructure/rehearsal/identity-policy.json")).then(
    () => true,
    () => false,
  );

describe("identity refusals are classified, with their own next step", () => {
  it("refuses sign-in and a draft before the sandbox exists, and points to reset", async () => {
    const created = await project();
    for (const args of [
      ["identity", "sign-in"],
      ["identity", "draft", "--email-variable=OWNER_EMAIL", "--write"],
    ])
      expect(invoke(created, args), args.join(" ")).toEqual({
        status: 2,
        category: "configuration_invalid",
        code: "IDENTITY_SANDBOX_MISSING",
        message:
          "There is no local sandbox yet. Run rehearsal reset, then try again.",
        suggestions: [
          "Run rehearsal reset to create the local sandbox from the baseline, then run this command again.",
        ],
      });
    expect(await draftedPolicy(created.root)).toBe(false);
  });

  it("refuses a draft that names neither or both ways to recognize the developer", async () => {
    const created = await project();
    for (const args of [
      ["identity", "draft", "--write"],
      [
        "identity",
        "draft",
        "--email-variable=OWNER_EMAIL",
        "--subject-variable=OWNER_SUBJECT",
        "--write",
      ],
    ]) {
      const refusal = invoke(created, args);
      expect(refusal, args.join(" ")).toMatchObject({
        status: 2,
        category: "configuration_invalid",
        code: "IDENTITY_MATCHER_REQUIRED",
        suggestions: [
          "Run identity draft again with one of them: --email-variable=<NAME>, or --subject-variable=<NAME> with --providers=<provider>.",
        ],
      });
      expect(refusal.message).toMatch(/^Say how the developer is recognized:/u);
    }
    expect(await draftedPolicy(created.root)).toBe(false);
  });
});
