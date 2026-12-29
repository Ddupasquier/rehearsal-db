import { describe, expect, it } from "vitest";
import { withOwnedProcessDeadline } from "../../../dist/src/shared/owned_process_deadline.mjs";

/** An operation that ends only when its signal aborts, as a stopped client does. */
const untilAborted = (signal) =>
  new Promise((resolve) =>
    signal.addEventListener("abort", () => resolve("stopped"), { once: true }),
  );

describe("owned process deadline", () => {
  it("tells its caller when the deadline, and nothing else, ended the operation", async () => {
    let expired = 0;
    await expect(
      withOwnedProcessDeadline(
        { timeoutMilliseconds: 20, onExpired: () => (expired += 1) },
        untilAborted,
      ),
    ).rejects.toBeInstanceOf(AggregateError);
    expect(expired).toBe(1);
  });

  it("stays silent when the operation finishes in time", async () => {
    let expired = 0;
    await expect(
      withOwnedProcessDeadline(
        { timeoutMilliseconds: 20, onExpired: () => (expired += 1) },
        async () => "done",
      ),
    ).resolves.toBe("done");
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(expired).toBe(0);
  });

  it("never reports an interruption as an expired deadline", async () => {
    let expired = 0;
    const interrupted = new AbortController();
    const pending = withOwnedProcessDeadline(
      {
        timeoutMilliseconds: 30,
        signal: interrupted.signal,
        onExpired: () => (expired += 1),
      },
      // The client outlives its deadline while it is being retired.
      async (signal) => {
        await untilAborted(signal);
        await new Promise((resolve) => setTimeout(resolve, 60));
      },
    );
    interrupted.abort();
    await expect(pending).rejects.toBeInstanceOf(AggregateError);
    expect(expired).toBe(0);

    const before = new AbortController();
    before.abort();
    await expect(
      withOwnedProcessDeadline(
        {
          timeoutMilliseconds: 20,
          signal: before.signal,
          onExpired: () => (expired += 1),
        },
        untilAborted,
      ),
    ).rejects.toThrow();
    expect(expired).toBe(0);
  });
});
