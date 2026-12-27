import { describe, expect, it } from "vitest";
import {
  decodeMysqlRow,
  mysqlForeignKeyViolationsSql,
  mysqlForeignKeysSql,
  mysqlInsertStatements,
  mysqlSelectRowsSql,
  mysqlTablesSql,
  mysqlValueCodec,
  mysqlValueLiteral,
  parseMysqlForeignKeys,
  parseMysqlTables,
  quoteMysqlIdentifier,
} from "../../../../dist/src/targets/mysql/mysql_rows.mjs";

const column = (name, dataType, extra = {}) => ({
  name,
  dataType,
  columnType: dataType,
  nullable: true,
  generated: false,
  ...extra,
});
const orders = {
  name: "orders",
  primaryKey: ["id"],
  columns: [
    column("id", "bigint", { columnType: "bigint unsigned", nullable: false }),
    column("total", "decimal", { columnType: "decimal(12,2)" }),
    column("ratio", "double"),
    column("placed_at", "datetime", { columnType: "datetime(3)" }),
    column("receipt", "blob"),
    column("details", "json"),
    column("note", "varchar", { columnType: "varchar(200)" }),
    column("status", "enum", { columnType: "enum('open','paid')" }),
    column("total_cents", "bigint", { generated: true }),
  ],
};
const hex = (text) => Buffer.from(text, "utf8").toString("hex");

describe("MySQL row values", () => {
  it("picks a codec per type and refuses spatial and unknown types", () => {
    expect(mysqlValueCodec("t", column("a", "BIGINT"))).toBe("integer");
    expect(mysqlValueCodec("t", column("a", "year"))).toBe("integer");
    expect(mysqlValueCodec("t", column("a", "decimal"))).toBe("decimal");
    expect(mysqlValueCodec("t", column("a", "float"))).toBe("float");
    expect(mysqlValueCodec("t", column("a", "timestamp"))).toBe("temporal");
    expect(mysqlValueCodec("t", column("a", "bit"))).toBe("binary");
    expect(mysqlValueCodec("t", column("a", "set"))).toBe("text");
    expect(() => mysqlValueCodec("t", column("shape", "point"))).toThrow(
      "MySQL column t.shape is a spatial point column",
    );
    expect(() => mysqlValueCodec("t", column("v", "vector"))).toThrow(
      "has type vector, which Rehearsal does not carry",
    );
  });

  it("quotes identifiers and refuses malformed ones", () => {
    expect(quoteMysqlIdentifier("order")).toBe("`order`");
    expect(quoteMysqlIdentifier("a`b")).toBe("`a``b`");
    for (const name of ["", "x".repeat(65), "a\u0000b", "trailing "]) {
      expect(() => quoteMysqlIdentifier(name)).toThrow("malformed");
    }
  });

  it("reads stored columns as one JSON array per row in key order", () => {
    expect(mysqlSelectRowsSql(orders)).toBe(
      "SELECT JSON_ARRAY(CAST(`id` AS CHAR), CAST(`total` AS CHAR), `ratio`, CAST(`placed_at` AS CHAR), TO_BASE64(`receipt`), `details`, `note`, `status`) FROM `orders` ORDER BY `id`",
    );
    const keyless = {
      ...orders,
      primaryKey: [],
      columns: orders.columns.slice(0, 2),
    };
    expect(mysqlSelectRowsSql(keyless)).toMatch(/ORDER BY `id`, `total`$/u);
  });

  it("decodes a row and joins the base64 lines MySQL wraps", () => {
    const line = JSON.stringify([
      "18446744073709551615",
      "10.50",
      0.1,
      "2026-01-02 03:04:05.678",
      "QUJD\nREVG",
      { a: [1, null] },
      "hi\ttab",
      "paid",
    ]);
    expect(decodeMysqlRow(orders, line, 1)).toEqual({
      id: "18446744073709551615",
      total: "10.50",
      ratio: 0.1,
      placed_at: "2026-01-02 03:04:05.678",
      receipt: "QUJDREVG",
      details: { a: [1, null] },
      note: "hi\ttab",
      status: "paid",
    });
    expect(() => decodeMysqlRow(orders, "[1]", 7)).toThrow(
      "MySQL returned row 7 of orders in an unexpected form.",
    );
    expect(() => decodeMysqlRow(orders, "not json", 2)).toThrow("row 2");
  });

  it("writes literals that keep exact values and never depend on escaping", () => {
    const id = orders.columns[0];
    expect(mysqlValueLiteral("orders", id, "18446744073709551615", 1)).toBe(
      "18446744073709551615",
    );
    expect(mysqlValueLiteral("orders", id, 42, 1)).toBe("42");
    expect(mysqlValueLiteral("orders", id, true, 1)).toBe("1");
    expect(mysqlValueLiteral("orders", id, null, 1)).toBe("NULL");
    expect(mysqlValueLiteral("orders", orders.columns[1], "-0.05", 1)).toBe(
      "-0.05",
    );
    expect(mysqlValueLiteral("orders", orders.columns[2], 0.1, 1)).toBe(
      "0.1e0",
    );
    expect(mysqlValueLiteral("orders", orders.columns[2], 1e21, 1)).toBe(
      "1e+21",
    );
    expect(mysqlValueLiteral("orders", orders.columns[2], -0, 1)).toBe("-0e0");
    const quote = "O'Brien \\ `x`; DROP TABLE orders; --";
    expect(mysqlValueLiteral("orders", orders.columns[6], quote, 1)).toBe(
      `_utf8mb4 X'${hex(quote)}'`,
    );
    expect(mysqlValueLiteral("orders", orders.columns[4], "QUJD", 1)).toBe(
      "X'414243'",
    );
    expect(mysqlValueLiteral("orders", orders.columns[5], { a: "é" }, 1)).toBe(
      `CAST(_utf8mb4 X'${hex('{"a":"é"}')}' AS JSON)`,
    );
  });

  it("refuses values that do not fit the column, naming the column but not the value", () => {
    const cases = [
      [orders.columns[0], "12abc", "not an integer"],
      [orders.columns[0], 2 ** 60, "not an integer"],
      [orders.columns[1], "1e5", "not an exact decimal"],
      [orders.columns[2], Number.NaN, "not a finite number"],
      [orders.columns[3], 20260102, "not a string"],
      [orders.columns[4], "QUJ", "not base64"],
      [orders.columns[6], { secret: "value" }, "not a string"],
    ];
    for (const [target, value, what] of cases) {
      let message = "";
      try {
        mysqlValueLiteral("orders", target, value, 3);
      } catch (error) {
        message = error.message;
      }
      expect(message).toBe(
        `Record 3 for MySQL table orders has a value that is ${what} in column ${target.name}.`,
      );
      expect(message).not.toContain("secret");
    }
  });

  it("builds bounded INSERT statements with defaults for missing columns", () => {
    const table = {
      ...orders,
      columns: [orders.columns[0], orders.columns[6], orders.columns[8]],
    };
    const rows = [{ id: 1, note: "a" }, { id: 2 }, { id: 3, note: "c" }];
    expect(mysqlInsertStatements({ table, rows })).toEqual([
      `INSERT INTO \`orders\` (\`id\`, \`note\`) VALUES (1, _utf8mb4 X'61'), (2, DEFAULT), (3, _utf8mb4 X'63')`,
    ]);
    const split = mysqlInsertStatements({ table, rows, maxStatementBytes: 70 });
    expect(split).toHaveLength(3);
    expect(split.every((statement) => Buffer.byteLength(statement) <= 70)).toBe(
      true,
    );
    expect(() =>
      mysqlInsertStatements({
        table,
        rows: [{ id: 1, note: "x".repeat(80) }],
        maxStatementBytes: 70,
      }),
    ).toThrow(
      "Record 1 for MySQL table orders is larger than one statement allows.",
    );
    expect(() =>
      mysqlInsertStatements({
        table,
        rows: [{ id: 1 }, { id: 2, missing: 1 }],
        firstRowNumber: 10,
      }),
    ).toThrow("Record 11 for MySQL table orders names column missing");
    expect(() =>
      mysqlInsertStatements({ table, rows: [{ id: 1, total_cents: 5 }] }),
    ).toThrow("sets generated column total_cents; the server computes it.");
    expect(mysqlInsertStatements({ table, rows: [] })).toEqual([]);
  });

  it("lists foreign keys from information_schema and checks each one", () => {
    const sql = mysqlForeignKeysSql("app");
    expect(sql).toContain("FROM information_schema.KEY_COLUMN_USAGE");
    expect(sql).toContain(`TABLE_SCHEMA = _utf8mb4 X'${hex("app")}'`);
    expect(sql).toContain("REFERENCED_TABLE_NAME IS NOT NULL");
    const keys = parseMysqlForeignKeys(
      JSON.stringify([
        {
          name: "line_order",
          table: "lines",
          columns: ["order_id", "shop_id"],
          referencedTable: "orders",
          referencedColumns: ["id", "shop_id"],
        },
      ]),
    );
    expect(mysqlForeignKeyViolationsSql(keys[0])).toBe(
      "SELECT COUNT(*) FROM `lines` AS c WHERE c.`order_id` IS NOT NULL AND c.`shop_id` IS NOT NULL AND NOT EXISTS (SELECT 1 FROM `orders` AS p WHERE p.`id` = c.`order_id` AND p.`shop_id` = c.`shop_id`)",
    );
    for (const text of [
      "{}",
      "nope",
      JSON.stringify([
        {
          name: "k",
          table: "a",
          columns: ["x"],
          referencedTable: "b",
          referencedColumns: [],
        },
      ]),
      JSON.stringify([
        {
          name: "k",
          table: "a",
          columns: ["x", "y"],
          referencedTable: "b",
          referencedColumns: ["x"],
        },
      ]),
    ]) {
      expect(() => parseMysqlForeignKeys(text)).toThrow(
        "MySQL described its foreign keys in an unexpected form.",
      );
    }
    expect(parseMysqlForeignKeys("[]")).toEqual([]);
  });

  it("describes base tables with their columns and primary key order", () => {
    const sql = mysqlTablesSql("app");
    expect(sql).toContain("t.TABLE_TYPE = 'BASE TABLE'");
    expect(sql).toContain("k.CONSTRAINT_NAME = 'PRIMARY'");
    expect(sql).toMatch(/ORDER BY c\.TABLE_NAME, c\.ORDINAL_POSITION$/u);
    const line = (table, name, key, extra = {}) =>
      JSON.stringify({
        table,
        name,
        dataType: "INT",
        columnType: "int",
        nullable: 0,
        generated: false,
        key,
        ...extra,
      });
    expect(
      parseMysqlTables([
        line("lines", "shop_id", 2),
        line("lines", "order_id", 1),
        line("lines", "note", null, {
          nullable: 1,
          dataType: "text",
          columnType: "text",
        }),
        line("lines", "twice", null, { generated: true }),
        line("logs", "message", null, { nullable: true }),
        "",
      ]),
    ).toEqual([
      {
        name: "lines",
        primaryKey: ["order_id", "shop_id"],
        columns: [
          {
            name: "shop_id",
            dataType: "int",
            columnType: "int",
            nullable: false,
            generated: false,
          },
          {
            name: "order_id",
            dataType: "int",
            columnType: "int",
            nullable: false,
            generated: false,
          },
          {
            name: "note",
            dataType: "text",
            columnType: "text",
            nullable: true,
            generated: false,
          },
          {
            name: "twice",
            dataType: "int",
            columnType: "int",
            nullable: false,
            generated: true,
          },
        ],
      },
      {
        name: "logs",
        primaryKey: [],
        columns: [
          {
            name: "message",
            dataType: "int",
            columnType: "int",
            nullable: true,
            generated: false,
          },
        ],
      },
    ]);
    for (const bad of [
      "nope",
      "null",
      JSON.stringify({ table: "a" }),
      line("a", "b", "1"),
    ]) {
      expect(() => parseMysqlTables([bad])).toThrow(
        "MySQL described its tables in an unexpected form.",
      );
    }
  });
});
