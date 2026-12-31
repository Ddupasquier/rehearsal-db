/** Short explanatory screens for setup choices, without executing setup commands. */
import type { RehearsalCliFlags } from "../arguments.mjs";
import { REHEARSAL_NODE_LABEL } from "../../shared/node_runtime.mjs";
import { terminalStyle } from "./terminal.mjs";

export const renderGuidedNodeHelp = (
  version: string,
  flags: RehearsalCliFlags,
): string =>
  [
    "",
    terminalStyle(flags, "1", "SUPPORTED NODE.JS REQUIRED"),
    `This shell is using Node.js ${version}. Rehearsal has not changed your project.`,
    `Supported releases: ${REHEARSAL_NODE_LABEL}.`,
    "",
    "Recommended with nvm:",
    "  nvm install --lts",
    "  nvm use --lts",
    "",
    "Then reinstall Rehearsal in your scratch project and run npx @rehearsal-db/core again.",
  ].join("\n");

export const renderSqliteBaselineHelp = (): string =>
  [
    "",
    "SQLITE BASELINE",
    "Draft the first baseline from your migrations: rehearsal baseline draft --through=<migration>",
    "It previews the ledger, a few synthetic rows per table and, if you have none, a KEEP privacy policy.",
    "Add --write, review the files, then run the baseline create command the draft prints, for the default config: rehearsal baseline create --records=rehearsal/synthetic.sqlite --ledger=rehearsal/sqlite-ledger.json",
    "See the package's docs/sqlite.md for the file format, bounds and recovery instructions.",
    "",
  ].join("\n");
