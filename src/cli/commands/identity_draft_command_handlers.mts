/** Draft an identity-policy entry from the local runtime for review. */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { parseEnv } from "node:util";
import {
  discoverIdentityDraft,
  draftIdentityMatcher,
  mergeIdentityDraft,
} from "../../identity/draft.mjs";
import {
  listCopiedAccounts,
  noLocalSandboxRefusal,
  normalizeLocalSignInUserId,
} from "../../identity/local_sign_in.mjs";
import { loadRehearsalConfig } from "../../project/configuration.mjs";
import { refusedRequest } from "../../shared/diagnostics.mjs";
import { exactCommands, renderedCommand } from "../command_contract.mjs";
import type { CommandDefinition } from "../command_contract.mjs";
import {
  renderIdentityDraft,
  type IdentityDraftReport,
} from "../presentation/identity_draft_renderer.mjs";
import {
  isHumanTerminal,
  promptForSelection,
} from "../presentation/terminal.mjs";

const DEFAULT_POLICY_FILE = "infrastructure/rehearsal/identity-policy.json";
const DEFAULT_IDENTITY = "copied-account";

const readExisting = async (path: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    if (error instanceof SyntaxError)
      throw new Error(
        "The existing identity policy is not valid JSON. Fix or remove it first.",
      );
    throw error;
  }
};

export const createIdentityDraftCommandHandlers =
  (): readonly CommandDefinition[] => [
    exactCommands(
      "identity-draft",
      ["identity draft"],
      async ({ planOptions, flags }) => {
        if (Boolean(flags.emailVariable) === Boolean(flags.subjectVariable))
          throw refusedRequest({
            code: "IDENTITY_MATCHER_REQUIRED",
            message:
              "Say how the developer is recognized: --email-variable=<NAME> for a verified email, or --subject-variable=<NAME> with --providers=<provider> for a provider account ID. The variable holds the value; only its hash is written.",
            suggestion:
              "Run identity draft again with one of them: --email-variable=<NAME>, or --subject-variable=<NAME> with --providers=<provider>.",
          });
        const loaded = await loadRehearsalConfig(planOptions);
        let connectionString: string | undefined;
        try {
          connectionString = parseEnv(
            await readFile(loaded.paths.applicationEnvironment, "utf8"),
          ).DATABASE_URL;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        if (!connectionString) throw noLocalSandboxRefusal();
        const providers = (flags.identityProviders ?? "")
          .split(",")
          .filter((value) => value.trim() !== "");
        const matcher = draftIdentityMatcher(
          flags.emailVariable
            ? {
                type: "verified-email",
                variable: flags.emailVariable,
                providers,
              }
            : {
                type: "provider-subject",
                variable: flags.subjectVariable!,
                providers,
              },
        );

        let chosen = flags.signInUser;
        if (!chosen) {
          const listing = isHumanTerminal(flags)
            ? await listCopiedAccounts(connectionString)
            : { accounts: [] };
          if (listing.accounts.length === 0)
            throw new Error(
              "Choose the copied account with --user=<user id>. rehearsal identity sign-in lists them.",
            );
          chosen = await promptForSelection({
            message: "Which copied account should this identity take over?",
            flags,
            options: listing.accounts.map((account) => ({
              label: account.userId,
              value: account.userId,
            })),
          });
          if (!chosen) throw new Error("No copied account was chosen.");
        }
        const placeholderUserId = normalizeLocalSignInUserId(chosen);
        const name = flags.identityName ?? DEFAULT_IDENTITY;
        const policyPath =
          loaded.paths.identityPolicy ??
          resolve(loaded.projectRoot, DEFAULT_POLICY_FILE);
        const references = await discoverIdentityDraft(
          connectionString,
          placeholderUserId,
        );
        const { policy } = mergeIdentityDraft({
          existing: await readExisting(policyPath),
          name,
          placeholderUserId,
          matcher,
          references,
        });
        if (flags.write) {
          await mkdir(dirname(policyPath), { recursive: true });
          await writeFile(policyPath, `${JSON.stringify(policy, null, 2)}\n`);
        }
        const data: IdentityDraftReport = {
          mode: flags.write ? "written" : "preview",
          identity: name,
          placeholderUserId,
          policyFile: relative(loaded.projectRoot, policyPath),
          configured: loaded.paths.identityPolicy !== null,
          references,
          drafted: (policy.identities as Record<string, unknown>[]).at(-1)!,
        };
        // An existing policy may hold fields JSON output redacts, so the data carries
        // only the drafted identity and the terminal shows the whole file.
        return renderedCommand({
          data,
          render: () => renderIdentityDraft(data, policy),
        });
      },
    ),
  ];
