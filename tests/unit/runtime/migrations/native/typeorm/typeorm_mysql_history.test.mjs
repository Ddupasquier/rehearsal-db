import { describe, expect, it } from "vitest";
import { normalizeTypeormMigrationLedger } from "../../../../../../dist/src/runtime/migrations/native/typeorm/typeorm_history.mjs";
import {
  TYPEORM_MYSQL_LEDGER_SQL,
  TYPEORM_MYSQL_LEDGER_TABLES,
  parseTypeormMysqlLedgerOutput,
} from "../../../../../../dist/src/runtime/migrations/native/typeorm/typeorm_mysql_history.mjs";

const REFUSAL =
  "TypeORM's ledger on the sandbox printed something other than its rows; the output is withheld.";
const hex = (name) => Buffer.from(name).toString("hex").toUpperCase();
/** One line as the engine's client prints it. */
const line = (id, timestamp, name) => `${id}\t${timestamp}\t${hex(name)}\n`;
const first = line(1, "1700000000000", "Initial1700000000000");

describe("TypeORM's ledger on MySQL and MariaDB", () => {
  it("asks for the rows in ledger order under a mode of its own", () => {
    expect(TYPEORM_MYSQL_LEDGER_SQL).toBe(
      [
        "SET SESSION sql_mode = '';",
        "SELECT `id`, CAST(`timestamp` AS CHAR), HEX(`name`) FROM `migrations` ORDER BY `id` LIMIT 10001;",
      ].join("\n"),
    );
    expect(TYPEORM_MYSQL_LEDGER_TABLES).toEqual(["migrations"]);
    expect(Object.isFrozen(TYPEORM_MYSQL_LEDGER_TABLES)).toBe(true);
  });

  it("reads each printed row exactly, with the name as the bytes TypeORM stored", () => {
    expect(parseTypeormMysqlLedgerOutput("")).toEqual([]);
    expect(
      parseTypeormMysqlLedgerOutput(
        first + line(2147483647, "9999999999999", "Añadir\tIsbn9999999999999"),
      ),
    ).toEqual([
      { id: 1, timestamp: "1700000000000", name: "Initial1700000000000" },
      {
        id: 2147483647,
        timestamp: "9999999999999",
        name: "Añadir\tIsbn9999999999999",
      },
    ]);
  });

  it("hands its rows to the checks every TypeORM ledger takes", () => {
    const rows = parseTypeormMysqlLedgerOutput(
      first + line(3, "1700000001000", "AddIndex1700000001000"),
    );
    expect(normalizeTypeormMigrationLedger(rows)).toEqual(rows);
    // A row is read as printed; whether it is a ledger is decided there.
    for (const printed of [
      line(3, "1700000001000", "AddIndex1700000001000") + first,
      first + line(2, "1700000000000", "Other1700000000000"),
      first + line(2, "1700000001000", "Initial1700000000000"),
      line(1, "1700000000000", "Initial1700000000001"),
      line(1, "1700000000000", "Añadir1700000000000"),
      line(1, "17", "Initial1700000000000"),
    ])
      expect(() =>
        normalizeTypeormMigrationLedger(parseTypeormMysqlLedgerOutput(printed)),
      ).toThrow(
        "TypeORM native history or compiled migration files are unavailable, unsafe or divergent",
      );
  });

  it("takes a ledger at its limits and refuses one row more", () => {
    const longest = `${"a".repeat(242)}1700000000000`;
    expect(
      parseTypeormMysqlLedgerOutput(line(1, "1700000000000", longest))[0].name,
    ).toHaveLength(255);
    expect(() =>
      parseTypeormMysqlLedgerOutput(line(1, "1700000000000", `a${longest}`)),
    ).toThrow(REFUSAL);
    const rows = (count) =>
      Array.from({ length: count }, (_, index) =>
        line(index + 1, "1700000000000", "Initial1700000000000"),
      ).join("");
    expect(parseTypeormMysqlLedgerOutput(rows(10_000))).toHaveLength(10_000);
    expect(() => parseTypeormMysqlLedgerOutput(rows(10_001))).toThrow(REFUSAL);
  });

  it.each([
    ["no final newline", first.slice(0, -1)],
    ["a blank line", `${first}\n`],
    ["only a newline", "\n"],
    ["Windows line ends", first.replace("\n", "\r\n")],
    [
      "a column header",
      `id\tCAST(\`timestamp\` AS CHAR)\tHEX(\`name\`)\n${first}`,
    ],
    [
      "a client warning before the rows",
      `mysql: [Warning] Using a password on the command line interface can be insecure.\n${first}`,
    ],
    ["an error after the rows", `${first}ERROR 1146 (42S02) at line 2\n`],
    ["a fourth field", first.replace("\n", "\textra\n")],
    ["two fields", `1\t${hex("Initial1700000000000")}\n`],
    ["spaces for tabs", first.replaceAll("\t", " ")],
    ["a name in lower-case hex", first.toLowerCase()],
    [
      "half a byte of name",
      `1\t1700000000000\t${hex("Initial1700000000000")}A\n`,
    ],
    ["a name that is not hex", "1\t1700000000000\tInitial1700000000000\n"],
    ["an empty name", "1\t1700000000000\t\n"],
    ["a name that is not UTF-8", "1\t1700000000000\tFFFE\n"],
    ["id zero", line(0, "1700000000000", "Initial1700000000000")],
    [
      "an id with a leading zero",
      line("01", "1700000000000", "Initial1700000000000"),
    ],
    ["a negative id", line(-1, "1700000000000", "Initial1700000000000")],
    [
      "an id of eleven digits",
      line("12345678901", "1700000000000", "Initial1700000000000"),
    ],
    [
      "an id that is NULL",
      line("NULL", "1700000000000", "Initial1700000000000"),
    ],
    ["timestamp zero", line(1, "0", "Initial1700000000000")],
    [
      "a timestamp with a leading zero",
      line(1, "0700000000000", "Initial0700000000000"),
    ],
    ["a negative timestamp", line(1, "-1700000000000", "Initial1700000000000")],
    [
      "a timestamp of fourteen digits",
      line(1, "17000000000000", "Initial1700000000000"),
    ],
    [
      "a timestamp with a fraction",
      line(1, "1700000000000.0", "Initial1700000000000"),
    ],
    ["a timestamp that is NULL", line(1, "NULL", "Initial1700000000000")],
    ["a name that is NULL", "1\t1700000000000\tNULL\n"],
  ])("refuses %s without repeating what was printed", (_name, output) => {
    let refusal;
    try {
      parseTypeormMysqlLedgerOutput(output);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(Error);
    expect(refusal.message).toBe(REFUSAL);
  });

  it.each([undefined, null, 7, ["1"], Buffer.from(first)])(
    "refuses %j, which is not what a client prints",
    (output) => {
      expect(() => parseTypeormMysqlLedgerOutput(output)).toThrow(REFUSAL);
    },
  );
});
