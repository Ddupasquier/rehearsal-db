/**
 * Replace filesystem paths in Rehearsal's own messages before they are sent anywhere.
 * Package names such as `@scope/name`, URLs and two-word alternatives such as
 * `run/verify` are left alone. A bare two-segment relative path without a file
 * extension is indistinguishable from those and is left too, so previews stay the
 * final check.
 */
const SEGMENT = String.raw`[\w.@+-]+`;
const NOT_INSIDE_A_TOKEN = String.raw`(?<![\w:/.@+~-])`;
const PATHS = new RegExp(
  [
    // Windows drive paths.
    "\\b[A-Za-z]:\\\\[^\\s\"'`)]+",
    // Absolute, home-relative and dot-relative paths.
    `${NOT_INSIDE_A_TOKEN}(?:~|\\.{1,2})?/${SEGMENT}(?:/${SEGMENT})*/?`,
    // Relative paths that start with a dot directory, such as .rehearsal/current.
    `${NOT_INSIDE_A_TOKEN}\\.${SEGMENT}(?:/${SEGMENT})+/?`,
    // Relative paths with three or more segments.
    `${NOT_INSIDE_A_TOKEN}${SEGMENT}(?:/${SEGMENT}){2,}/?`,
    // Two-segment relative paths that end in a file extension.
    `${NOT_INSIDE_A_TOKEN}${SEGMENT}/[\\w@+-][\\w.@+-]*\\.[A-Za-z][A-Za-z0-9]{0,5}\\b`,
  ].join("|"),
  "gu",
);

export const PATH_MASK = "[path]";

export const maskPaths = (text: string): string =>
  text.replace(PATHS, (match) => {
    // Keep sentence punctuation that the greedy segment pattern swallowed.
    const trailing = /[.,;:]+$/u.exec(match)?.[0] ?? "";
    return `${PATH_MASK}${trailing}`;
  });
