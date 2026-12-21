/** Sign in locally as a copied account's placeholder user, without a provider. */

import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import {
  buildLocalSignInRemovalSql,
  buildLocalSignInSql,
  deriveLocalSignInPassword,
  listCopiedAccounts,
  normalizeLocalSignInUserId,
  placeholderEmail,
  readLocalSignInUsers,
  runLocalSignInSql,
  writeLocalSignInUsers,
} from "../../identity/local_sign_in.mjs";
import { loadRehearsalConfig } from "../../project/configuration.mjs";
import { readOrCreateTestAccountKey } from "../../runtime/lifecycle/test_accounts.mjs";
import { exactCommands, renderedCommand } from "../command_contract.mjs";
import type { CommandDefinition } from "../command_contract.mjs";
import {
  renderLocalSignIn,
  type LocalSignInReport,
} from "../presentation/local_sign_in_renderer.mjs";
import {
  isHumanTerminal,
  promptForConfirmation,
  promptForSelection,
} from "../presentation/terminal.mjs";

const report = (data: LocalSignInReport, password: string | null = null) =>
  renderedCommand({ data, render: () => renderLocalSignIn(data, password) });

export const createLocalSignInCommandHandlers =
  (): readonly CommandDefinition[] => [
    exactCommands(
      "identity-sign-in",
      ["identity sign-in"],
      async ({ planOptions, flags }) => {
        const loaded = await loadRehearsalConfig(planOptions);
        const artifactRoot = loaded.paths.artifactDirectory;
        let connectionString: string | undefined;
        try {
          connectionString = parseEnv(
            await readFile(loaded.paths.applicationEnvironment, "utf8"),
          ).DATABASE_URL;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        if (!connectionString)
          throw new Error(
            "There is no local sandbox yet. Run rehearsal reset, then try again.",
          );
        const remembered = readLocalSignInUsers(artifactRoot);

        if (flags.signInRemove) {
          if (!flags.signInUser)
            throw new Error("--remove needs --user=<user id>.");
          const userId = normalizeLocalSignInUserId(flags.signInUser);
          await runLocalSignInSql(
            connectionString,
            buildLocalSignInRemovalSql(userId),
          );
          const kept = remembered.filter((id) => id !== userId);
          writeLocalSignInUsers(artifactRoot, kept);
          return report({ mode: "removed", userId, remembered: kept });
        }

        let chosen = flags.signInUser;
        if (!chosen) {
          const listing = await listCopiedAccounts(connectionString);
          if (!isHumanTerminal(flags) || listing.accounts.length === 0)
            return report({
              mode: "list",
              accounts: listing.accounts,
              moreAccounts: listing.more,
              remembered,
            });
          chosen = await promptForSelection({
            message: "Which copied account would you like to sign in as?",
            flags,
            options: listing.accounts.map((account) => ({
              label: account.signInReady
                ? `${account.userId} (local sign-in on)`
                : account.userId,
              value: account.userId,
            })),
          });
          if (!chosen) return report({ mode: "cancelled", remembered });
        }
        const userId = normalizeLocalSignInUserId(chosen);
        const email = placeholderEmail(userId);

        if (flags.signInConfirmation === undefined) {
          if (!isHumanTerminal(flags))
            return report({ mode: "preview", userId, email, remembered });
          console.log(
            `\n${renderLocalSignIn({ mode: "preview", userId, email, remembered }, null)}\n`,
          );
          const accepted = await promptForConfirmation(
            "Turn on local sign-in for this copied account?",
            flags,
          );
          if (!accepted) return report({ mode: "cancelled", remembered });
        } else if (
          normalizeLocalSignInUserId(flags.signInConfirmation) !== userId
        ) {
          throw new Error(
            `Local sign-in confirmation does not match. Expected --confirm-sign-in=${userId}.`,
          );
        }

        const next = remembered.includes(userId)
          ? remembered
          : [...remembered, userId];
        const key = readOrCreateTestAccountKey(artifactRoot);
        await runLocalSignInSql(
          connectionString,
          buildLocalSignInSql([userId], key, { missing: "refuse" }),
        );
        writeLocalSignInUsers(artifactRoot, next);
        // The password stays out of the data, which is also the JSON output.
        return report(
          { mode: "enabled", userId, email, remembered: next },
          deriveLocalSignInPassword(key, userId),
        );
      },
    ),
  ];
