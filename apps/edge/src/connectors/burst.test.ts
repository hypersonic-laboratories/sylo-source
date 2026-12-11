// A turn's share of the person's minute of Composio requests: it can't run the whole minute out on its own.
import { CallNotSent } from "@sylo/cli/context";
import { formatError } from "@sylo/cli/output";
import { CallFailure } from "@sylo/connectors/connection";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMPOSIO_MINUTE_CAP } from "./composio/limits.ts";
import { type BackendConnection, BURST_WAIT_MS, handlerAccount, RequestBurst, TURN_BURST_REQUESTS } from "./connectors.ts";

const NEVER = new AbortController().signal;

function backend(): { readonly connection: BackendConnection; readonly sent: () => number } {
  let sent = 0;
  const connection: BackendConnection = {
    id: "conn-1",
    provider: "gmail",
    label: "me@example.com",
    level: "read",
    call: async () => {
      sent += 1;
      return { status: 200, headers: {}, text: "{}", truncated: false };
    },
    tool: async () => {
      sent += 1;
      return { successful: true, data: {}, error: undefined };
    },
  };
  return { connection, sent: () => sent };
}

describe("a turn's burst of requests", () => {
  it("leaves part of the person's minute to everything else", () => {
    expect(TURN_BURST_REQUESTS).toBeLessThan(COMPOSIO_MINUTE_CAP);
  });

  it("lets a turn make its share in a minute, then turns the rest away before they leave, with the way on", async () => {
    let now = 0;
    const { connection, sent } = backend();
    const account = handlerAccount(connection, undefined, undefined, new RequestBurst(() => now));
    for (let made = 0; made < TURN_BURST_REQUESTS; made += 1) {
      await account.call({ method: "GET", url: "https://gmail.googleapis.com/gmail/v1/users/me/profile" }, NEVER);
    }
    expect(sent()).toBe(TURN_BURST_REQUESTS);
    const refused = await account
      .call({ method: "GET", url: "https://gmail.googleapis.com/gmail/v1/users/me/profile" }, NEVER)
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CallNotSent);
    expect((refused as CallNotSent).error.code).toBe("limit_reached");
    expect(() => formatError((refused as CallNotSent).error)).not.toThrow();
    expect((refused as CallNotSent).error.hint).toContain("answer from what you already have");
    // A tool call counts as one request too.
    await expect(account.tool?.({ name: "notion.search", version: "1", arguments: {} }, NEVER)).rejects.toBeInstanceOf(CallNotSent);
    expect(sent()).toBe(TURN_BURST_REQUESTS);
    // A minute on, the turn may go on.
    now = 60_000;
    await account.call({ method: "GET", url: "https://gmail.googleapis.com/gmail/v1/users/me/profile" }, NEVER);
    expect(sent()).toBe(TURN_BURST_REQUESTS + 1);
  });

  it("holds each turn to its own share, and a connection with no burst to none", async () => {
    const { connection, sent } = backend();
    const first = handlerAccount(connection, undefined, undefined, new RequestBurst(() => 0));
    const second = handlerAccount(connection, undefined, undefined, new RequestBurst(() => 0));
    const free = handlerAccount(connection);
    for (let made = 0; made < TURN_BURST_REQUESTS; made += 1) {
      await first.call({ method: "GET", url: "https://gmail.googleapis.com/gmail/v1/users/me/profile" }, NEVER);
    }
    await second.call({ method: "GET", url: "https://gmail.googleapis.com/gmail/v1/users/me/profile" }, NEVER);
    for (let made = 0; made < TURN_BURST_REQUESTS + 5; made += 1) {
      await free.call({ method: "GET", url: "https://gmail.googleapis.com/gmail/v1/users/me/profile" }, NEVER);
    }
    expect(sent()).toBe(TURN_BURST_REQUESTS + 1 + TURN_BURST_REQUESTS + 5);
  });

  it("gives a request back to the turn's share when our own cap refused it, and keeps one that reached Composio", async () => {
    const { connection } = backend();
    const refused: BackendConnection = {
      ...connection,
      call: async () => {
        throw new CallFailure("limit_reached", { unsent: true, limit: "minute" });
      },
    };
    const burst = new RequestBurst(() => 0);
    const account = handlerAccount(refused, undefined, undefined, burst);
    // More refused requests than the share: none of them used any of it, so each is refused by the account's own cap and not by the turn's.
    for (let made = 0; made < TURN_BURST_REQUESTS + 5; made += 1) {
      const error = await account.call({ method: "GET", url: "https://gmail.googleapis.com/gmail/v1/users/me/profile" }, NEVER).catch((e: unknown) => e);
      expect((error as CallNotSent).error.message).toContain("The account's calls for now are used up");
    }
  });

  it("keeps the place of a request Composio itself refused, as it used part of the person's minute", async () => {
    const { connection } = backend();
    const refused: BackendConnection = {
      ...connection,
      call: async () => {
        throw new CallFailure("limit_reached", { unsent: true });
      },
    };
    const account = handlerAccount(refused, undefined, undefined, new RequestBurst(() => 0));
    for (let made = 0; made < TURN_BURST_REQUESTS; made += 1) {
      await account.call({ method: "GET", url: "https://gmail.googleapis.com/gmail/v1/users/me/profile" }, NEVER).catch(() => undefined);
    }
    const error = await account.call({ method: "GET", url: "https://gmail.googleapis.com/gmail/v1/users/me/profile" }, NEVER).catch((e: unknown) => e);
    expect((error as CallNotSent).error.message).toContain("as many calls to the person's apps as one minute allows");
  });

  describe("a request over the share", () => {
    const profile = { method: "GET", url: "https://gmail.googleapis.com/gmail/v1/users/me/profile" } as const;

    /** A clock the burst's wait moves on: the time a request waited is the time that passed. */
    function clock(): { now: () => number; wait: (ms: number, signal: AbortSignal) => Promise<boolean>; waits: number[]; at: { value: number } } {
      const at = { value: 0 };
      const waits: number[] = [];
      return {
        now: () => at.value,
        wait: async (ms) => {
          waits.push(ms);
          at.value += ms;
          return true;
        },
        waits,
        at,
      };
    }

    /** Fills the share with requests spread over the first `span` ms of the minute. */
    async function fill(account: ReturnType<typeof handlerAccount>, time: ReturnType<typeof clock>, span: number): Promise<void> {
      for (let made = 0; made < TURN_BURST_REQUESTS; made += 1) {
        time.at.value = Math.round((span * made) / TURN_BURST_REQUESTS);
        await account.call(profile, NEVER);
      }
    }

    it("waits for the place that frees next and is then sent, instead of being refused", async () => {
      const time = clock();
      const { connection, sent } = backend();
      const account = handlerAccount(connection, undefined, undefined, new RequestBurst(time.now, time.wait));
      // The share was used in the first 45 seconds, so the oldest request leaves the minute at 60 s: 15 s from the 45 s mark.
      await fill(account, time, 45_000);
      time.at.value = 45_000;
      await account.call(profile, NEVER);
      expect(time.waits).toEqual([15_000]);
      expect(sent()).toBe(TURN_BURST_REQUESTS + 1);
    });

    it("turns it away, nothing sent, when the place frees later than it may wait", async () => {
      const time = clock();
      const { connection, sent } = backend();
      const account = handlerAccount(connection, undefined, undefined, new RequestBurst(time.now, time.wait));
      await fill(account, time, 20_000);
      time.at.value = 20_000;
      // The oldest request is 20 s old: 40 s to wait, more than BURST_WAIT_MS.
      expect(BURST_WAIT_MS).toBeLessThan(40_000);
      const refused = await account.call(profile, NEVER).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(CallNotSent);
      expect((refused as CallNotSent).error.code).toBe("limit_reached");
      expect(time.waits).toEqual([]);
      expect(sent()).toBe(TURN_BURST_REQUESTS);
    });

    it("turns it away when the turn is stopped while it waits", async () => {
      const { connection, sent } = backend();
      const stopped = new AbortController();
      const time = clock();
      const account = handlerAccount(connection, undefined, undefined, new RequestBurst(time.now, async () => false));
      await fill(account, time, 45_000);
      time.at.value = 45_000;
      stopped.abort();
      const refused = await account.call(profile, stopped.signal).catch((error: unknown) => error);
      expect(refused).toBeInstanceOf(CallNotSent);
      expect(sent()).toBe(TURN_BURST_REQUESTS);
      // A wait that ends because the signal aborted is also a turn away.
      const live = new AbortController();
      const waiting = handlerAccount(connection, undefined, undefined, new RequestBurst(time.now, async () => false));
      for (let made = 0; made < TURN_BURST_REQUESTS; made += 1) {
        await waiting.call(profile, live.signal);
      }
      time.at.value += 1;
      await expect(waiting.call(profile, live.signal)).rejects.toBeInstanceOf(CallNotSent);
    });

    it("never lets requests waiting at once send more than the share in a minute", async () => {
      const time = clock();
      const { connection } = backend();
      const stamps: number[] = [];
      const timed: BackendConnection = {
        ...connection,
        call: async (request, signal) => {
          stamps.push(time.at.value);
          return connection.call(request, signal);
        },
      };
      const account = handlerAccount(timed, undefined, undefined, new RequestBurst(time.now, time.wait));
      await fill(account, time, 40_000);
      time.at.value = 40_000;
      await Promise.all(Array.from({ length: 5 }, () => account.call(profile, NEVER)));
      expect(stamps).toHaveLength(TURN_BURST_REQUESTS + 5);
      for (const stamp of stamps) {
        expect(stamps.filter((other) => other >= stamp && other < stamp + 60_000).length).toBeLessThanOrEqual(TURN_BURST_REQUESTS);
      }
    });

    describe("with the real wait", () => {
      beforeEach(() => {
        vi.useFakeTimers({ now: 0 });
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      /** A share filled by requests one second apart, with the clock at the 40 s mark. */
      async function filled(stamps: number[]): Promise<ReturnType<typeof handlerAccount>> {
        const { connection } = backend();
        const timed: BackendConnection = {
          ...connection,
          call: async (request, signal) => {
            stamps.push(Date.now());
            return connection.call(request, signal);
          },
        };
        const account = handlerAccount(timed, undefined, undefined, new RequestBurst(() => Date.now()));
        for (let made = 0; made < TURN_BURST_REQUESTS; made += 1) {
          vi.setSystemTime(made * 1000);
          await account.call(profile, NEVER);
        }
        vi.setSystemTime(40_000);
        return account;
      }

      it("sends the waiting request when its place frees, and no more than the share in any minute", async () => {
        const stamps: number[] = [];
        const account = await filled(stamps);
        const waiting = Array.from({ length: 4 }, () =>
          account.call(profile, NEVER).then(
            () => "sent",
            () => "refused",
          ),
        );
        await vi.advanceTimersByTimeAsync(BURST_WAIT_MS);
        const outcomes = await Promise.all(waiting);
        expect(outcomes.filter((each) => each === "sent").length).toBeGreaterThanOrEqual(1);
        expect(stamps.length).toBe(TURN_BURST_REQUESTS + outcomes.filter((each) => each === "sent").length);
        for (const stamp of stamps) {
          expect(stamps.filter((other) => other >= stamp && other < stamp + 60_000).length).toBeLessThanOrEqual(TURN_BURST_REQUESTS);
        }
      });

      it("stops waiting the moment the turn is stopped, and sends nothing", async () => {
        const stamps: number[] = [];
        const account = await filled(stamps);
        const stopped = new AbortController();
        const waiting = account.call(profile, stopped.signal).then(
          () => "sent",
          (error: unknown) => error,
        );
        await vi.advanceTimersByTimeAsync(1000);
        stopped.abort();
        expect(await waiting).toBeInstanceOf(CallNotSent);
        expect(stamps).toHaveLength(TURN_BURST_REQUESTS);
        expect(vi.getTimerCount()).toBe(0);
      });
    });
  });
});
