import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ sockets: [], neverConnect: false }));
vi.mock("node:net", () => ({
  connect: (options) => {
    const socket = new EventEmitter();
    socket.options = options;
    socket.writes = [];
    socket.closed = false;
    socket.queue = [];
    socket.setTimeout = () => socket;
    socket.write = (bytes, callback) => {
      socket.writes.push(Buffer.from(bytes));
      queueMicrotask(() => callback?.());
      return true;
    };
    socket.destroy = () => {
      if (!socket.closed) {
        socket.closed = true;
        socket.emit("close");
        socket.emit("wake");
      }
      return socket;
    };
    /** The server sends these bytes. */
    socket.serve = (bytes) => {
      socket.queue.push(Buffer.from(bytes));
      socket.emit("wake");
    };
    socket[Symbol.asyncIterator] = async function* () {
      for (;;) {
        while (socket.queue.length) yield socket.queue.shift();
        if (socket.closed) return;
        await new Promise((resolve) => socket.once("wake", resolve));
      }
    };
    state.sockets.push(socket);
    if (!state.neverConnect) queueMicrotask(() => socket.emit("connect"));
    return socket;
  },
}));
import { createKnexMysqlBroker } from "../../../../../../dist/src/runtime/migrations/native/knex/knex_mysql_broker.mjs";
afterEach(() => {
  for (const socket of state.sockets) socket.destroy();
  state.sockets = [];
  state.neverConnect = false;
});
const role = "rehearsal_knex_0123456789abcdef",
  identity = "a".repeat(64);
const packet = (sequence, body) => {
  const bytes = Buffer.alloc(4 + body.length);
  bytes.writeUIntLE(body.length, 0, 3);
  bytes[3] = sequence;
  body.copy(bytes, 4);
  return bytes;
};
const greeting = (threadId = 42, version = "8.4.13") => {
  const fixed = Buffer.alloc(44);
  fixed.writeUInt32LE(threadId, 0);
  fixed.writeUInt16LE(0xffff, 13);
  fixed.writeUInt16LE(0xdfff, 18);
  fixed[20] = 21;
  return packet(
    0,
    Buffer.concat([
      Buffer.from([10]),
      Buffer.from(`${version}\0`),
      fixed,
      Buffer.from("caching_sha2_password\0"),
    ]),
  );
};
const response = (user = role, capabilities = 0x18aaf34f) => {
  const head = Buffer.alloc(32);
  head.writeUInt32LE(capabilities, 0);
  head[8] = 224;
  return packet(
    1,
    Buffer.concat([
      head,
      Buffer.from(`${user}\0`),
      Buffer.from([32]),
      Buffer.alloc(32, 0x5a),
      Buffer.from("app\0caching_sha2_password\0"),
    ]),
  );
};
const command = (kind, text = "select 1") =>
  packet(0, Buffer.concat([Buffer.from([kind]), Buffer.from(text)]));
const tagged = (id, bytes = Buffer.alloc(0)) => {
  const out = Buffer.alloc(bytes.length + 4);
  out.writeUInt32BE(id, 0);
  bytes.copy(out, 4);
  return out;
};
const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};
const create = (extra = {}) => {
  const sent = [];
  const broker = createKnexMysqlBroker({
    engine: "mysql",
    port: 59423,
    user: role,
    database: "app",
    assertOwnedTarget: () => identity,
    send: async (kind, bytes) => {
      sent.push([kind, Buffer.from(bytes)]);
    },
    signal: new AbortController().signal,
    ...extra,
  });
  return { broker, sent };
};
/** Open channel `id` and let the server greet it. */
const open = async (broker, id = 1, threadId = 42) => {
  await broker.accept("O", tagged(id));
  const socket = state.sockets.at(-1);
  socket.serve(greeting(threadId));
  await settle();
  return socket;
};

it("connects at once, relays the greeting and forwards only a whole validated response", async () => {
  const { broker, sent } = create();
  const socket = await open(broker);
  expect(socket.options).toEqual({ host: "127.0.0.1", port: 59423 });
  expect(sent).toEqual([["P", tagged(1, greeting())]]);
  const input = response();
  await broker.accept("D", tagged(1, input.subarray(0, 9)));
  expect(socket.writes).toEqual([]);
  await broker.accept("D", tagged(1, input.subarray(9)));
  expect(socket.writes).toEqual([input]);
  // Authentication replies and driver commands follow unread.
  await broker.accept("D", tagged(1, packet(3, Buffer.from([2]))));
  await broker.accept("D", tagged(1, command(0x03)));
  expect(socket.writes).toHaveLength(3);
  broker.assertHealthy();
  const checked = [];
  await broker.close(async (threadId) => {
    checked.push(threadId);
  });
  expect(checked).toEqual([42]);
  expect(state.sockets).toHaveLength(1);
  expect(socket.closed).toBe(true);
});

it.each([
  ["another account", response("root")],
  ["TLS", response(role, 0x18aaf34f | 0x800)],
  ["local file transfer", response(role, 0x18aaf34f | 0x80)],
  [
    "a second packet behind the response",
    Buffer.concat([response(), command(0x03)]),
  ],
  ["an oversized response", packet(1, Buffer.alloc(1025))],
])("refuses %s without forwarding a byte", async (_name, bytes) => {
  const { broker } = create();
  const socket = await open(broker);
  await expect(broker.accept("D", tagged(1, bytes))).rejects.toThrow(/refused/);
  expect(socket.writes).toEqual([]);
  await broker.close(async () => {});
});

it("refuses a response sent before the server's greeting names its session", async () => {
  const { broker } = create();
  await broker.accept("O", tagged(1));
  await expect(broker.accept("D", tagged(1, response()))).rejects.toThrow(
    /refused/,
  );
  expect(state.sockets[0].writes).toEqual([]);
  await broker.close(async () => {
    throw new Error("no session was opened");
  });
});

it.each([
  ["changing the account", 0x11],
  ["a binary log dump", 0x12],
  ["shutdown", 0x08],
])(
  "refuses %s after authentication and keeps it from the server",
  async (_name, kind) => {
    const { broker } = create();
    const socket = await open(broker);
    await broker.accept("D", tagged(1, response()));
    await expect(
      broker.accept("D", tagged(1, command(kind, "root\0"))),
    ).rejects.toThrow(/refused/);
    expect(socket.writes).toEqual([response()]);
    await broker.close(async () => {});
  },
);

it("refuses endpoint or target drift before making a connection", async () => {
  let calls = 0;
  const { broker } = create({
    assertOwnedTarget: () => (++calls === 1 ? identity : "b".repeat(64)),
  });
  await expect(broker.accept("O", tagged(1))).rejects.toThrow(/refused/);
  expect(state.sockets).toEqual([]);
  await broker.close(async () => {});
});

it("refuses drift between the greeting and the response", async () => {
  let drift = false;
  const { broker } = create({
    assertOwnedTarget: () => (drift ? "b".repeat(64) : identity),
  });
  const socket = await open(broker);
  drift = true;
  await expect(broker.accept("D", tagged(1, response()))).rejects.toThrow(
    /refused/,
  );
  expect(socket.writes).toEqual([]);
  await expect(broker.close(async () => {})).rejects.toThrow(
    /cleanup is unconfirmed/,
  );
});

it("relays a declined connection, opens no session and refuses what follows", async () => {
  const { broker, sent } = create();
  await broker.accept("O", tagged(1));
  const socket = state.sockets[0];
  const declined = packet(
    0,
    Buffer.concat([Buffer.from([0xff, 0x10, 0x04]), Buffer.from("Too many")]),
  );
  socket.serve(declined);
  await settle();
  expect(sent).toEqual([["P", tagged(1, declined)]]);
  await expect(broker.accept("D", tagged(1, response()))).rejects.toThrow(
    /refused/,
  );
  expect(socket.writes).toEqual([]);
  let checked = 0;
  await broker.close(async () => {
    checked++;
  });
  expect(checked).toBe(0);
});

it.each([
  ["another engine's greeting", greeting(42, "11.8.10-MariaDB-ubu2404")],
  ["bytes behind the greeting", Buffer.concat([greeting(), Buffer.from([0])])],
  ["an oversized first packet", Buffer.from([0xff, 0xff, 0x00, 0x00, 10])],
])("turns unhealthy on %s", async (_name, bytes) => {
  const { broker } = create();
  await broker.accept("O", tagged(1));
  state.sockets[0].serve(bytes);
  await settle();
  expect(() => broker.assertHealthy()).toThrow(/refused/);
  await expect(broker.accept("D", tagged(1, response()))).rejects.toThrow(
    /refused/,
  );
  expect(state.sockets[0].closed).toBe(true);
  await broker.close(async () => {});
});

it("keeps one channel at a time, in order, and at most four", async () => {
  const { broker } = create();
  await expect(broker.accept("O", tagged(2))).rejects.toThrow(/refused/);
  for (let id = 1; id <= 4; id++) {
    await open(broker, id, 100 + id);
    await expect(broker.accept("O", tagged(id + 1))).rejects.toThrow(/refused/);
    await broker.accept("C", tagged(id));
    expect(state.sockets.at(-1).closed).toBe(true);
  }
  await expect(broker.accept("O", tagged(5))).rejects.toThrow(/refused/);
  await expect(broker.accept("C", tagged(5))).rejects.toThrow(/refused/);
  const checked = [];
  await broker.close(async (threadId) => {
    checked.push(threadId);
  });
  expect(checked).toEqual([101, 102, 103, 104]);
  expect(state.sockets).toHaveLength(4);
});

it("reports cleanup as unconfirmed when a session cannot be proven gone", async () => {
  const { broker } = create();
  await open(broker);
  await broker.accept("D", tagged(1, response()));
  await expect(
    broker.close(async () => {
      throw new Error("still listed");
    }),
  ).rejects.toThrow(/cleanup is unconfirmed/);
});

it("closes the active channel on abort and refuses further frames", async () => {
  const abort = new AbortController();
  const { broker } = create({ signal: abort.signal });
  const socket = await open(broker);
  abort.abort();
  expect(socket.closed).toBe(true);
  await expect(broker.accept("D", tagged(1, response()))).rejects.toThrow(
    /refused/,
  );
  expect(() => broker.assertHealthy()).toThrow(/refused/);
  await broker.close(async () => {});
});

it("refuses a port, account, database or engine outside its fixed shapes", () => {
  for (const extra of [
    { port: 80 },
    { port: 70000 },
    { user: "root" },
    { user: `${role}_restore` },
    { database: "app;drop" },
    { database: "a".repeat(33) },
    { engine: "postgresql" },
    { assertOwnedTarget: () => "container-name" },
  ])
    expect(() => create(extra)).toThrow(/refused/);
});
