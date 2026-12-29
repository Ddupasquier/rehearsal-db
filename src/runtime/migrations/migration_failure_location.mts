/** Where the provider says a migration failed: the file, and the statement or line. Never SQL. */
import { redactDiagnosticValue } from "../../shared/diagnostics.mjs";
import { isMigrationWorkspacePath } from "./migration_failure_source.mjs";

export interface MigrationFailureLocation {
  readonly schemaVersion: 1;
  /** The file the provider was applying when it failed. */
  readonly filename: string;
  /** 1-based statement in that file, counted the way the provider splits statements. */
  readonly statement: number | null;
  /** The line psql reports for the failing statement: the line where that statement ends. */
  readonly line: number | null;
}

/** The provider's first error line and the token at its error position. */
export interface MigrationProviderError {
  readonly schemaVersion: 1;
  readonly message: string;
  readonly token: string | null;
}

/** Set by the CLI for its runtime manager, which then reports the provider's error line. */
export const PROVIDER_ERROR_DETAIL_VARIABLE = "REHEARSAL_DEBUG_PROVIDER_ERRORS";
export const providerErrorDetailRequested = (
  environment: NodeJS.ProcessEnv = process.env,
): boolean => environment[PROVIDER_ERROR_DETAIL_VARIABLE] === "1";

const MAXIMUM_POSITION = 1_000_000;
const MAXIMUM_MESSAGE = 300;
const MAXIMUM_TOKEN = 64;
const MAXIMUM_STDERR = 128 * 1024;
const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]/gu;
const CONTROLS =
  /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
const WORD = /[\p{L}\p{N}_$]/u;
const CARET = /^(\s*)\^\s*$/u;
const SUPABASE_ERROR = /^ERROR:\s+\S[^\r\n]*\(SQLSTATE [0-9A-Z]{5}\)$/u;
const SUPABASE_APPLYING = /^Applying migration (.+)\.\.\.$/u;
const SUPABASE_STATEMENT = /^At statement(?::\s*(\d{1,7})$|\s+(\d{1,7}):)/u;
const PSQL_ERROR =
  /^psql:<stdin>:(\d{1,7}):\s*((?:ERROR|FATAL):\s+[0-9A-Z]{5}(?::\s.*|:|\s*))$/u;
const PSQL_EXCERPT = /^LINE \d{1,7}: /u;
const MYSQL_ERROR = /^ERROR \d{1,5} \([0-9A-Z]{5}\)(?: at line \d{1,9})?: \S/u;

const isPosition = (value: unknown): value is number =>
  Number.isSafeInteger(value) &&
  (value as number) >= 1 &&
  (value as number) <= MAXIMUM_POSITION;

export const isMigrationFailureFilename = (value: unknown): value is string =>
  isMigrationWorkspacePath(value) && Buffer.byteLength(value) <= 255;

const providerLines = (stderr: string): string[] | undefined =>
  Buffer.byteLength(stderr) > MAXIMUM_STDERR
    ? undefined
    : stderr
        .replace(ANSI, "")
        .split(/\r?\n/u)
        .map((line) => line.trimEnd());

/**
 * `supabase migration up` prints `Applying migration <file>...` just before it applies each
 * file. A failure prints `ERROR: … (SQLSTATE …)`, optional detail, then `At statement: <n>`
 * counted from 0 (older CLIs print `At statement <n>: …`). Only one error, after a file this
 * run was given, names a location.
 */
export const readSupabaseFailureLocation = ({
  stderr,
  filenames,
}: {
  stderr: string;
  filenames: readonly string[];
}): MigrationFailureLocation | undefined => {
  const lines = providerLines(stderr);
  if (!lines) return undefined;
  const errors = lines.flatMap((line, index) =>
    SUPABASE_ERROR.test(line) ? [index] : [],
  );
  if (errors.length !== 1) return undefined;
  const error = errors[0]!;
  let filename: string | undefined;
  for (let index = error - 1; index >= 0 && filename === undefined; index -= 1)
    filename = lines[index]!.match(SUPABASE_APPLYING)?.[1];
  if (
    filename === undefined ||
    !filenames.includes(filename) ||
    !isMigrationFailureFilename(filename)
  )
    return undefined;
  let statement: number | null = null;
  for (const line of lines.slice(error + 1)) {
    if (SUPABASE_APPLYING.test(line)) break;
    const match = line.match(SUPABASE_STATEMENT);
    if (match) {
      const reported = Number(match[1] ?? match[2]) + 1;
      statement = isPosition(reported) ? reported : null;
      break;
    }
  }
  return { schemaVersion: 1, filename, statement, line: null };
};

/** psql prints `psql:<stdin>:<line>: ERROR: …` with the line where the failing statement ends. */
export const readPsqlFailureLine = (stderr: string): number | null => {
  const reported = new Set(
    (providerLines(stderr) ?? []).flatMap((line) => {
      const match = line.match(PSQL_ERROR);
      return match ? [Number(match[1])] : [];
    }),
  );
  const [line] = reported;
  return reported.size === 1 && isPosition(line) ? line : null;
};

/**
 * The `LINE n:` psql prints under its only error, at verbose or default verbosity,
 * for an error with a position. psql counts it within the query it sent, so for a
 * file sent as one query it is the file's line. Null without one; the excerpt after
 * it is never kept.
 */
export const readPsqlQueryLine = (stderr: string): number | null => {
  const lines = providerLines(stderr) ?? [];
  const errors = lines.flatMap((line, index) =>
    PSQL_ERROR.test(line) ? [index] : [],
  );
  if (errors.length !== 1) return null;
  const match = lines[errors[0]! + 1]?.match(/^LINE (\d{1,7}): /u);
  const line = match ? Number(match[1]) : null;
  return isPosition(line) ? line : null;
};

const tokenAt = (text: string, column: number): string | null => {
  const at = text[column];
  if (at === undefined || /\s/u.test(at)) return null;
  if (!WORD.test(at)) return at;
  let start = column;
  let end = column + 1;
  while (start > 0 && WORD.test(text[start - 1]!)) start -= 1;
  while (end < text.length && WORD.test(text[end]!)) end += 1;
  return end - start <= MAXIMUM_TOKEN ? text.slice(start, end) : null;
};

/** The token above the first caret-only line after `from`; the rest of the SQL is never kept. */
const caretToken = (
  lines: readonly string[],
  from: number,
  excerpt: (line: string) => boolean = () => true,
): string | null => {
  for (let index = from + 1; index < lines.length; index += 1) {
    const caret = lines[index]!.match(CARET);
    if (!caret) continue;
    const above = lines[index - 1];
    return above !== undefined && index - 1 > from && excerpt(above)
      ? tokenAt(above, caret[1]!.length)
      : null;
  }
  return null;
};

const clean = (value: string, maximum: number): string => {
  const text = String(redactDiagnosticValue(value))
    .replace(CONTROLS, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (text.length <= maximum) return text;
  // Never split a surrogate pair: the frame must survive a UTF-8 round trip.
  const cut = /[\ud800-\udbff]/u.test(text[maximum - 2]!)
    ? maximum - 2
    : maximum - 1;
  return `${text.slice(0, cut)}…`;
};

/**
 * The provider's first error line, and only the token at its error position from any SQL
 * excerpt that follows. PostgreSQL needs psql's verbose output to include the message.
 */
export const readProviderError = ({
  provider,
  stderr,
}: {
  provider: "postgresql" | "supabase" | "mysql";
  stderr: string;
}): MigrationProviderError | undefined => {
  const lines = providerLines(stderr);
  if (!lines) return undefined;
  if (provider === "supabase") {
    const error = lines.findIndex((line) => SUPABASE_ERROR.test(line));
    if (error < 0) return undefined;
    const statement = lines.findIndex(
      (line, index) => index > error && /^At statement:\s*\d{1,7}$/u.test(line),
    );
    return {
      schemaVersion: 1,
      message: clean(lines[error]!, MAXIMUM_MESSAGE),
      token:
        statement < 0
          ? null
          : (() => {
              const token = caretToken(lines, statement);
              return token === null ? null : clean(token, MAXIMUM_TOKEN);
            })(),
    };
  }
  if (provider === "mysql") {
    // The mysql client prints no caret or excerpt, so there is no token to report.
    const error = lines.find((line) => MYSQL_ERROR.test(line));
    return error === undefined
      ? undefined
      : {
          schemaVersion: 1,
          message: clean(error, MAXIMUM_MESSAGE),
          token: null,
        };
  }
  const error = lines.findIndex((line) => PSQL_ERROR.test(line));
  if (error < 0) return undefined;
  const token = caretToken(lines, error, (line) => PSQL_EXCERPT.test(line));
  return {
    schemaVersion: 1,
    message: clean(lines[error]!.match(PSQL_ERROR)![2]!, MAXIMUM_MESSAGE),
    token: token === null ? null : clean(token, MAXIMUM_TOKEN),
  };
};

const fail = (): never => {
  throw new Error("Invalid migration failure location.");
};

export const parseMigrationFailureLocation = (
  value: unknown,
): MigrationFailureLocation => {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail();
  const location = value as Record<string, unknown>;
  if (
    Object.keys(location).sort().join(",") !==
      "filename,line,schemaVersion,statement" ||
    location.schemaVersion !== 1 ||
    !isMigrationFailureFilename(location.filename) ||
    !(location.statement === null || isPosition(location.statement)) ||
    !(location.line === null || isPosition(location.line))
  )
    fail();
  return {
    schemaVersion: 1,
    filename: location.filename as string,
    statement: location.statement as number | null,
    line: location.line as number | null,
  };
};

export const parseMigrationProviderError = (
  value: unknown,
): MigrationProviderError => {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail();
  const detail = value as Record<string, unknown>;
  const text = (entry: unknown, maximum: number): entry is string =>
    typeof entry === "string" &&
    entry.length > 0 &&
    entry.length <= maximum &&
    clean(entry, maximum) === entry;
  if (
    Object.keys(detail).sort().join(",") !== "message,schemaVersion,token" ||
    detail.schemaVersion !== 1 ||
    !text(detail.message, MAXIMUM_MESSAGE) ||
    !(detail.token === null || text(detail.token, MAXIMUM_TOKEN))
  )
    fail();
  return {
    schemaVersion: 1,
    message: detail.message as string,
    token: detail.token as string | null,
  };
};

const LOCATION_FRAME = "Rehearsal migration location v1: ";
const PROVIDER_ERROR_FRAME = "Rehearsal migration provider error v1: ";
const frame = (prefix: string, value: unknown): string =>
  prefix + Buffer.from(JSON.stringify(value)).toString("base64url");

export const renderMigrationLocationFrame = (
  location: MigrationFailureLocation,
): string => frame(LOCATION_FRAME, parseMigrationFailureLocation(location));

export const renderMigrationProviderErrorFrame = (
  detail: MigrationProviderError,
): string => frame(PROVIDER_ERROR_FRAME, parseMigrationProviderError(detail));

/** One complete frame, after Rehearsal's own failure or time-budget header, or nothing. */
const readFrame = <Value,>(
  output: string,
  prefix: string,
  parse: (value: unknown) => Value,
): Value | undefined => {
  try {
    if (Buffer.byteLength(output) > MAXIMUM_STDERR) return undefined;
    const lines = output.split(/\r?\n/u).map((line) => line.trim());
    const header = lines.findIndex((line) =>
      /^(?:Error:\s*)?The (?:confirmed candidate|baseline) (?:PostgreSQL|Supabase|MySQL|MariaDB) migration (?:failed \(|ran past its \d+-second budget )/u.test(
        line,
      ),
    );
    const frames = lines.flatMap((line, index) =>
      line.startsWith(prefix) ? [index] : [],
    );
    if (header < 0 || frames.length !== 1 || frames[0]! < header)
      return undefined;
    const line = lines[frames[0]!]!;
    const encoded = line.slice(prefix.length);
    if (encoded.length > 4096 || !/^[A-Za-z0-9_-]+$/u.test(encoded))
      return undefined;
    const bytes = Buffer.from(encoded, "base64url");
    if (bytes.length > 2048 || bytes.toString("base64url") !== encoded)
      return undefined;
    const value = parse(JSON.parse(bytes.toString("utf8")));
    return frame(prefix, value) === line ? value : undefined;
  } catch {
    return undefined;
  }
};

export const readMigrationLocationFrame = (
  output: string,
): MigrationFailureLocation | undefined =>
  readFrame(output, LOCATION_FRAME, parseMigrationFailureLocation);

export const readMigrationProviderErrorFrame = (
  output: string,
): MigrationProviderError | undefined =>
  readFrame(output, PROVIDER_ERROR_FRAME, parseMigrationProviderError);

/** Lines appended to a provider failure: the location, and the error detail only on request. */
export const migrationFailureFrames = ({
  location,
  providerError,
}: {
  location: MigrationFailureLocation | undefined;
  providerError: MigrationProviderError | undefined;
}): string[] => [
  ...(location ? [renderMigrationLocationFrame(location)] : []),
  ...(providerError ? [renderMigrationProviderErrorFrame(providerError)] : []),
];

/** "statement 1" or "line 12", as the provider reported it. */
export const describeMigrationFailurePoint = ({
  statement,
  line,
}: Readonly<{
  statement: number | null;
  line: number | null;
}>): string | null =>
  statement !== null
    ? `statement ${statement}`
    : line !== null
      ? `line ${line}`
      : null;
