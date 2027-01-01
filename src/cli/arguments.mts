/** Parse and classify the stable Rehearsal command-line contract. */

import { RehearsalError } from "../shared/diagnostics.mjs";
import { unknownOptionError } from "./command_suggestions.mjs";

export type RehearsalVerbosity = "normal" | "verbose" | "debug";

export interface RehearsalCliFlags {
  json: boolean;
  help: boolean;
  version: boolean;
  verbosity: RehearsalVerbosity;
  dryRun: boolean;
  write: boolean;
  /** `try` only: keep the sample folder after a passing rehearsal. */
  keep: boolean;
  plain: boolean;
  configPath: string | undefined;
  receiptPath: string | undefined;
  confirmation: string | undefined;
  recordsPath: string | undefined;
  ledgerPath: string | undefined;
  /** `baseline draft`: the last migration the drafted baseline includes. */
  throughMigration: string | undefined;
  assetsPath: string | undefined;
  target: string | undefined;
  nativeIdentity: string | undefined;
  sourceSha256: string | undefined;
  candidateSha256: string | undefined;
  includeRuntime: boolean;
  includeImages: boolean;
  imageIds: string[] | undefined;
  imagesOnly: boolean;
  cleanupConfirmation: string | undefined;
  stopConfirmation: string | undefined;
  engineStopConfirmation: string | undefined;
  workloadConfirmation: string | undefined;
  managedConfirmation: string | undefined;
  proposalPath: string | undefined;
  sourceAccessConfirmation: string | undefined;
  sourceRetirementConfirmation: string | undefined;
  refreshConfirmation: string | undefined;
  explainConfirmation: string | undefined;
  reviewConfirmation: string | undefined;
  proofsConfirmation: string | undefined;
  identityConfirmation: string | undefined;
  identityName: string | undefined;
  /** Print declared test-account passwords in the terminal. */
  showPasswords?: boolean;
  signInUser?: string;
  signInConfirmation?: string;
  signInRemove?: boolean;
  emailVariable?: string;
  subjectVariable?: string;
  identityProviders?: string;
  exitGuidedSession: boolean;
  guided: boolean;
}

export interface ParsedArguments {
  flags: RehearsalCliFlags;
  positionals: string[];
}

const capabilityOptionsError = (message: string) =>
  new RehearsalError({
    category: "configuration_invalid",
    code: "CONFIGURATION_INVALID",
    message,
    refused: "No Rehearsal command was executed.",
    suggestions: ["Run rehearsal --help to list supported options."],
  });

export const parseArguments = (
  arguments_: readonly string[],
): ParsedArguments => {
  if (
    arguments_.filter((argument) => !argument.startsWith("-")).join(" ") ===
      "inspect capabilities" &&
    arguments_.some(
      (argument) =>
        argument.startsWith("-") &&
        ![
          "--json",
          "--plain",
          "--verbose",
          "--debug",
          "--help",
          "-h",
          "--version",
          "-V",
        ].includes(argument) &&
        !argument.startsWith("--receipt="),
    )
  )
    throw capabilityOptionsError(
      "Capabilities inspection accepts only output options and an explicit receipt selection.",
    );
  const flags: RehearsalCliFlags = {
    json: false,
    help: false,
    version: false,
    verbosity: "normal",
    dryRun: false,
    write: false,
    keep: false,
    plain: false,
    configPath: undefined,
    receiptPath: undefined,
    confirmation: undefined,
    recordsPath: undefined,
    ledgerPath: undefined,
    throughMigration: undefined,
    assetsPath: undefined,
    target: undefined,
    nativeIdentity: undefined,
    sourceSha256: undefined,
    candidateSha256: undefined,
    includeRuntime: false,
    includeImages: false,
    imageIds: undefined,
    imagesOnly: false,
    cleanupConfirmation: undefined,
    stopConfirmation: undefined,
    engineStopConfirmation: undefined,
    workloadConfirmation: undefined,
    managedConfirmation: undefined,
    proposalPath: undefined,
    sourceAccessConfirmation: undefined,
    sourceRetirementConfirmation: undefined,
    refreshConfirmation: undefined,
    explainConfirmation: undefined,
    reviewConfirmation: undefined,
    proofsConfirmation: undefined,
    identityConfirmation: undefined,
    identityName: undefined,
    exitGuidedSession: false,
    guided: false,
  };
  const positionals: string[] = [];
  for (const argument of arguments_) {
    if (argument === "--json") flags.json = true;
    else if (argument === "--help" || argument === "-h") flags.help = true;
    else if (argument === "--version" || argument === "-V")
      flags.version = true;
    else if (argument === "--verbose") flags.verbosity = "verbose";
    else if (argument === "--debug") flags.verbosity = "debug";
    else if (argument === "--dry-run") flags.dryRun = true;
    else if (argument === "--write") flags.write = true;
    else if (argument === "--keep") flags.keep = true;
    else if (argument === "--show-passwords") flags.showPasswords = true;
    else if (argument === "--remove") flags.signInRemove = true;
    else if (argument.startsWith("--user="))
      flags.signInUser = argument.slice("--user=".length);
    else if (argument.startsWith("--email-variable="))
      flags.emailVariable = argument.slice("--email-variable=".length);
    else if (argument.startsWith("--subject-variable="))
      flags.subjectVariable = argument.slice("--subject-variable=".length);
    else if (argument.startsWith("--providers="))
      flags.identityProviders = argument.slice("--providers=".length);
    else if (argument.startsWith("--confirm-sign-in="))
      flags.signInConfirmation = argument.slice("--confirm-sign-in=".length);
    else if (argument === "--plain") flags.plain = true;
    else if (argument.startsWith("--receipt=")) {
      if (flags.receiptPath !== undefined)
        throw capabilityOptionsError(
          "Receipt observation option must be provided once.",
        );
      flags.receiptPath = argument.slice("--receipt=".length);
    } else if (argument.startsWith("--config="))
      flags.configPath = argument.slice("--config=".length);
    else if (argument.startsWith("--confirm-candidates="))
      flags.confirmation = argument.slice("--confirm-candidates=".length);
    else if (argument.startsWith("--confirm-cleanup="))
      flags.cleanupConfirmation = argument.slice("--confirm-cleanup=".length);
    else if (argument.startsWith("--confirm-stop="))
      flags.stopConfirmation = argument.slice("--confirm-stop=".length);
    else if (argument.startsWith("--confirm-engine-stop="))
      flags.engineStopConfirmation = argument.slice(
        "--confirm-engine-stop=".length,
      );
    else if (argument.startsWith("--confirm-workloads="))
      flags.workloadConfirmation = argument.slice(
        "--confirm-workloads=".length,
      );
    else if (argument.startsWith("--confirm-managed="))
      flags.managedConfirmation = argument.slice("--confirm-managed=".length);
    else if (argument.startsWith("--proposal="))
      flags.proposalPath = argument.slice("--proposal=".length);
    else if (argument.startsWith("--confirm-source-access="))
      flags.sourceAccessConfirmation = argument.slice(
        "--confirm-source-access=".length,
      );
    else if (argument.startsWith("--confirm-source-retirement="))
      flags.sourceRetirementConfirmation = argument.slice(
        "--confirm-source-retirement=".length,
      );
    else if (argument.startsWith("--confirm-refresh="))
      flags.refreshConfirmation = argument.slice("--confirm-refresh=".length);
    else if (argument.startsWith("--confirm-review="))
      flags.reviewConfirmation = argument.slice("--confirm-review=".length);
    else if (argument.startsWith("--confirm-proofs="))
      flags.proofsConfirmation = argument.slice("--confirm-proofs=".length);
    else if (argument.startsWith("--confirm-explain="))
      flags.explainConfirmation = argument.slice("--confirm-explain=".length);
    else if (argument.startsWith("--confirm-identity="))
      flags.identityConfirmation = argument.slice("--confirm-identity=".length);
    else if (argument.startsWith("--identity="))
      flags.identityName = argument.slice("--identity=".length);
    else if (argument.startsWith("--records="))
      flags.recordsPath = argument.slice("--records=".length);
    else if (argument.startsWith("--ledger="))
      flags.ledgerPath = argument.slice("--ledger=".length);
    else if (argument.startsWith("--through="))
      flags.throughMigration = argument.slice("--through=".length);
    else if (argument.startsWith("--assets="))
      flags.assetsPath = argument.slice("--assets=".length);
    else if (argument.startsWith("--native-identity="))
      flags.nativeIdentity = argument.slice("--native-identity=".length);
    else if (argument.startsWith("--source-sha256="))
      flags.sourceSha256 = argument.slice("--source-sha256=".length);
    else if (argument.startsWith("--candidate-sha256="))
      flags.candidateSha256 = argument.slice("--candidate-sha256=".length);
    else if (argument.startsWith("--target="))
      flags.target = argument.slice("--target=".length);
    else if (argument === "--include-runtime") flags.includeRuntime = true;
    else if (argument === "--include-images") flags.includeImages = true;
    else if (argument === "--images-only") {
      flags.imagesOnly = true;
      flags.includeImages = true;
    } else if (argument.startsWith("--image-id="))
      (flags.imageIds ??= []).push(argument.slice("--image-id=".length));
    else if (argument.startsWith("-")) throw unknownOptionError(argument);
    else positionals.push(argument);
  }
  if (
    flags.receiptPath !== undefined &&
    positionals.join(" ") !== "inspect capabilities"
  )
    throw capabilityOptionsError(
      "Receipt observation is available only through inspect capabilities.",
    );
  return { flags, positionals };
};

export const resetGuidedFlags = (flags: RehearsalCliFlags): void => {
  Object.assign(flags, {
    dryRun: false,
    receiptPath: undefined,
    write: false,
    keep: false,
    confirmation: undefined,
    recordsPath: undefined,
    ledgerPath: undefined,
    throughMigration: undefined,
    assetsPath: undefined,
    target: undefined,
    nativeIdentity: undefined,
    sourceSha256: undefined,
    candidateSha256: undefined,
    includeRuntime: false,
    includeImages: false,
    imageIds: undefined,
    imagesOnly: false,
    cleanupConfirmation: undefined,
    stopConfirmation: undefined,
    engineStopConfirmation: undefined,
    workloadConfirmation: undefined,
    managedConfirmation: undefined,
    proposalPath: undefined,
    sourceAccessConfirmation: undefined,
    sourceRetirementConfirmation: undefined,
    refreshConfirmation: undefined,
    explainConfirmation: undefined,
    reviewConfirmation: undefined,
    proofsConfirmation: undefined,
    identityConfirmation: undefined,
    identityName: undefined,
    exitGuidedSession: false,
  });
};

/** Commands that can change project state with some flags; the guide locks these per action. */
const PROJECT_CHANGING_COMMANDS = new Set([
  "setup",
  "init",
  "baseline prepare",
  "baseline draft",
  "privacy key",
  "cleanup",
  "cleanup containers",
  "stop-stale",
  "source apply",
  "source retire",
  "refresh",
  "identity claim",
  "identity connect",
  "identity sign-in",
  "identity draft",
  "run",
  "baseline create",
  "baseline refresh",
  "open",
  "start",
  "migrate",
  "measure impact",
  "reset",
  "stop",
  "discard",
]);

/**
 * A guided action's confirmations are collected while it runs, so lock every
 * action that could change the project rather than reading its flags up front.
 */
export const guidedActionMutatesProject = (command: string): boolean =>
  PROJECT_CHANGING_COMMANDS.has(command);

export const commandMutatesProject = ({
  command,
  flags,
}: {
  command: string;
  flags: RehearsalCliFlags;
}): boolean => {
  if (!PROJECT_CHANGING_COMMANDS.has(command)) return false;
  if (
    [
      "setup",
      "init",
      "baseline prepare",
      "baseline draft",
      "identity draft",
      "privacy key",
    ].includes(command)
  )
    return flags.write;
  if (["cleanup", "cleanup containers"].includes(command)) return flags.write;
  if (command === "stop-stale") return Boolean(flags.stopConfirmation);
  if (command === "source apply")
    return Boolean(flags.sourceAccessConfirmation);
  if (command === "source retire")
    return Boolean(flags.sourceRetirementConfirmation);
  if (command === "refresh") return Boolean(flags.refreshConfirmation);
  if (command === "identity claim") return Boolean(flags.identityConfirmation);
  if (command === "run") return !flags.dryRun;
  return true;
};
