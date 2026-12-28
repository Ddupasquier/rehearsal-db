import { expect, it } from "vitest";
import {
  createMysqlCommandGate,
  parseMysqlGreeting,
  validateMysqlHandshakeResponse,
} from "../../../../../../dist/src/runtime/migrations/native/knex/knex_mysql_protocol.mjs";

const role = "rehearsal_knex_0123456789abcdef";
const expected = { engine: "mysql", user: role, database: "app" };
const mariadb = { ...expected, engine: "mariadb" };
const engines = {
  mysql: {
    version: "8.4.13",
    plugin: "caching_sha2_password",
    scramble: 32,
    serverCapabilities: 0xdfffffff,
    // What mysql2 3.25.0 sends once local file transfer is switched off.
    clientCapabilities: 0x18baf34f,
    extended: 0,
  },
  mariadb: {
    version: "11.8.10-MariaDB-ubu2404",
    plugin: "mysql_native_password",
    scramble: 20,
    serverCapabilities: 0x81fffffe,
    clientCapabilities: 0x00baf34e,
    extended: 0x8,
  },
};
const packet = (sequence, body) => {
  const bytes = Buffer.alloc(4 + body.length);
  bytes.writeUIntLE(body.length, 0, 3);
  bytes[3] = sequence;
  body.copy(bytes, 4);
  return bytes;
};
const greeting = ({
  engine = "mysql",
  protocol = 10,
  version = engines[engine].version,
  threadId = 42,
  capabilities = engines[engine].serverCapabilities,
  scramble = 21,
  plugin = engines[engine].plugin,
  sequence = 0,
  trailing = "",
} = {}) => {
  const fixed = Buffer.alloc(44);
  fixed.writeUInt32LE(threadId, 0);
  fixed.fill(0x41, 4, 12);
  fixed.writeUInt16LE(capabilities & 0xffff, 13);
  fixed[15] = 255;
  fixed.writeUInt16LE(2, 16);
  fixed.writeUInt16LE(capabilities >>> 16, 18);
  fixed[20] = scramble;
  fixed.fill(0x42, 31, 43);
  return packet(
    sequence,
    Buffer.concat([
      Buffer.from([protocol]),
      Buffer.from(`${version}\0`, "latin1"),
      fixed,
      Buffer.from(`${plugin}\0${trailing}`, "latin1"),
    ]),
  );
};
const attributes = (values) =>
  Buffer.concat(
    Object.entries(values).flatMap(([key, value]) => [
      Buffer.from([key.length]),
      Buffer.from(key, "latin1"),
      Buffer.from([value.length]),
      Buffer.from(value, "latin1"),
    ]),
  );
const response = ({
  engine = "mysql",
  capabilities = engines[engine].clientCapabilities,
  charset = 224,
  filler = Buffer.alloc(19),
  extended = engines[engine].extended,
  user = role,
  scramble = engines[engine].scramble,
  database = "app",
  plugin = engines[engine].plugin,
  values = {
    _client_name: "Node-MySQL-2",
    _client_version: "3.25.0",
    program_name: "rehearsal-knex-worker",
  },
  attributeBytes = attributes(values),
  attributeLength = attributeBytes.length,
  sequence = 1,
  trailing = Buffer.alloc(0),
} = {}) => {
  const head = Buffer.alloc(13);
  head.writeUInt32LE(capabilities >>> 0, 0);
  head[8] = charset;
  const extra = Buffer.alloc(4);
  extra.writeUInt32LE(extended, 0);
  return packet(
    sequence,
    Buffer.concat([
      head.subarray(0, 9),
      filler,
      extra,
      Buffer.from(`${user}\0`),
      Buffer.from([scramble]),
      Buffer.alloc(scramble, 0x5a),
      Buffer.from(`${database}\0${plugin}\0`),
      ...(capabilities & 0x100000
        ? [Buffer.from([attributeLength]), attributeBytes]
        : []),
      trailing,
    ]),
  );
};

it("accepts the pinned driver's handshake response on MySQL and MariaDB", () => {
  expect(() =>
    validateMysqlHandshakeResponse(response(), expected),
  ).not.toThrow();
  expect(() =>
    validateMysqlHandshakeResponse(response({ engine: "mariadb" }), mariadb),
  ).not.toThrow();
  // A driver that sends no attributes, or an older utf8mb4 collation.
  expect(() =>
    validateMysqlHandshakeResponse(
      response({ capabilities: 0x18baf34f & ~0x100000, charset: 45 }),
      expected,
    ),
  ).not.toThrow();
  expect(() =>
    validateMysqlHandshakeResponse(
      response({
        engine: "mariadb",
        extended: 0,
        values: { program_name: "rehearsal-typeorm-worker" },
      }),
      { ...mariadb, applicationName: "rehearsal-typeorm-worker" },
    ),
  ).not.toThrow();
});

it.each([
  ["another account", { user: "root" }],
  ["an account that only starts with the worker's", { user: `${role}x` }],
  ["another database", { database: "mysql" }],
  ["cleartext authentication", { plugin: "mysql_clear_password" }],
  ["the other engine's authentication", { plugin: "mysql_native_password" }],
  ["a scramble of another size", { scramble: 20 }],
  ["TLS", { capabilities: 0x18baf34f | 0x800 }],
  ["compression", { capabilities: 0x18baf34f | 0x20 }],
  ["zstd compression", { capabilities: 0x18baf34f | 0x4000000 }],
  ["local file transfer", { capabilities: 0x18baf34f | 0x80 }],
  ["multiple statements", { capabilities: 0x18baf34f | 0x10000 }],
  ["no default database", { capabilities: 0x18baf34f & ~0x8 }],
  ["pre-4.1 authentication", { capabilities: 0x18baf34f & ~0x8000 }],
  ["a character set other than utf8mb4", { charset: 8 }],
  ["bytes in the reserved filler", { filler: Buffer.alloc(19, 1) }],
  ["MariaDB capabilities on MySQL", { extended: 0x8 }],
  ["another sequence number", { sequence: 2 }],
  ["bytes after the last field", { trailing: Buffer.from([0]) }],
  ["an attribute outside the list", { values: { _pid: "1" } }],
  [
    "another worker's name",
    { values: { program_name: "rehearsal-typeorm-worker" } },
  ],
  ["control bytes in an attribute", { values: { _client_name: "a\nb" } }],
  [
    "an attribute list shorter than it says",
    {
      attributeLength: attributes({ _client_name: "x" }).length + 1,
      values: { _client_name: "x" },
    },
  ],
  ["an attribute list in the long length encoding", { attributeLength: 252 }],
])("refuses %s before forwarding", (_name, change) => {
  expect(() =>
    validateMysqlHandshakeResponse(response(change), expected),
  ).toThrow(/refused/);
});

it("refuses a repeated attribute, MariaDB bits it does not know and a TLS request", () => {
  const repeated = Buffer.concat([
    attributes({ program_name: "rehearsal-knex-worker" }),
    attributes({ program_name: "rehearsal-knex-worker" }),
  ]);
  expect(() =>
    validateMysqlHandshakeResponse(
      response({ attributeBytes: repeated }),
      expected,
    ),
  ).toThrow(/refused/);
  expect(() =>
    validateMysqlHandshakeResponse(
      response({ engine: "mariadb", extended: 0x2 }),
      mariadb,
    ),
  ).toThrow(/refused/);
  // An SSLRequest is the fixed part alone, with the TLS bit set.
  const request = Buffer.alloc(32);
  request.writeUInt32LE(0x18baf34f | 0x800, 0);
  request[8] = 224;
  expect(() =>
    validateMysqlHandshakeResponse(packet(1, request), expected),
  ).toThrow(/refused/);
  expect(() =>
    validateMysqlHandshakeResponse(packet(1, Buffer.alloc(2000)), expected),
  ).toThrow(/refused/);
  expect(() =>
    validateMysqlHandshakeResponse(response().subarray(0, 60), expected),
  ).toThrow(/refused/);
  expect(() =>
    validateMysqlHandshakeResponse(response(), {
      ...expected,
      engine: "postgresql",
    }),
  ).toThrow(/refused/);
});

it("reads the session a greeting opens and nothing from a declined connection", () => {
  expect(parseMysqlGreeting(greeting(), "mysql")).toEqual({ threadId: 42 });
  expect(
    parseMysqlGreeting(greeting({ engine: "mariadb", threadId: 7 }), "mariadb"),
  ).toEqual({ threadId: 7 });
  const declined = packet(
    0,
    Buffer.concat([
      Buffer.from([0xff, 0x10, 0x04]),
      Buffer.from("Too many connections"),
    ]),
  );
  expect(parseMysqlGreeting(declined, "mysql")).toBeNull();
});

it.each([
  ["an older protocol", { protocol: 9 }],
  ["the other engine's server", { engine: "mariadb" }],
  ["another release line", { version: "9.1.0" }],
  ["another authentication method", { plugin: "mysql_native_password" }],
  ["no session", { threadId: 0 }],
  ["a session past the signed range", { threadId: 0x80000000 }],
  ["bytes after the method's name", { trailing: "x" }],
  ["another sequence number", { sequence: 1 }],
  ["a scramble of another size", { scramble: 8 }],
  ["no plugin authentication", { capabilities: 0xdfffffff & ~0x80000 }],
  ["an overlong version", { version: `8.4.1-${"a".repeat(70)}` }],
])("refuses a greeting with %s", (_name, change) => {
  expect(() => parseMysqlGreeting(greeting(change), "mysql")).toThrow(
    /refused/,
  );
});

it("refuses a greeting that is cut short, oversized or mislabelled", () => {
  const whole = greeting();
  expect(() => parseMysqlGreeting(whole.subarray(0, 40), "mysql")).toThrow(
    /refused/,
  );
  expect(() =>
    parseMysqlGreeting(packet(0, Buffer.alloc(600, 10)), "mysql"),
  ).toThrow(/refused/);
  expect(() =>
    parseMysqlGreeting(packet(0, Buffer.from([10, 0x38, 0x2e])), "mysql"),
  ).toThrow(/refused/);
  expect(() => parseMysqlGreeting(whole, "sqlite")).toThrow(/refused/);
});

const command = (kind, text = "select 1", sequence = 0) =>
  packet(sequence, Buffer.concat([Buffer.from([kind]), Buffer.from(text)]));

it("passes the commands a migration driver sends, however the bytes are split", () => {
  const gate = createMysqlCommandGate();
  const bytes = Buffer.concat([
    // Authentication replies carry odd sequence numbers and any first byte.
    packet(3, Buffer.from([0x02])),
    packet(5, Buffer.alloc(256, 0x11)),
    command(0x03),
    command(0x0e, ""),
    command(0x16, "select ?"),
    command(0x17, "\0\0\0\0"),
    command(0x19, "\0\0\0\0"),
    command(0x1f, ""),
    command(0x02, "app"),
    command(0x01, ""),
  ]);
  expect(() => gate(bytes)).not.toThrow();
  const split = createMysqlCommandGate();
  expect(() => {
    for (const byte of bytes) split(Buffer.from([byte]));
  }).not.toThrow();
});

it.each([
  ["changing the account", 0x11],
  ["a binary log dump", 0x12],
  ["a binary log dump by GTID", 0x1e],
  ["registering as a replica", 0x15],
  ["shutdown", 0x08],
  ["killing a session", 0x0c],
  ["a debug dump", 0x0d],
  ["switching multiple statements on", 0x1b],
  ["MariaDB's bundled commands", 0xfe],
  ["MariaDB's bulk execute", 0xfa],
  ["an unassigned command", 0x7f],
])("refuses %s", (_name, kind) => {
  const gate = createMysqlCommandGate();
  gate(command(0x03));
  expect(() => gate(command(kind, ""))).toThrow(/refused/);
  // The same command split after its header is refused at its first byte.
  const split = createMysqlCommandGate();
  const bytes = command(kind, "x");
  split(bytes.subarray(0, 4));
  expect(() => split(bytes.subarray(4))).toThrow(/refused/);
});

it("refuses an empty command and reads a full-size packet's next packet as its rest", () => {
  const empty = createMysqlCommandGate();
  expect(() => empty(packet(0, Buffer.alloc(0)))).toThrow(/refused/);
  const gate = createMysqlCommandGate();
  const header = Buffer.from([0xff, 0xff, 0xff, 0x00, 0x03]);
  gate(header);
  const megabyte = Buffer.alloc(1024 * 1024, 0x20);
  for (let sent = 1; sent < 0xffffff;) {
    const part = megabyte.subarray(
      0,
      Math.min(megabyte.length, 0xffffff - sent),
    );
    gate(part);
    sent += part.length;
  }
  // Its sequence would be 1; even 0 with a refused first byte is not a new command.
  expect(() => gate(packet(0, Buffer.from([0x11, 0x20])))).not.toThrow();
  // The next command is checked again.
  expect(() => gate(command(0x11, ""))).toThrow(/refused/);
});
