/** List the made-up local test accounts a project declares in its runtime policy. */

import { readFile } from "node:fs/promises";
import { relative } from "node:path";
import { loadRehearsalConfig } from "../../project/configuration.mjs";
import { validateRuntimePolicy } from "../../runtime/lifecycle/policy.mjs";
import {
  deriveTestAccountPassword,
  readTestAccountKey,
  testAccountEmail,
  testAccountEnvironmentNames,
} from "../../runtime/lifecycle/test_accounts.mjs";
import { exactCommands, renderedCommand } from "../command_contract.mjs";
import type { CommandDefinition } from "../command_contract.mjs";
import {
  renderTestAccounts,
  type TestAccountListing,
} from "../presentation/test_account_renderer.mjs";

export const createTestAccountCommandHandlers =
  (): readonly CommandDefinition[] => [
    exactCommands(
      "identity-accounts",
      ["identity accounts"],
      async ({ planOptions, flags }) => {
        if (flags.showPasswords && flags.json)
          throw new Error(
            "--show-passwords prints to the terminal only; JSON output never includes passwords.",
          );
        const loaded = await loadRehearsalConfig(planOptions);
        const policy = loaded.paths.runtimePolicy
          ? validateRuntimePolicy(
              JSON.parse(await readFile(loaded.paths.runtimePolicy, "utf8")),
            )
          : null;
        const accounts = policy?.testAccounts ?? [];
        const key = accounts.length
          ? readTestAccountKey(loaded.paths.artifactDirectory)
          : null;
        const data: TestAccountListing = {
          accounts: accounts.map((account) => ({
            name: account.name,
            email: testAccountEmail(account.name),
            userId: account.userId,
            claimNames: Object.keys(account.claims).sort(),
            variables: [
              testAccountEnvironmentNames(account.name).email,
              testAccountEnvironmentNames(account.name).password,
            ],
          })),
          signInReady: key !== null,
          runtimeEnvironmentFile: relative(
            loaded.projectRoot,
            loaded.paths.applicationEnvironment,
          ),
        };
        // Passwords stay out of `data`, which is also the JSON output.
        const passwords =
          flags.showPasswords && key
            ? Object.fromEntries(
                accounts.map((account) => [
                  account.name,
                  deriveTestAccountPassword(key, account.name),
                ]),
              )
            : null;
        return renderedCommand({
          data,
          render: () => renderTestAccounts(data, passwords),
        });
      },
    ),
  ];
