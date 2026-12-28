/**
 * MySQL and MariaDB transport for the isolated worker. The server speaks first, so each
 * channel connects to the one fixed, independently proven target at once; the client's
 * bytes reach it only after its handshake response is validated, and then only commands
 * a migration driver sends.
 */
import { isolatedWorkerLabel } from "../isolated_worker_label.mjs";
import { connect, type Socket } from "node:net";
import { once } from "node:events";
import {
  KNEX_WORKER_LIMITS,
  type KnexFrameKind,
} from "./knex_worker_protocol.mjs";
import {
  MYSQL_WIRE_LIMITS,
  createMysqlCommandGate,
  parseMysqlGreeting,
  validateMysqlHandshakeResponse,
  type MysqlWireEngine,
} from "./knex_mysql_protocol.mjs";
const refused = () =>
  new Error(
    `Isolated ${isolatedWorkerLabel()} database transport was refused; private protocol output is withheld.`,
  );
const channelBytes = (id: number, body = Buffer.alloc(0)) => {
  const bytes = Buffer.alloc(4 + body.length);
  bytes.writeUInt32BE(id, 0);
  body.copy(bytes, 4);
  return bytes;
};
interface Channel {
  id: number;
  socket: Socket;
  /** The client's handshake response until it is whole and validated. */
  handshake: Buffer;
  started: boolean;
  /** Set once the server's greeting names the session it opened. */
  greeted: boolean;
  gate: ReturnType<typeof createMysqlCommandGate>;
  closing: boolean;
}
export const createKnexMysqlBroker = ({
  engine,
  port,
  user,
  database,
  assertOwnedTarget,
  send,
  signal,
  applicationName = "rehearsal-knex-worker",
}: {
  engine: MysqlWireEngine;
  port: number;
  user: string;
  database: string;
  applicationName?: string;
  assertOwnedTarget: () => string;
  send: (kind: KnexFrameKind, bytes: Buffer) => Promise<void>;
  signal: AbortSignal;
}) => {
  if (
    (engine !== "mysql" && engine !== "mariadb") ||
    !Number.isSafeInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    !/^rehearsal_knex_[a-f0-9]{16}$/u.test(user) ||
    !/^[A-Za-z_][A-Za-z0-9_]{0,31}$/u.test(database)
  )
    throw refused();
  const target = assertOwnedTarget();
  if (!/^[a-f0-9]{64}$/u.test(target)) throw refused();
  let active: Channel | null = null,
    connections = 0,
    wireBytes = 0,
    failure: unknown,
    closed = false;
  const sessions: number[] = [],
    readers: Promise<void>[] = [];
  const closeChannel = (channel: Channel) => {
    channel.closing = true;
    channel.socket.destroy();
    if (active === channel) active = null;
    channel.handshake = Buffer.alloc(0);
  };
  const onAbort = () => {
    if (active) closeChannel(active);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  const readServer = async (channel: Channel) => {
    let greeting = Buffer.alloc(0),
      declined = false;
    try {
      for await (const chunk of channel.socket) {
        const bytes = Buffer.from(chunk);
        if (
          declined ||
          (wireBytes += bytes.length) > KNEX_WORKER_LIMITS.maximumWireBytes
        )
          throw refused();
        if (!channel.greeted) {
          greeting = Buffer.concat([greeting, bytes]);
          const limit = 4 + MYSQL_WIRE_LIMITS.maximumGreetingBytes,
            size = greeting.length < 4 ? null : 4 + greeting.readUIntLE(0, 3);
          // The server sends one bounded packet and waits; more is refused.
          if ((size ?? 0) > limit || greeting.length > (size ?? limit))
            throw refused();
          if (size !== null && greeting.length === size) {
            const session = parseMysqlGreeting(greeting, engine);
            // A server that declines the connection opens no session to clean up.
            if (session) {
              sessions.push(session.threadId);
              channel.greeted = true;
            } else declined = true;
            greeting = Buffer.alloc(0);
          }
        }
        for (
          let at = 0;
          at < bytes.length;
          at += KNEX_WORKER_LIMITS.maximumFrameBytes - 4
        )
          await send(
            "P",
            channelBytes(
              channel.id,
              bytes.subarray(at, at + KNEX_WORKER_LIMITS.maximumFrameBytes - 4),
            ),
          );
      }
      if (!channel.closing) await send("E", channelBytes(channel.id));
    } catch {
      if (!channel.closing && !closed) failure = refused();
    } finally {
      if (active === channel) active = null;
      channel.socket.destroy();
    }
  };
  return {
    async accept(kind: KnexFrameKind, bytes: Buffer) {
      if (signal.aborted || failure || closed || bytes.length < 4)
        throw refused();
      const id = bytes.readUInt32BE(0),
        body = bytes.subarray(4);
      if (kind === "O") {
        if (
          body.length ||
          active ||
          id !== connections + 1 ||
          id > KNEX_WORKER_LIMITS.maximumConnections ||
          assertOwnedTarget() !== target
        )
          throw refused();
        connections = id;
        const socket = connect({ host: "127.0.0.1", port });
        const channel: Channel = {
          id,
          socket,
          handshake: Buffer.alloc(0),
          started: false,
          greeted: false,
          gate: createMysqlCommandGate(),
          closing: false,
        };
        active = channel;
        socket.setTimeout(5000, () => socket.destroy(refused()));
        socket.on("error", () => {});
        readers.push(readServer(channel));
        await once(socket, "connect", { signal });
        socket.setTimeout(0);
        return;
      }
      if (kind === "C") {
        if (body.length || id < 1 || id > connections) throw refused();
        if (active?.id === id) closeChannel(active);
        return;
      }
      const channel = active;
      if (
        kind !== "D" ||
        !channel ||
        channel.id !== id ||
        !body.length ||
        (wireBytes += body.length) > KNEX_WORKER_LIMITS.maximumWireBytes
      )
        throw refused();
      let data = body;
      if (!channel.started) {
        if (
          channel.handshake.length + body.length >
          4 + MYSQL_WIRE_LIMITS.maximumHandshakeBytes
        )
          throw refused();
        channel.handshake = Buffer.concat([channel.handshake, body]);
        if (channel.handshake.length < 4) return;
        const size = 4 + channel.handshake.readUIntLE(0, 3);
        // A client answers the greeting with one packet and waits; more is refused.
        if (
          size > 4 + MYSQL_WIRE_LIMITS.maximumHandshakeBytes ||
          channel.handshake.length > size
        )
          throw refused();
        if (channel.handshake.length < size) return;
        // The session must be known before any client byte reaches the server.
        if (!channel.greeted) throw refused();
        validateMysqlHandshakeResponse(channel.handshake, {
          engine,
          user,
          database,
          applicationName,
        });
        if (assertOwnedTarget() !== target) throw refused();
        data = channel.handshake;
        channel.handshake = Buffer.alloc(0);
        channel.started = true;
      } else channel.gate(body);
      const socket = channel.socket;
      if (channel.closing) throw refused();
      await new Promise<void>((resolve, reject) =>
        socket.write(data, (error) => (error ? reject(refused()) : resolve())),
      );
    },
    assertHealthy() {
      if (failure || signal.aborted) throw refused();
    },
    /** `assertSessionGone` ends a session that is still open and proves it gone. */
    async close(assertSessionGone: (threadId: number) => Promise<void>) {
      closed = true;
      signal.removeEventListener("abort", onAbort);
      if (active) closeChannel(active);
      let timer: NodeJS.Timeout | undefined;
      const settled = await Promise.race([
        Promise.allSettled(readers).then(() => true),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 1000);
        }),
      ]);
      if (timer) clearTimeout(timer);
      let failed = !settled;
      for (const threadId of sessions) {
        try {
          if (assertOwnedTarget() !== target) throw refused();
          await assertSessionGone(threadId);
        } catch {
          failed = true;
        }
      }
      if (failed)
        throw new Error(
          `Isolated ${isolatedWorkerLabel()} backend cleanup is unconfirmed; owned database and recovery state are retained.`,
        );
    },
  };
};
