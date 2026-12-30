// The walk over the list for the card owed (./card-walk.ts), with chats that stand in for real ones: how many it opens in an hour, how it waits when the
// account asked for too many passes, how a clock set back leaves a parked chat, and how often it writes what it got to. The chats themselves are
// ./card-in-chats.test.ts's, over the real core.
import type { ChatListRow } from "@sylo/protocol/chat";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { TalkNumber } from "../people/talk-keys.ts";
import { CardWalk } from "./card-walk.ts";
import type { OneChat } from "./face.ts";
import type { KeptCardWalk } from "./kept-chats.ts";
import type { ChatStand, OpenChat } from "./open-chat.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const CARD: TalkNumber = { rotations: 1, n: 1 };

const rowOf = (account: string): ChatListRow => ({
  ...{ chat: `chat-${account}`, with: account, newest: null, read: 0, unread: 0, muted: false, hidden: false, gone: false, spans: [], rev: 1 },
});

/** A list of chats, each of which takes the card as soon as it is opened, but where `stands` says otherwise. */
class World {
  readonly rows: ChatListRow[];
  readonly stands = new Map<string, ChatStand>();
  /** Every open, in order, and those open now. */
  readonly opened: string[] = [];
  readonly open = new Set<string>();
  readonly has = new Set<string>();
  kept: KeptCardWalk | undefined;
  writes: KeptCardWalk[] = [];
  noted = 0;
  view = { isRead: true };
  readonly walk: CardWalk;

  constructor(count: number) {
    this.rows = Array.from({ length: count }, (_, at) => rowOf(`a${at}`));
    this.walk = new CardWalk({
      cardOwed: async () => (this.noted > 0 ? undefined : CARD),
      cardInChats: async () => {
        this.noted += 1;
      },
      isBehind: () => false,
      list: { view: this.view, all: this.rows },
      open: (account) => {
        this.opened.push(account);
        this.open.add(account);
        if (this.stands.get(account) === undefined) {
          this.has.add(account);
        }
        return { close: () => this.open.delete(account) } as unknown as OneChat;
      },
      openChat: (account) =>
        this.open.has(account)
          ? ({
              view: { stand: this.stands.get(account) ?? "whole" },
              isCardIn: () => this.has.has(account),
              lookForCard: () => undefined,
            } as unknown as OpenChat)
          : undefined,
      kept: {
        cardWalk: () => this.kept,
        keepCardWalk: async (walk) => {
          this.writes.push(walk);
          this.kept = walk;
          return true;
        },
      },
      onOwed: () => undefined,
    });
  }

  /** As each chat says it changed, up to `times` steps; at most 2000, so that a walk that never ends fails here. */
  steps(times = 2000): void {
    for (let at = 0; at < times; at += 1) {
      this.walk.step();
    }
  }
}

describe("the walk for the card owed", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 25, 12, 0, 0));
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const pass = async (ms = 0): Promise<void> => {
    for (let turn = 0; turn < 12; turn += 1) {
      await vi.advanceTimersByTimeAsync(0);
    }
    if (ms > 0) {
      await vi.advanceTimersByTimeAsync(ms);
      await pass();
    }
  };

  test("opens at most 300 chats in an hour, half the account's passes, and goes on once the hour is over", async () => {
    const world = new World(320);
    world.walk.look();
    await pass();
    world.steps();
    expect([world.opened.length, world.noted]).toEqual([300, 0]);
    await pass(HOUR / 2);
    world.steps();
    expect(world.opened.length).toBe(300);
    await pass(HOUR / 2 + 1000);
    world.steps();
    await pass();
    expect([world.opened.length, new Set(world.opened).size, world.noted]).toEqual([320, 320, 1]);
    world.walk.stop();
  });

  test("lets its chats go and opens none while the own object says the account asked for too many passes, then goes on", async () => {
    const world = new World(6);
    world.stands.set("a0", "checking").set("a1", "checking").set("a2", "checking");
    world.walk.look();
    await pass();
    expect([...world.open]).toEqual(["a0", "a1", "a2"]);
    world.walk.limited(30_000);
    expect(world.open.size).toBe(0);
    world.steps();
    await pass(29_000);
    world.steps();
    expect(world.opened).toEqual(["a0", "a1", "a2"]);
    world.stands.clear();
    await pass(2000);
    world.steps();
    await pass();
    // the same three first, as they were let go of for the wait and not for anything of theirs
    expect(world.opened.slice(3, 6)).toEqual(["a0", "a1", "a2"]);
    expect(world.noted).toBe(1);
    // a wait past an hour is held to an hour
    const other = new World(1);
    other.stands.set("a0", "checking");
    other.walk.look();
    await pass();
    other.walk.limited(10 * DAY);
    other.stands.clear();
    await pass(HOUR + 1000);
    other.steps();
    expect(other.opened).toEqual(["a0", "a0"]);
    world.walk.stop();
    other.walk.stop();
  });

  test("a chat parked when the clock was ahead is opened again a day after the clock was set back, not weeks later", async () => {
    const world = new World(2);
    world.stands.set("a1", "link_again");
    world.walk.look();
    await pass();
    world.steps(10);
    expect(world.opened).toEqual(["a0", "a1"]);
    // the clock goes back a month
    vi.setSystemTime(Date.now() - 30 * DAY);
    world.steps(10);
    await pass(DAY + 1000);
    world.steps(10);
    expect(world.opened).toEqual(["a0", "a1", "a1"]);
    world.walk.stop();
  });

  test("one kept as parked at a time to come is taken as parked now", async () => {
    const world = new World(1);
    world.stands.set("a0", "link_again");
    world.kept = { number: CARD, done: [], parked: [{ with: "a0", stand: "link_again", at: Date.now() + 30 * DAY }] };
    world.walk.look();
    await pass();
    world.steps(10);
    expect(world.opened).toEqual([]);
    await pass(DAY + 1000);
    world.steps(10);
    expect(world.opened).toEqual(["a0"]);
    world.walk.stop();
  });

  test("writes what it got to a few times over a walk, not once for each chat, and all of it when it stops", async () => {
    const world = new World(60);
    world.walk.look();
    await pass();
    world.steps();
    await pass();
    expect(world.noted).toBe(1);
    expect(world.writes.length).toBeLessThan(6);
    expect(world.writes.at(-1)?.done).toHaveLength(60);

    const stopped = new World(3);
    stopped.stands.set("a1", "checking").set("a2", "checking");
    stopped.walk.look();
    await pass();
    stopped.steps(10);
    // a0 is in, and written at once, the first change in a while
    expect(stopped.kept?.done).toEqual(["a0"]);
    await pass(1000);
    stopped.stands.delete("a1");
    stopped.has.add("a1");
    stopped.steps(10);
    // a1 is in a second later, which waits to be written with what comes next; a stop writes it
    expect(stopped.kept?.done).toEqual(["a0"]);
    stopped.walk.stop();
    expect(stopped.kept?.done).toEqual(["a0", "a1"]);
  });
});
