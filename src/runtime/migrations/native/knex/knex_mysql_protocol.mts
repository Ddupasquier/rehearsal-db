/**
 * MySQL and MariaDB gate for the isolated worker's database bytes: the server's
 * greeting, the client's one handshake response and the kind of each command.
 * No SQL inspection.
 */
import { isolatedWorkerLabel } from "../isolated_worker_label.mjs";

export type MysqlWireEngine = "mysql" | "mariadb";

export const MYSQL_WIRE_LIMITS = Object.freeze({
  maximumGreetingBytes: 512,
  maximumHandshakeBytes: 1024,
});

const invalid = () =>
  new Error(
    `Isolated ${isolatedWorkerLabel()} worker protocol was refused; private output is withheld.`,
  );

/** Client capability bits, as both engines number them. */
const CAPABILITY = Object.freeze({
  LONG_PASSWORD: 0x1,
  FOUND_ROWS: 0x2,
  LONG_FLAG: 0x4,
  CONNECT_WITH_DB: 0x8,
  ODBC: 0x40,
  IGNORE_SPACE: 0x100,
  PROTOCOL_41: 0x200,
  IGNORE_SIGPIPE: 0x1000,
  TRANSACTIONS: 0x2000,
  RESERVED: 0x4000,
  SECURE_CONNECTION: 0x8000,
  MULTI_RESULTS: 0x20000,
  PLUGIN_AUTH: 0x80000,
  CONNECT_ATTRS: 0x100000,
  PLUGIN_AUTH_LENENC_CLIENT_DATA: 0x200000,
  SESSION_TRACK: 0x800000,
  QUERY_ATTRIBUTES: 0x8000000,
  MULTI_FACTOR_AUTHENTICATION: 0x10000000,
});

/** Without these the response has another layout or names no database. */
const REQUIRED_CAPABILITIES =
  CAPABILITY.CONNECT_WITH_DB |
  CAPABILITY.PROTOCOL_41 |
  CAPABILITY.SECURE_CONNECTION |
  CAPABILITY.PLUGIN_AUTH |
  CAPABILITY.PLUGIN_AUTH_LENENC_CLIENT_DATA;

/**
 * Every bit the pinned driver sends. TLS, compression, local file transfer and
 * multiple statements are not among them, so a worker cannot negotiate one.
 */
const ALLOWED_CAPABILITIES = Object.values(CAPABILITY).reduce(
  (all, bit) => all | bit,
  0,
);

/** utf8mb4 connection collations: general, binary, unicode and 0900. */
const CHARACTER_SETS: ReadonlySet<number> = new Set([45, 46, 224, 255]);

const ENGINES = Object.freeze({
  mysql: {
    version: /^8\.4\.[0-9]{1,3}(?:-[A-Za-z0-9._+~-]{1,40})?$/u,
    plugin: "caching_sha2_password",
    scrambleBytes: 32,
    extendedCapabilities: 0,
  },
  mariadb: {
    version: /^11\.8\.[0-9]{1,3}-MariaDB(?:-[A-Za-z0-9._+~:-]{1,40})?$/u,
    plugin: "mysql_native_password",
    scrambleBytes: 20,
    // MariaDB reads extended metadata support from the response's last filler bytes.
    extendedCapabilities: 0x8,
  },
} as const);

const ATTRIBUTES: ReadonlySet<string> = new Set([
  "_client_name",
  "_client_version",
  "program_name",
]);

/** One whole packet: a three-byte length, a sequence number and that many bytes. */
const payload = (packet: Buffer, sequence: number, maximum: number) => {
  if (
    !Buffer.isBuffer(packet) ||
    packet.length < 5 ||
    packet.length > 4 + maximum ||
    packet.readUIntLE(0, 3) !== packet.length - 4 ||
    packet[3] !== sequence
  )
    throw invalid();
  return packet.subarray(4);
};

/** The end of a NUL-terminated field that starts at `at`. */
const terminator = (body: Buffer, at: number) => {
  const end = body.indexOf(0, at);
  if (end < at) throw invalid();
  return end;
};

/**
 * The server's first packet. Returns the session it opened, so cleanup can prove that
 * session gone, or null when the server refused the connection before authenticating.
 */
export const parseMysqlGreeting = (
  packet: Buffer,
  engine: MysqlWireEngine,
): { threadId: number } | null => {
  const profile = ENGINES[engine];
  if (!profile) throw invalid();
  const body = payload(packet, 0, MYSQL_WIRE_LIMITS.maximumGreetingBytes);
  if (body[0] === 0xff) return null;
  if (body[0] !== 10) throw invalid();
  const versionEnd = terminator(body, 1);
  if (
    versionEnd > 65 ||
    !profile.version.test(body.toString("latin1", 1, versionEnd))
  )
    throw invalid();
  // Thread id, scramble, filler, capabilities, character set, status, capabilities,
  // scramble length and ten reserved bytes.
  let at = versionEnd + 1;
  if (body.length < at + 31) throw invalid();
  const threadId = body.readUInt32LE(at);
  at += 12;
  if (body[at] !== 0) throw invalid();
  const low = body.readUInt16LE(at + 1),
    high = body.readUInt16LE(at + 6),
    scrambleBytes = body[at + 8]!;
  at += 19;
  const capabilities = (high << 16) | low;
  if (
    (capabilities & REQUIRED_CAPABILITIES) !== REQUIRED_CAPABILITIES ||
    scrambleBytes !== 21
  )
    throw invalid();
  at += 13;
  if (body.length <= at) throw invalid();
  const pluginEnd = terminator(body, at);
  if (
    pluginEnd !== body.length - 1 ||
    body.toString("latin1", at, pluginEnd) !== profile.plugin ||
    threadId < 1 ||
    threadId > 0x7fffffff
  )
    throw invalid();
  return { threadId };
};

/**
 * The client's first packet only: a worker cannot select another account, database,
 * authentication method, transport security or negotiation.
 */
export const validateMysqlHandshakeResponse = (
  packet: Buffer,
  expected: {
    engine: MysqlWireEngine;
    user: string;
    database: string;
    /** The worker's fixed name: one per tool, so a worker cannot pose as another. */
    applicationName?: string;
  },
) => {
  const profile = ENGINES[expected.engine];
  if (
    !profile ||
    typeof expected.user !== "string" ||
    !expected.user ||
    typeof expected.database !== "string" ||
    !expected.database
  )
    throw invalid();
  const body = payload(packet, 1, MYSQL_WIRE_LIMITS.maximumHandshakeBytes);
  if (body.length < 36) throw invalid();
  const capabilities = body.readUInt32LE(0);
  if (
    (capabilities & REQUIRED_CAPABILITIES) !== REQUIRED_CAPABILITIES ||
    (capabilities & ~ALLOWED_CAPABILITIES) !== 0 ||
    !CHARACTER_SETS.has(body[8]!) ||
    body.subarray(9, 28).some((byte) => byte !== 0) ||
    (body.readUInt32LE(28) & ~profile.extendedCapabilities) !== 0
  )
    throw invalid();
  const field = (at: number, value: string) => {
    const end = terminator(body, at);
    if (!body.subarray(at, end).equals(Buffer.from(value, "utf8")))
      throw invalid();
    return end + 1;
  };
  let at = field(32, expected.user);
  if (body[at] !== profile.scrambleBytes) throw invalid();
  at += 1 + profile.scrambleBytes;
  if (at >= body.length) throw invalid();
  at = field(at, expected.database);
  if (at >= body.length) throw invalid();
  at = field(at, profile.plugin);
  if (!(capabilities & CAPABILITY.CONNECT_ATTRS)) {
    if (at !== body.length) throw invalid();
    return;
  }
  // Lengths of 251 and more take another encoding; nothing here is that long.
  if (
    at >= body.length ||
    body[at]! > 250 ||
    at + 1 + body[at]! !== body.length
  )
    throw invalid();
  at += 1;
  const text = () => {
    const size = body[at];
    if (size === undefined || size > 64 || at + 1 + size > body.length)
      throw invalid();
    const bytes = body.subarray(at + 1, at + 1 + size);
    if (bytes.some((byte) => byte < 0x20 || byte > 0x7e)) throw invalid();
    at += 1 + size;
    return bytes.toString("latin1");
  };
  const seen = new Set<string>();
  while (at < body.length) {
    const key = text(),
      value = text();
    if (
      seen.has(key) ||
      !ATTRIBUTES.has(key) ||
      (key === "program_name" &&
        value !== (expected.applicationName ?? "rehearsal-knex-worker"))
    )
      throw invalid();
    seen.add(key);
  }
};

/**
 * Commands a migration driver sends: quit, default database, query, ping, prepared
 * statements and session reset. Changing the account, replication and server control
 * are not among them.
 */
const COMMANDS: ReadonlySet<number> = new Set([
  0x01, 0x02, 0x03, 0x0e, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1c, 0x1f,
]);

/**
 * Follows the client's packets after its handshake response. A command starts at
 * sequence 0; authentication replies and the rest of a split packet do not, and pass
 * unread. Throws at the first byte of a command outside the list.
 */
export const createMysqlCommandGate = () => {
  const header = Buffer.alloc(4);
  let have = 0,
    remaining = 0,
    starts = false,
    split = false;
  return (bytes: Buffer) => {
    let at = 0;
    while (at < bytes.length) {
      if (have < 4) {
        const n = Math.min(4 - have, bytes.length - at);
        bytes.copy(header, have, at, at + n);
        have += n;
        at += n;
        if (have < 4) continue;
        remaining = header.readUIntLE(0, 3);
        starts = header[3] === 0 && !split;
        // A full-size packet continues in the next one, whatever its sequence.
        split = remaining === 0xffffff;
        if (!remaining) {
          if (starts) throw invalid();
          have = 0;
        }
        continue;
      }
      if (starts) {
        if (!COMMANDS.has(bytes[at]!)) throw invalid();
        starts = false;
      }
      const n = Math.min(remaining, bytes.length - at);
      at += n;
      remaining -= n;
      if (!remaining) have = 0;
    }
  };
};
