/**
 * Flyway's statement split for PostgreSQL migrations, mirrored from Flyway 13.15.0
 * (`internal/parser/Parser.java`, `PeekingReader.java` and
 * `database/postgresql/PostgreSQLParser.java`), so Rehearsal sends the server the
 * same statements Flyway would, one at a time, and runs a migration inside or
 * outside a transaction where Flyway would. Flyway's quirks are kept on purpose:
 * a statement Flyway splits oddly fails here the way it fails under Flyway.
 */

export type FlywayParseProblem =
  "copy_from_stdin" | "incomplete_statement" | "mixed_transactions";

/** A migration Flyway would refuse to run, or one Rehearsal can't send yet. */
export class FlywayParseError extends Error {
  constructor(
    readonly problem: FlywayParseProblem,
    /** The file line of the statement, counted from 1. */
    readonly line: number,
  ) {
    super(problem);
    this.name = "FlywayParseError";
  }
}

export interface FlywayStatement {
  /** The statement as Flyway sends it, from its first non-comment token, without `;`. */
  readonly sql: string;
  /** The file line the statement starts on, counted from 1. */
  readonly line: number;
}

export interface FlywayMigration {
  readonly statements: readonly FlywayStatement[];
  /** Flyway runs the whole migration in one transaction unless a statement can't. */
  readonly transactional: boolean;
  /**
   * The line of the first statement that waits forever, outside a transaction, for
   * the transaction Flyway's default `postgresql.transactional.lock=true` holds
   * open; null when none does.
   */
  readonly lockWaitLine: number | null;
}

// PostgreSQLParser.detectCanExecuteInTransaction, matched (as Java `matches()`
// does) against the leading keywords. ALTER TYPE ... ADD VALUE counts only before
// PostgreSQL 12, which Rehearsal does not run.
const NON_TRANSACTIONAL = [
  /^(CREATE|DROP) (DATABASE|TABLESPACE|SUBSCRIPTION)$/u,
  /^ALTER SYSTEM$/u,
  /^(CREATE|DROP)( UNIQUE)? INDEX CONCURRENTLY$/u,
  /^REINDEX( VERBOSE)? (SCHEMA|DATABASE|SYSTEM)$/u,
  /^VACUUM$/u,
  /^DISCARD ALL$/u,
];
const COPY_FROM_STDIN = /^COPY( .*)? FROM STDIN$/u;
// Parser.getTransactionalDetectionCutoff: later keywords never make a statement
// non-transactional.
const DETECTION_CUTOFF = 10;

type Kind = "keyword" | "identifier" | "comment" | "delimiter" | "other";
interface Token {
  readonly kind: Kind;
  readonly text: string;
  readonly start: number;
  readonly parens: number;
}

// Java's Character.isLetter, isLetterOrDigit and isWhitespace, per UTF-16 unit.
const isLetter = (c: string) => c === "_" || /\p{L}/u.test(c);
const isKeywordPart = (c: string) =>
  c === "_" || c === "$" || /[\p{L}\p{Nd}]/u.test(c);
// Flyway also skips a no-break space, which Java does not count as whitespace.
const isWhitespace = (c: string) =>
  /[\t\n\v\f\r\u001c-\u001f\u00a0]/u.test(c) ||
  (/[\p{Zs}\u2028\u2029]/u.test(c) && !/[\u2007\u202f]/u.test(c));
const isKeyword = (text: string) => /^[\p{L}_]+$/u.test(text);

// With postgresql.transactional.lock=true, Flyway's default, Flyway applies a
// migration outside a transaction while another connection sits idle in the
// transaction holding its lock, having read flyway_schema_history and the catalogs
// below. Checked with Flyway 13.15.0 on PostgreSQL 17, these statements wait for
// that transaction, which ends only after them.
const LOCKED_TABLES = new Set([
  "FLYWAY_SCHEMA_HISTORY",
  "PG_CLASS",
  "PG_NAMESPACE",
]);
const VACUUM_OPTIONS = new Set([
  "FULL",
  "FREEZE",
  "VERBOSE",
  "ANALYZE",
  "ANALYSE",
]);
/** For a statement Flyway runs outside a transaction. */
const waitsForFlywayLock = (tokens: readonly Token[]) => {
  const words = tokens
    .filter((token) => token.kind === "keyword" || token.kind === "identifier")
    .map((token) => ({ text: token.text.toUpperCase(), parens: token.parens }));
  const top = words
    .filter((word) => word.parens === 0)
    .map((word) => word.text);
  // A concurrent build waits for every older transaction.
  if (/^CREATE( UNIQUE)? INDEX CONCURRENTLY( |$)/u.test(top.join(" ")))
    return true;
  // Flyway runs only REINDEX of a schema, database or system outside a
  // transaction. A concurrent one waits for older transactions; a plain one needs
  // the indexes of flyway_schema_history or the catalogs, except in a schema
  // without the history table, which Rehearsal can't tell from the file.
  if (top[0] === "REINDEX") return true;
  if (top[0] !== "VACUUM") return false;
  // VACUUM FULL locks each table it rewrites: all of them, or those listed.
  let full = false;
  const tables: string[] = [];
  for (let i = 1; i < words.length; i++) {
    const word = words[i]!;
    if (tables.length > 0) {
      if (word.parens === 0) tables.push(word.text.split(".").at(-1)!);
    } else if (word.parens > 0) {
      const next = words[i + 1];
      if (word.text === "FULL")
        full = !(
          next?.parens === word.parens && /^(FALSE|OFF)$/u.test(next.text)
        );
    } else if (VACUUM_OPTIONS.has(word.text)) full ||= word.text === "FULL";
    else tables.push(word.text.split(".").at(-1)!);
  }
  return (
    full &&
    (tables.length === 0 || tables.some((table) => LOCKED_TABLES.has(table)))
  );
};

export const parseFlywayMigration = (source: string): FlywayMigration => {
  // Flyway reads the file without a byte order mark.
  const text = source.startsWith("\ufeff") ? source.slice(1) : source;
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++)
    if (text[i] === "\n") lineStarts.push(i + 1);
  const lineAt = (offset: number) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (lineStarts[middle]! <= offset) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };

  let at = 0;
  let parens = 0;
  // ParserContext lives for the whole file; block initiators form a stack.
  const blocks: string[] = [];
  const swallowQuoted = (quote: string, escape: string | null) => {
    // PeekingReader.swallowUntilIncludingWithEscape with self escape.
    while (at < text.length) {
      const c = text[at++]!;
      if (escape !== null && c === escape) {
        at += 1;
        continue;
      }
      if (c === quote) {
        if (text[at] === quote) {
          at += 1;
          continue;
        }
        return;
      }
    }
  };
  const readQuotedIdentifier = () => {
    const begin = at;
    swallowQuoted('"', null);
    return text.slice(begin, Math.max(begin, at - 1));
  };
  const readKeywordPart = () => {
    const begin = at;
    while (at < text.length && isKeywordPart(text[at]!)) at += 1;
    return text.slice(begin, at);
  };
  /** Parser.readToken: one token, or null for whitespace and parentheses. */
  const readToken = (): Token | null | undefined => {
    if (at >= text.length) return undefined;
    const start = at;
    const c = text[at]!;
    const token = (kind: Kind, value = text.slice(start, at)): Token => ({
      kind,
      text: value,
      start,
      parens,
    });
    if (c === "$") {
      // PostgreSQLParser: `$` plus everything up to the next `$` is the tag.
      const close = text.indexOf("$", at + 1);
      const tag = close < 0 ? text.slice(at) : text.slice(at, close + 1);
      at += tag.length;
      const end = text.indexOf(tag, at);
      at = end < 0 ? text.length : end + tag.length;
      return token("other", "");
    }
    if (c === "'") {
      at += 1;
      swallowQuoted("'", null);
      return token("other", "");
    }
    if (c === "(" || c === ")") {
      parens += c === "(" ? 1 : -1;
      at += 1;
      return null;
    }
    if (c === '"') {
      at += 1;
      const name = readQuotedIdentifier();
      // Flyway keeps only the dotted parts as this token's text.
      const parts = readAdditionalParts();
      return token("identifier", parts === "" ? name : parts);
    }
    if (text.startsWith("--", at)) {
      while (at < text.length && text[at] !== "\n" && text[at] !== "\r")
        at += 1;
      return token("comment");
    }
    if (text.startsWith("/*", at)) {
      // Parser.handleMultilineComment: nested comments, closed at `*/`.
      at += 2;
      let depth = 0;
      for (;;) {
        const next = [text.indexOf("*/", at), text.indexOf("/*", at)].filter(
          (index) => index >= 0,
        );
        if (next.length === 0) {
          at = text.length;
          break;
        }
        at = Math.min(...next);
        if (text.startsWith("/*", at)) depth += 1;
        else if (depth === 0) break;
        else depth -= 1;
        at += 2;
      }
      at = Math.min(text.length, at + 2);
      return token("comment");
    }
    if (/[0-9]/u.test(c)) {
      while (at < text.length && /[0-9]/u.test(text[at]!)) at += 1;
      return token("other");
    }
    if (/^[BEX]'/u.test(text.slice(at, at + 2))) {
      at += 2;
      swallowQuoted("'", "\\");
      return token("other", "");
    }
    if (text.startsWith("U&'", at)) {
      at += 3;
      swallowQuoted("'", null);
      return token("other", "");
    }
    if (c === ";") {
      at += 1;
      return token("delimiter");
    }
    if (isLetter(c)) {
      at += 1;
      const word = c + readKeywordPart();
      const parts = readAdditionalParts();
      if (parts !== "" || !isKeyword(word))
        return token("identifier", word + parts);
      return token("keyword", word.toUpperCase());
    }
    if (isWhitespace(c)) {
      while (at < text.length && isWhitespace(text[at]!)) at += 1;
      return null;
    }
    at += 1;
    return token("other");
  };
  /** Parser.readAdditionalIdentifierParts: up to two `.part`s after a name. */
  function readAdditionalParts() {
    let parts = "";
    for (let i = 0; i < 2 && text[at] === "."; i++) {
      at += 1;
      if (text[at] === '"') {
        at += 1;
        parts += `.${readQuotedIdentifier()}`;
      } else parts += `.${readKeywordPart()}`;
    }
    return parts;
  }

  const statements: (FlywayStatement & {
    transactional: boolean;
    waitsForLock: boolean;
  })[] = [];
  let tokens: Token[] = [];
  let keywords = 0;
  let simplified: string[] = [];
  let canRunInTransaction: boolean | null = null;
  let copy = false;
  let first: Token | null = null;
  const previous = (depth: number) => {
    // Parser.getPreviousToken: same parenthesis group, comments skipped.
    for (let i = tokens.length - 1; i >= 0; i--) {
      const candidate = tokens[i]!;
      if (candidate.parens < depth) return null;
      if (candidate.parens !== depth || candidate.kind === "comment") continue;
      return candidate;
    }
    return null;
  };
  const finish = (end: number) => {
    if (first !== null) {
      const line = lineAt(first.start);
      if (copy) throw new FlywayParseError("copy_from_stdin", line);
      const transactional = canRunInTransaction ?? true;
      statements.push({
        sql: text.slice(first.start, end).trim(),
        line,
        transactional,
        waitsForLock: !transactional && waitsForFlywayLock(tokens),
      });
    }
    tokens = [];
    keywords = 0;
    simplified = [];
    canRunInTransaction = null;
    copy = false;
    first = null;
  };
  for (;;) {
    const token = readToken();
    if (token === undefined) {
      if (first !== null && blocks.length > 0)
        throw new FlywayParseError("incomplete_statement", lineAt(first.start));
      finish(text.length);
      break;
    }
    if (token === null) continue;
    // Parser.shouldDiscard: a `;` before any statement text ends nothing.
    if (token.kind === "delimiter" && first === null) {
      tokens = [];
      continue;
    }
    if (token.kind === "keyword" && token.parens === 0) {
      keywords += 1;
      // PostgreSQLParser.adjustBlockDepth: BEGIN ATOMIC bodies, and CASE in them.
      if (previous(parens)?.text === "BEGIN" && token.text === "ATOMIC")
        blocks.push("ATOMIC");
      if (token.text === "CASE" && blocks.at(-1) === "ATOMIC")
        blocks.push("CASE");
      if (
        blocks.length > 0 &&
        token.text === "END" &&
        (blocks.at(-1) === "ATOMIC" || blocks.at(-1) === "CASE")
      )
        blocks.pop();
    }
    if (
      token.kind === "delimiter" &&
      token.parens === 0 &&
      blocks.length === 0
    ) {
      finish(token.start);
      continue;
    }
    if (
      first === null &&
      token.kind !== "comment" &&
      token.kind !== "delimiter"
    )
      first = token;
    tokens.push(token);
    if (
      keywords <= DETECTION_CUTOFF &&
      (token.kind === "keyword" || token.text === "@") &&
      token.parens === 0 &&
      (!copy || canRunInTransaction === null)
    ) {
      simplified.push(token.text);
      const leading = simplified.join(" ");
      if (!copy) copy = COPY_FROM_STDIN.test(leading);
      if (
        canRunInTransaction === null &&
        NON_TRANSACTIONAL.some((pattern) => pattern.test(leading))
      )
        canRunInTransaction = false;
    }
  }

  // ParserSqlScript: with Flyway's default mixed=false, one non-transactional
  // statement makes the migration non-transactional and any other is refused.
  const outside = statements.find((statement) => !statement.transactional);
  const inside = statements.find((statement) => statement.transactional);
  if (outside && inside)
    throw new FlywayParseError(
      "mixed_transactions",
      Math.max(outside.line, inside.line),
    );
  return {
    statements: statements.map(({ sql, line }) => ({ sql, line })),
    transactional: outside === undefined,
    lockWaitLine:
      statements.find((statement) => statement.waitsForLock)?.line ?? null,
  };
};
