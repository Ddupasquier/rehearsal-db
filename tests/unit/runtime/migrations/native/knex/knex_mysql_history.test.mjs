import { describe, expect, it } from "vitest";
import { normalizeKnexMigrationLedger } from "../../../../../../dist/src/runtime/migrations/native/knex/knex_history.mjs";
import {
  KNEX_MYSQL_LEDGER_SQL,
  KNEX_MYSQL_LEDGER_TABLES,
  parseKnexMysqlLedgerOutput,
} from "../../../../../../dist/src/runtime/migrations/native/knex/knex_mysql_history.mjs";

const REFUSAL =
  "Knex's ledger on the sandbox printed something other than its rows; the output is withheld.";
const hex = (name) => Buffer.from(name).toString("hex").toUpperCase();
const TIME = "2026-01-01 00:00:00+00";
/** One line as the engine's client prints it. */
const line = (id, name, batch, time = TIME) =>
  `${id}\t${hex(name)}\t${batch}\t${time}\n`;
const first = line(1, "001_first.cjs", 1);

describe("Knex's ledger on MySQL and MariaDB", () => {
  it("asks for the rows in ledger order under a mode and time zone of its own", () => {
    expect(KNEX_MYSQL_LEDGER_SQL).toBe(
      [
        "SET SESSION sql_mode = '';",
        "SET SESSION time_zone = '+00:00';",
        "SELECT `id`, HEX(`name`), `batch`, DATE_FORMAT(`migration_time`, '%Y-%m-%d %H:%i:%s+00') FROM `knex_migrations` ORDER BY `id` LIMIT 10001;",
      ].join("\n"),
    );
    expect(KNEX_MYSQL_LEDGER_TABLES).toEqual([
      "knex_migrations",
      "knex_migrations_lock",
    ]);
    expect(Object.isFrozen(KNEX_MYSQL_LEDGER_TABLES)).toBe(true);
  });

  it("reads each printed row exactly, with the name as the bytes Knex stored", () => {
    expect(parseKnexMysqlLedgerOutput("")).toEqual([]);
    expect(
      parseKnexMysqlLedgerOutput(
        first +
          line(
            2147483647,
            "20260102000000_añadir\tisbn.cjs",
            12,
            "2026-10-26 12:00:01+00",
          ),
      ),
    ).toEqual([
      { id: 1, name: "001_first.cjs", batch: 1, migration_time: TIME },
      {
        id: 2147483647,
        name: "20260102000000_añadir\tisbn.cjs",
        batch: 12,
        migration_time: "2026-10-26 12:00:01+00",
      },
    ]);
  });

  it("hands its rows to the checks every Knex ledger takes", () => {
    const rows = parseKnexMysqlLedgerOutput(
      first + line(3, "002_second.cjs", 2),
    );
    expect(normalizeKnexMigrationLedger(rows)).toEqual(rows);
    // A row is read as printed; whether it is a ledger is decided there.
    for (const printed of [
      line(3, "002_second.cjs", 2) + first,
      first + line(2, "001_first.cjs", 1),
      line(1, "001_first.cjs", 1, "0000-00-00 00:00:00+00"),
      line(1, "20260102000000_añadir.cjs", 1),
      line(1, "../001_first.cjs", 1),
    ])
      expect(() =>
        normalizeKnexMigrationLedger(parseKnexMysqlLedgerOutput(printed)),
      ).toThrow();
  });

  it("takes a ledger at its limits and refuses one row more", () => {
    const longest = `${"a".repeat(251)}.cjs`;
    expect(
      parseKnexMysqlLedgerOutput(line(1, longest, 1))[0].name,
    ).toHaveLength(255);
    expect(() => parseKnexMysqlLedgerOutput(line(1, `a${longest}`, 1))).toThrow(
      REFUSAL,
    );
    const rows = (count) =>
      Array.from({ length: count }, (_, index) =>
        line(index + 1, "001_first.cjs", 1),
      ).join("");
    expect(parseKnexMysqlLedgerOutput(rows(10_000))).toHaveLength(10_000);
    expect(() => parseKnexMysqlLedgerOutput(rows(10_001))).toThrow(REFUSAL);
  });

  it.each([
    ["no final newline", first.slice(0, -1)],
    ["a blank line", `${first}\n`],
    ["only a newline", "\n"],
    ["Windows line ends", first.replace("\n", "\r\n")],
    ["a column header", `id\tHEX(\`name\`)\tbatch\tmigration_time\n${first}`],
    [
      "a client warning before the rows",
      `mysql: [Warning] Using a password on the command line interface can be insecure.\n${first}`,
    ],
    ["an error after the rows", `${first}ERROR 1146 (42S02) at line 3\n`],
    ["a fifth field", first.replace("\n", "\textra\n")],
    ["three fields", `1\t${hex("001_first.cjs")}\t1\n`],
    ["spaces for tabs", first.replaceAll("\t", " ")],
    ["a name in lower-case hex", first.toLowerCase()],
    ["half a byte of name", `1\t${hex("001_first.cjs")}A\t1\t${TIME}\n`],
    ["a name that is not hex", `1\t001_first.cjs\t1\t${TIME}\n`],
    ["an empty name", `1\t\t1\t${TIME}\n`],
    ["a name that is not UTF-8", `1\tFFFE\t1\t${TIME}\n`],
    ["id zero", line(0, "001_first.cjs", 1)],
    ["an id with a leading zero", line("01", "001_first.cjs", 1)],
    ["a negative id", line(-1, "001_first.cjs", 1)],
    ["an id of eleven digits", line("12345678901", "001_first.cjs", 1)],
    ["an id that is NULL", line("NULL", "001_first.cjs", 1)],
    ["batch zero", line(1, "001_first.cjs", 0)],
    ["a batch that is NULL", line(1, "001_first.cjs", "NULL")],
    ["a time that is NULL", line(1, "001_first.cjs", 1, "NULL")],
    [
      "a time without its zone",
      line(1, "001_first.cjs", 1, "2026-01-01 00:00:00"),
    ],
    [
      "a time in another zone",
      line(1, "001_first.cjs", 1, "2026-01-01 00:00:00+01"),
    ],
    [
      "a time with fractions",
      line(1, "001_first.cjs", 1, "2026-01-01 00:00:00.000+00"),
    ],
    ["an ISO time", line(1, "001_first.cjs", 1, "2026-01-01T00:00:00+00")],
  ])("refuses %s without repeating what was printed", (_name, output) => {
    let refusal;
    try {
      parseKnexMysqlLedgerOutput(output);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(Error);
    expect(refusal.message).toBe(REFUSAL);
  });

  it.each([undefined, null, 7, ["1"], Buffer.from(first)])(
    "refuses %j, which is not what a client prints",
    (output) => {
      expect(() => parseKnexMysqlLedgerOutput(output)).toThrow(REFUSAL);
    },
  );
});
