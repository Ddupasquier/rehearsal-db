/**
 * A psql line that sends text to the server as one query, the way a Go migration
 * tool sends a block with a single Exec. psql never splits it, expands variables in
 * it or reads backslash commands from it.
 */

/** One line of SQL text: an escape string holding the text, newlines included. */
const escapeString = (text: string) =>
  `E'${text.replace(/[\\'\n\r]/gu, (character) => ({ "\\": "\\\\", "'": "''", "\n": "\\n", "\r": "\\r" })[character]!)}'`;

/** `\gexec` runs the selected text as one query; psql reports a failure on this line. */
export const psqlOneQuery = (text: string) =>
  `select ${escapeString(text)} \\gexec`;
