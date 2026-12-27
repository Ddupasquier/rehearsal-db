import { describe, expect, it } from "vitest";
import {
  checkMysqlRestorePlan,
  mysqlCreateTriggersSql,
  mysqlRestoreSql,
  parseMysqlTriggers,
  restoreMysqlBaseline,
} from "../../../../dist/src/targets/mysql/mysql_restore.mjs";
import { normalizeRehearsalError } from "../../../../dist/src/shared/diagnostics.mjs";

const column = (name, dataType = "int", extra = {}) => ({
  name,
  dataType,
  columnType: dataType,
  nullable: true,
  generated: false,
  ...extra,
});
const users = {
  name: "users",
  columns: [
    column("id", "bigint"),
    column("email", "varchar"),
    column("upper_email", "varchar", { generated: true }),
  ],
  primaryKey: ["id"],
};
const orders = {
  name: "orders",
  columns: [column("id"), column("user_id", "bigint")],
  primaryKey: ["id"],
};
const history = {
  name: "_rehearsal_mysql_history",
  columns: [column("filename", "varchar")],
  primaryKey: ["filename"],
};
const schema = [history, orders, users];
const plan = (overrides = {}) => ({
  ownTables: ["_rehearsal_mysql_history"],
  tables: [
    { name: "users", columns: ["id", "email"], rows: 2, autoIncrement: "10" },
    { name: "orders", columns: ["id", "user_id"], rows: 1 },
  ],
  ...overrides,
});
const lines = async function* (...records) {
  for (const record of records)
    yield typeof record === "string" ? record : JSON.stringify(record);
};
const collect = async (iterable) => {
  const chunks = [];
  for await (const chunk of iterable) chunks.push(chunk);
  return chunks;
};
const trigger = (overrides = {}) => ({
  name: "users_audit",
  table: "users",
  timing: "AFTER",
  event: "INSERT",
  order: 1,
  statement: "BEGIN INSERT INTO audit VALUES (NEW.id); SET @n = 1; END",
  sqlMode: "STRICT_TRANS_TABLES",
  definer: "root@localhost",
  ...overrides,
});

describe("MySQL restore plan", () => {
  it("accepts a plan that covers every replayed table except the target's own", () => {
    const checked = checkMysqlRestorePlan({ schema, plan: plan() });
    expect([...checked.keys()]).toEqual(["users", "orders"]);
    expect(checked.get("users").table).toBe(users);
  });

  it("refuses a plan that misses, invents, repeats or misdescribes a table or column", () => {
    const cases = [
      [plan({ tables: plan().tables.slice(0, 1) }), "doesn't cover; refresh"],
      [
        plan({
          tables: [...plan().tables, { name: "ghost", columns: [], rows: 0 }],
        }),
        "don't create",
      ],
      [plan({ tables: [...plan().tables, plan().tables[0]] }), "twice"],
      [
        plan({
          tables: [
            { name: "users", columns: ["id", "phone"], rows: 2 },
            plan().tables[1],
          ],
        }),
        "doesn't have",
      ],
      [
        plan({
          tables: [
            { name: "users", columns: ["upper_email"], rows: 2 },
            plan().tables[1],
          ],
        }),
        "generated column",
      ],
      [
        plan({
          tables: [{ name: "users", columns: [], rows: -1 }, plan().tables[1]],
        }),
        "row count",
      ],
      [
        plan({
          tables: [
            { name: "users", columns: [], rows: 1, autoIncrement: "0" },
            plan().tables[1],
          ],
        }),
        "AUTO_INCREMENT",
      ],
      [
        plan({
          tables: [
            ...plan().tables,
            { name: "_rehearsal_mysql_history", columns: [], rows: 0 },
          ],
        }),
        "Rehearsal owns",
      ],
    ];
    for (const [candidate, message] of cases)
      expect(() => checkMysqlRestorePlan({ schema, plan: candidate })).toThrow(
        message,
      );
  });
});

describe("MySQL triggers", () => {
  it("parses triggers into recreation order and refuses an unexpected shape", () => {
    const later = trigger({ name: "b", order: 2 });
    const earlier = trigger({ name: "a", order: 1 });
    expect(
      parseMysqlTriggers(JSON.stringify([later, earlier])).map((t) => t.name),
    ).toEqual(["a", "b"]);
    for (const text of [
      "nope",
      "{}",
      JSON.stringify([{ ...earlier, timing: "INSTEAD OF" }]),
      JSON.stringify([{ ...earlier, order: "1" }]),
    ])
      expect(() => parseMysqlTriggers(text)).toThrow("unexpected form");
  });

  it("recreates each trigger under its own sql_mode with a delimiter its body lacks", () => {
    const body = trigger({
      statement: "BEGIN SET @x = '$$rehearsal_0$$'; END",
    });
    const sql = mysqlCreateTriggersSql([body]);
    expect(sql).toContain("DELIMITER $$rehearsal_1$$\n");
    expect(sql).toContain(
      `SET SESSION sql_mode = _utf8mb4 X'${Buffer.from("STRICT_TRANS_TABLES").toString("hex")}'$$rehearsal_1$$`,
    );
    expect(sql).toContain(
      "CREATE TRIGGER `users_audit` AFTER INSERT ON `users` FOR EACH ROW BEGIN SET @x",
    );
    expect(
      sql.endsWith(
        "DELIMITER ;\nSET SESSION sql_mode = @rehearsal_sql_mode;\n",
      ),
    ).toBe(true);
    expect(mysqlCreateTriggersSql([])).toBe("");
  });
});

describe("MySQL restore SQL", () => {
  const tables = checkMysqlRestorePlan({ schema, plan: plan() });
  const records = [
    { table: "users", row: { id: "1", email: "a@example.test" } },
    { table: "orders", row: { id: 1, user_id: "2" } },
    { table: "users", row: { id: "2", email: "b@example.test" } },
  ];

  it("drops triggers, loads in batches with foreign-key checks off, restores counters and recreates triggers", async () => {
    const chunks = await collect(
      mysqlRestoreSql({
        tables,
        triggers: [trigger()],
        records: lines(...records),
        batchRows: 1,
      }),
    );
    expect(chunks[0]).toBe("SET SESSION FOREIGN_KEY_CHECKS = 0;\n");
    expect(chunks[1]).toBe("DROP TRIGGER `users_audit`;\n");
    const inserts = chunks.filter((chunk) => chunk.startsWith("INSERT"));
    expect(inserts).toHaveLength(3);
    expect(inserts[0]).toMatch(
      /^INSERT INTO `users` \(`id`, `email`\) VALUES \(1, /u,
    );
    expect(chunks.join("")).not.toContain("UNIQUE_CHECKS");
    const tail = chunks.slice(-3);
    expect(tail[0]).toBe("SET SESSION FOREIGN_KEY_CHECKS = 1;\n");
    expect(tail[1]).toBe("ALTER TABLE `users` AUTO_INCREMENT = 10;\n");
    expect(tail[2]).toContain("CREATE TRIGGER `users_audit`");
  });

  it("batches rows per table and keeps one statement per batch", async () => {
    const chunks = await collect(
      mysqlRestoreSql({ tables, triggers: [], records: lines(...records) }),
    );
    expect(
      chunks.filter((chunk) => chunk.startsWith("INSERT INTO `users`")),
    ).toHaveLength(1);
    expect(
      chunks.filter((chunk) => chunk.startsWith("INSERT INTO `orders`")),
    ).toHaveLength(1);
  });

  it("refuses records that are malformed, foreign, uncarried or miscounted, naming no values", async () => {
    const cases = [
      [["{"], "record 1 is not valid JSON"],
      [[""], "record 1 is empty"],
      [[{ table: "users", row: [] }], "invalid shape"],
      [[{ schema: "app", table: "users", row: {} }], "invalid shape"],
      [[{ table: "ghost", row: {} }], "doesn't carry"],
      [
        [{ table: "users", row: { id: "1", phone: "555-0100" } }],
        "sets users.phone",
      ],
      [
        [...records, { table: "orders", row: { id: 2 } }],
        "more records for orders",
      ],
      [records.slice(0, 2), "fewer records for users"],
    ];
    for (const [input, message] of cases) {
      const failure = collect(
        mysqlRestoreSql({ tables, triggers: [], records: lines(...input) }),
      );
      await expect(failure).rejects.toThrow(message);
      await failure.catch((error) =>
        expect(error.message).not.toMatch(/555-0100|example\.test/u),
      );
    }
  });
});

describe("MySQL baseline restore", () => {
  const describe_ = (overrides = {}) => {
    const executed = [];
    const answers = {
      tables: schema.flatMap((table) =>
        table.columns.map((c) =>
          JSON.stringify({
            table: table.name,
            name: c.name,
            dataType: c.dataType,
            columnType: c.columnType,
            nullable: true,
            generated: c.generated,
            key: table.primaryKey.includes(c.name) ? 1 : null,
          }),
        ),
      ),
      keys: JSON.stringify([
        {
          name: "orders_user",
          table: "orders",
          columns: ["user_id"],
          referencedTable: "users",
          referencedColumns: ["id"],
        },
      ]),
      triggers: [JSON.stringify([trigger()])],
      counts: ["orders\t1", "users\t2"],
      violations: "0",
      ...overrides,
    };
    let triggerReads = 0;
    const query = async (sql) => {
      executed.push(sql);
      if (sql.includes("information_schema.COLUMNS")) return answers.tables;
      if (sql.includes("KEY_COLUMN_USAGE")) return [answers.keys];
      if (sql.includes("information_schema.TRIGGERS")) {
        const answer =
          answers.triggers[Math.min(triggerReads, answers.triggers.length - 1)];
        triggerReads += 1;
        return [answer];
      }
      if (sql.includes("UNION ALL")) return answers.counts;
      if (sql.includes("NOT EXISTS")) return [answers.violations];
      throw new Error(`unexpected ${sql}`);
    };
    const streamed = [];
    const stream = async (sql) => {
      for await (const chunk of sql) streamed.push(chunk);
    };
    return { query, stream, executed, streamed };
  };
  const records = () =>
    lines(
      { table: "users", row: { id: "1", email: "a@example.test" } },
      { table: "users", row: { id: "2", email: "b@example.test" } },
      { table: "orders", row: { id: 1, user_id: "2" } },
    );

  it("loads the records in one session and proves counts, keys and triggers", async () => {
    const client = describe_();
    await expect(
      restoreMysqlBaseline({
        database: "app",
        plan: plan(),
        records: records(),
        ...client,
      }),
    ).resolves.toEqual({ tables: 2, rows: 3 });
    expect(client.streamed.join("")).toContain("DROP TRIGGER `users_audit`");
  });

  it("refuses a restore whose counts, keys or triggers differ afterwards", async () => {
    for (const [overrides, message] of [
      [{ counts: ["orders\t1", "users\t1"] }, "different number of rows"],
      [{ violations: "1" }, "break foreign key orders_user"],
      [
        {
          triggers: [
            JSON.stringify([trigger()]),
            JSON.stringify([trigger({ statement: "BEGIN END" })]),
          ],
        },
        "Triggers differ after restore",
      ],
    ]) {
      const client = describe_(overrides);
      await expect(
        restoreMysqlBaseline({
          database: "app",
          plan: plan(),
          records: records(),
          ...client,
        }),
      ).rejects.toThrow(message);
    }
  });

  it("reports rows that break a foreign key as a baseline problem", async () => {
    const error = await restoreMysqlBaseline({
      database: "app",
      plan: plan(),
      records: records(),
      ...describe_({ violations: "1" }),
    }).catch((caught) => caught);
    expect(normalizeRehearsalError(error).category).toBe("baseline_invalid");
  });
});
