// The alert keys of the person's chats (./alert-keys.ts): who the item holds and in what order, a name the core refuses left out alone, and the keeper that
// writes the item when what it holds changed, looks again on a change and on a timer, and wipes it when this phone has no part in chats or signs out.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import {
  ALERT_GAP_MS,
  ALERT_LOOK_MS,
  ALERT_MARKS_MOST_MS,
  ALERT_MARKS_MS,
  ALERT_SETTLE_MS,
  type AlertCandidate,
  type AlertClock,
  type AlertGroup,
  type AlertGroupCandidate,
  type AlertItem,
  type AlertKeysHost,
  type AlertPerson,
  alertCandidate,
  alertGroupsOf,
  alertMarks,
  alertPeopleOf,
  isAlertName,
  keepAlertKeys,
  MAX_ALERT_GROUPS,
  MAX_ALERT_PEOPLE,
  onMarksChange,
  sealLeavingOut,
  sealTrimming,
  sealWithGroups,
} from "./alert-keys.ts";

const account = (n: number): string => encodeBase64url(new Uint8Array(32).fill(n % 256).map((byte, at) => (at === 0 ? Math.floor(n / 256) : byte)));
const identity = (n: number): Uint8Array => new Uint8Array(32).fill(200 - (n % 100));

/** A contact as this device holds them, linked, with a card held and a pin of the same identity. */
function contact(n: number, more: Partial<AlertCandidate> = {}): AlertCandidate {
  return { account: account(n), name: `Person ${n}`, held: { rotations: 0, n: 1 }, conflict: false, pin: { identity: identity(n), rotations: 0 }, ...more };
}

const names = (people: readonly AlertPerson[]): readonly string[] => people.map((person) => person.name);

describe("who the item holds", () => {
  it("holds each contact with the card held of them, the identity of their pin and their card's name", () => {
    const [person] = alertPeopleOf([contact(1, { held: { rotations: 2, n: 7 }, pin: { identity: identity(1), rotations: 2 } })], new Set());
    expect(person).toEqual({
      account: new Uint8Array(32).fill(1).map((byte, at) => (at === 0 ? 0 : byte)),
      identity: identity(1),
      rotations: 2,
      n: 7,
      name: "Person 1",
    });
  });

  it("leaves out whom the person blocked, and whoever an alert couldn't name truly", () => {
    const people = alertPeopleOf(
      [
        contact(1),
        contact(2),
        contact(3, { name: undefined }),
        contact(4, { name: " Padded" }),
        contact(5, { name: "e\u0301" }),
        contact(6, { held: undefined }),
        contact(7, { conflict: true }),
        contact(8, { pin: undefined }),
        contact(9, { pin: { identity: identity(9), rotations: 1 } }),
        contact(10, { pin: { identity: new Uint8Array(31), rotations: 0 } }),
        contact(11, { held: { rotations: 0, n: 0 } }),
        { ...contact(12), account: "short" },
        contact(1, { name: "Again" }),
        // the same 32 bytes spelled another way: the last character's spare bits set
        { ...contact(1, { name: "Again, spelled otherwise" }), account: `${account(1).slice(0, 42)}${String.fromCharCode(account(1).charCodeAt(42) + 1)}` },
      ],
      new Set([account(2)]),
    );
    expect(names(people)).toEqual(["Person 1"]);
  });

  it("puts those the person wrote with last first, and past 1,000 keeps them", () => {
    const candidates = Array.from({ length: MAX_ALERT_PEOPLE + 5 }, (_, at) => contact(at + 1));
    const lastAt = new Map([
      [account(1003), 50],
      [account(1004), 70],
      [account(2), 60],
    ]);
    const people = alertPeopleOf(candidates, new Set(), lastAt);
    expect(people).toHaveLength(MAX_ALERT_PEOPLE);
    expect(names(people).slice(0, 4)).toEqual(["Person 1004", "Person 2", "Person 1003", "Person 1"]);
    // the last of those never written with go: the order they came in decides among them
    expect(names(people)).not.toContain("Person 1005");
    expect(names(people).at(-1)).toBe("Person 998");
  });

  it("reads a contact from their record, the card held under its link and the pin's check, and takes a pin's identity only where the pin is theirs", () => {
    const body = { account: account(1), card: { name: "Sam" } };
    const held = { held: { rotations: 1, n: 3 }, conflict: false };
    const theirs = {
      ok: true as const,
      contact: new Uint8Array(32).fill(1).map((byte, at) => (at === 0 ? 0 : byte)),
      n: 4,
      line: new Uint8Array(32),
      epoch: 1,
    };
    expect(alertCandidate(body, held, { ...theirs, identity: identity(1), rotations: 1 })).toEqual({
      account: account(1),
      name: "Sam",
      held: { rotations: 1, n: 3 },
      conflict: false,
      pin: { identity: identity(1), rotations: 1 },
    });
    expect(alertCandidate(body, held, { ...theirs, contact: new Uint8Array(32).fill(9), identity: identity(1) }).pin).toBeUndefined();
    expect(alertCandidate(body, { conflict: true }, { ok: false, code: "bad_signature" })).toEqual({ account: account(1), name: "Sam", conflict: true });
  });

  it("takes the names the core takes on a card, and no other", () => {
    expect(["Sam", "사이", "Ana Ruiz", "x".repeat(64)].every(isAlertName)).toBe(true);
    expect(["", " Sam", "Sam ", "x".repeat(65), "a\u200bb", "e\u0301"].some(isAlertName)).toBe(false);
  });

  it("marks what the item would hold: the same for the same people under the same card, other for any change", () => {
    const card = new Uint8Array([1, 2, 3]);
    const people = alertPeopleOf([contact(1), contact(2)], new Set());
    expect(alertMarks(card, people)).toBe(alertMarks(card, alertPeopleOf([contact(1), contact(2)], new Set())));
    expect(alertMarks(card, people)).not.toBe(alertMarks(new Uint8Array([1, 2, 4]), people));
    expect(alertMarks(card, people)).not.toBe(alertMarks(card, alertPeopleOf([contact(1), contact(2, { name: "Renamed" })], new Set())));
    expect(alertMarks(card, people)).not.toBe(alertMarks(card, alertPeopleOf([contact(1), contact(2, { held: { rotations: 0, n: 2 } })], new Set())));
  });
});

describe("sealing, leaving out whom the core refuses", () => {
  const people = alertPeopleOf(
    Array.from({ length: 9 }, (_, at) => contact(at + 1)),
    new Set(),
  );
  /** The core's stand-in: refuses with `invalid_object` any item that holds one of `bad`, and seals the rest as their names. */
  const sealer = (bad: readonly string[], code = "invalid_object") => {
    const asked: number[] = [];
    const seal = async (given: readonly AlertPerson[]) => {
      asked.push(given.length);
      return given.some((person) => bad.includes(person.name))
        ? { ok: false as const, code }
        : { ok: true as const, sealed: new TextEncoder().encode(names(given).join(",")) };
    };
    return { seal, asked };
  };
  const text = (sealed: Uint8Array | undefined) => (sealed === undefined ? undefined : new TextDecoder().decode(sealed));

  it("seals everyone at once when the core takes them", async () => {
    const { seal, asked } = sealer([]);
    expect(text(await sealLeavingOut(people, seal))).toBe(names(people).join(","));
    expect(asked).toEqual([9]);
  });

  it("finds each one refused and seals the others with their names", async () => {
    const { seal } = sealer(["Person 3", "Person 8"]);
    expect(text(await sealLeavingOut(people, seal))).toBe(
      names(people)
        .filter((name) => name !== "Person 3" && name !== "Person 8")
        .join(","),
    );
  });

  it("stops at once when an item of nobody is refused too: that is no person's fault", async () => {
    const asked: number[] = [];
    const refusing = async (given: readonly AlertPerson[]) => {
      asked.push(given.length);
      return { ok: false as const, code: "invalid_object" };
    };
    expect(await sealLeavingOut(people, refusing)).toBeUndefined();
    // all, a half, a quarter, an eighth, one, then nobody, and no more
    expect(asked).toEqual([9, 5, 3, 2, 1, 0]);
  });

  it("seals nothing for any other refusal", async () => {
    expect(await sealLeavingOut(people, sealer(["Person 3"], "unknown_key").seal)).toBeUndefined();
  });
});

/** A clock the test turns by hand. */
function handClock() {
  let now = 0;
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  const clock: AlertClock = {
    now: () => now,
    later: (ms, run) => {
      const timer = { at: now + ms, run, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
  };
  const turn = async (ms: number) => {
    const until = now + ms;
    for (;;) {
      const next = timers.filter((timer) => timer.live && timer.at <= until).sort((one, two) => one.at - two.at)[0];
      if (next === undefined) {
        break;
      }
      next.live = false;
      now = next.at;
      next.run();
      await settle();
    }
    now = until;
    await settle();
  };
  return { clock, turn };
}

const settle = async () => {
  for (let at = 0; at < 50; at += 1) {
    await Promise.resolve();
  }
};

/** The key module's stand-in: its key, what it keeps, and what it was asked. */
function fakeHost() {
  const state = { key: new Uint8Array(65).fill(4) as Uint8Array | undefined, kept: [] as string[], wipes: 0 };
  const host: AlertKeysHost = {
    key: async () => state.key,
    keep: async (sealed) => {
      state.kept.push(new TextDecoder().decode(sealed));
    },
    wipe: () => {
      state.wipes += 1;
    },
  };
  return { host, state };
}

/** What the source gives, which a test changes. */
function fakeSource() {
  const listeners = new Set<() => void>();
  const state = { item: "one" as string | "none" | undefined, asked: 0, sealed: 0 };
  const itemOf = (marks: string): AlertItem => ({
    marks,
    seal: async (pk) => {
      state.sealed += 1;
      return marks === "refused" ? undefined : new TextEncoder().encode(`${marks} to ${pk[0]}`);
    },
  });
  const source = {
    item: async () => {
      state.asked += 1;
      return state.item === undefined || state.item === "none" ? state.item : itemOf(state.item);
    },
    onChange: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const change = () => {
    for (const listener of listeners) {
      listener();
    }
  };
  return { source, state, change, listeners };
}

describe("the groups the item holds (crypto objects rule 388)", () => {
  const bytesOf = (n: number): Uint8Array => new Uint8Array(32).fill(n % 256).map((byte, at) => (at === 0 ? Math.floor(n / 256) : byte));
  const chatOf = (n: number): string => `g.${encodeBase64url(new Uint8Array(16).fill(n))}`;
  const keyed = (n: number) => ({ identity: identity(n), rotations: 0, n: 1 });
  function group(n: number, more: Partial<AlertGroupCandidate> = {}): AlertGroupCandidate {
    const members = [
      { account: bytesOf(1) },
      { account: bytesOf(2), known: keyed(2), name: "Sam" },
      { account: bytesOf(n + 100), known: keyed(n), name: "Kim" },
    ];
    return { chat: chatOf(n), state: "member", name: `Group ${n}`, at: n, alerts: "all", hidden: false, members, ...more };
  }
  const people = alertPeopleOf([contact(1)], new Set());

  it("holds a member who is no contact with the keys the log gave and their own name, and a contact by their account alone", () => {
    const [held] = alertGroupsOf([group(1)], people, new Set([account(1)]), new Set());
    expect(held).toEqual({
      chat: chatOf(1),
      name: "Group 1",
      members: [{ account: bytesOf(1) }, { account: bytesOf(2), known: keyed(2), name: "Sam" }, { account: bytesOf(101), known: keyed(1), name: "Kim" }],
    });
  });

  it("never gives keys or a name for a contact who isn't among the people, nor for anyone blocked: their alerts draw the fixed words", () => {
    const [held] = alertGroupsOf([group(1)], [], new Set([account(2)]), new Set([encodeBase64url(bytesOf(101))]));
    expect(held?.members).toEqual([{ account: bytesOf(1) }, { account: bytesOf(2) }, { account: bytesOf(101) }]);
  });

  it("leaves out a group the person turned off, hid, isn't a member of, or whose name this phone hasn't opened; a mentions group stays", () => {
    const groups = alertGroupsOf(
      [
        group(1, { alerts: "off" }),
        group(2, { hidden: true }),
        group(3, { state: "invited" }),
        group(4, { state: "out" }),
        group(5, { name: undefined }),
        group(6, { name: " padded" }),
        group(7, { alerts: "mentions" }),
        group(8, { chat: "d.not-a-group" }),
        group(7, { name: "Again" }),
      ],
      people,
      new Set(),
      new Set(),
    );
    expect(groups.map(({ name }) => name)).toEqual(["Group 7"]);
  });

  it("keeps the 50 active last, those first, and leaves out a name of another form, a member twice and past 20", () => {
    const many = Array.from({ length: 60 }, (_, at) => group(at + 1));
    const groups = alertGroupsOf(many, people, new Set(), new Set());
    expect(groups).toHaveLength(MAX_ALERT_GROUPS);
    expect(groups[0]?.name).toBe("Group 60");
    expect(groups.at(-1)?.name).toBe("Group 11");
    const crowded = group(1, {
      members: [
        { account: bytesOf(3), known: keyed(3), name: "\u0007" },
        { account: bytesOf(3) },
        ...Array.from({ length: 25 }, (_, at) => ({ account: bytesOf(at + 10) })),
      ],
    });
    const [held] = alertGroupsOf([crowded], people, new Set(), new Set());
    expect(held?.members).toHaveLength(20);
    expect(held?.members[0]).toEqual({ account: bytesOf(3), known: keyed(3) });
  });

  it("leaves out the members of the groups least recently active first, one group at a time, until the core takes the item", async () => {
    const groups = alertGroupsOf([group(1), group(2), group(3)], people, new Set(), new Set());
    const tried: (readonly AlertGroup[])[] = [];
    const sealed = await sealTrimming(groups, async (given) => {
      tried.push(given);
      return given.filter(({ members }) => members.length > 0).length > 1 ? { ok: false, code: "too_large" } : { ok: true, sealed: new Uint8Array([1]) };
    });
    expect(sealed).toEqual({ ok: true, sealed: new Uint8Array([1]) });
    expect(tried.map((given) => given.map(({ members }) => members.length))).toEqual([
      [3, 3, 3],
      [3, 3, 0],
      [3, 0, 0],
    ]);
    // every group keeps its name, and another refusal ends it
    expect(tried.at(-1)?.map(({ name }) => name)).toEqual(["Group 3", "Group 2", "Group 1"]);
    expect(await sealTrimming(groups, async () => ({ ok: false, code: "invalid_object" }))).toEqual({ ok: false, code: "invalid_object" });
    expect(await sealTrimming(groups, async () => ({ ok: false, code: "too_large" }))).toEqual({ ok: false, code: "too_large" });
  });

  it("knows a contact or someone blocked by their account's bytes, as the people are known, and a text that names no account names nobody", () => {
    const canonical = encodeBase64url(bytesOf(101));
    // spare bits set in the last character: the decoder takes no such spelling, so it can't stand for anybody's bytes
    const spelled = `${canonical.slice(0, 42)}${String.fromCharCode(canonical.charCodeAt(42) + 1)}`;
    for (const [known, barred] of [
      [new Set([canonical]), new Set<string>()],
      [new Set<string>(), new Set([canonical])],
    ] as const) {
      const [held] = alertGroupsOf([group(1)], people, known, barred);
      expect(held?.members.find((member) => encodeBase64url(member.account) === canonical)).toEqual({ account: bytesOf(101) });
    }
    const [unnamed] = alertGroupsOf([group(1)], people, new Set([spelled]), new Set([spelled, "short"]));
    expect(unnamed?.members.find((member) => encodeBase64url(member.account) === canonical)).toEqual({ account: bytesOf(101), known: keyed(1), name: "Kim" });
  });

  it("seals what the core takes of the people and the groups in few seals: a bad group costs no person, a bad person no group", async () => {
    const groups = alertGroupsOf([group(1), group(2), group(3)], people, new Set(), new Set());
    const many = alertPeopleOf([...Array.from({ length: 200 }, (_, at) => contact(at + 1))], new Set());
    let seals = 0;
    const sealing =
      (badGroup: string | undefined, badPerson: string | undefined) =>
      async (
        given: readonly AlertPerson[],
        kept: readonly AlertGroup[],
      ): Promise<{ readonly ok: true; readonly sealed: Uint8Array } | { readonly ok: false; readonly code: string }> => {
        seals += 1;
        const refused = kept.some(({ name }) => name === badGroup) || given.some(({ name }) => name === badPerson);
        return refused
          ? { ok: false, code: "invalid_object" }
          : { ok: true, sealed: new Uint8Array([given.length, ...kept.map(({ name }) => Number(name.slice(6)))]) };
      };
    // nothing wrong: one seal
    expect(await sealWithGroups(many, groups, sealing(undefined, undefined))).toEqual(new Uint8Array([200, 3, 2, 1]));
    expect(seals).toBe(1);
    // one bad group: the people held as they are, the groups least recently active left out one after another, no more than a seal for each group and two
    seals = 0;
    expect(await sealWithGroups(many, groups, sealing("Group 2", undefined))).toEqual(new Uint8Array([200, 3]));
    expect(seals).toBeLessThanOrEqual(groups.length + 2);
    seals = 0;
    expect(await sealWithGroups(many, groups, sealing("Group 3", undefined))).toEqual(new Uint8Array([200]));
    expect(seals).toBeLessThanOrEqual(groups.length + 2);
    // one bad person: found with the groups kept
    seals = 0;
    expect(await sealWithGroups(many, groups, sealing(undefined, "Person 7"))).toEqual(new Uint8Array([199, 3, 2, 1]));
    expect(seals).toBeLessThan(40);
    // both: the person found, and the groups given up
    expect(await sealWithGroups(many, groups, sealing("Group 1", "Person 7"))).toEqual(new Uint8Array([199]));
  });

  it("tells the keeper once a burst of changes has passed, and only when the groups' marks moved", () => {
    let marks = "a";
    let heard: (() => void) | undefined;
    const waits: { ms: number; run: () => void; cancelled: boolean }[] = [];
    const later = (ms: number, run: () => void) => {
      const wait = { ms, run, cancelled: false };
      waits.push(wait);
      return () => {
        wait.cancelled = true;
      };
    };
    const told = vi.fn();
    const stop = onMarksChange(
      (listener) => {
        heard = listener;
        return () => {
          heard = undefined;
        };
      },
      () => marks,
      told,
      later,
    );
    const fire = () => {
      for (const each of waits.filter((wait) => !wait.cancelled)) {
        each.cancelled = true;
        each.run();
      }
    };
    heard?.();
    fire();
    expect(told).not.toHaveBeenCalled();
    marks = "b";
    heard?.();
    heard?.();
    // one wait for the burst's end, and one for the most a burst waits
    expect(
      waits
        .filter((each) => !each.cancelled)
        .map(({ ms }) => ms)
        .sort(),
    ).toEqual([ALERT_MARKS_MS, ALERT_MARKS_MOST_MS].sort());
    fire();
    expect(told).toHaveBeenCalledTimes(1);
    stop();
    expect(heard).toBeUndefined();
  });

  it("tells the keeper within 5 s of the first change, however steadily changes go on", () => {
    let marks = "a";
    let heard: (() => void) | undefined;
    let now = 0;
    const waits: { at: number; run: () => void; cancelled: boolean }[] = [];
    const later = (ms: number, run: () => void) => {
      const wait = { at: now + ms, run, cancelled: false };
      waits.push(wait);
      return () => {
        wait.cancelled = true;
      };
    };
    const until = (time: number) => {
      now = time;
      for (const each of waits.filter((wait) => !wait.cancelled && wait.at <= time)) {
        each.cancelled = true;
        each.run();
      }
    };
    const told = vi.fn();
    onMarksChange(
      (listener) => {
        heard = listener;
        return () => undefined;
      },
      () => marks,
      told,
      later,
    );
    // a change every 500 ms: the 1 s wait never ends on its own
    for (let at = 0; at < ALERT_MARKS_MOST_MS; at += 500) {
      until(at);
      marks = `m${at}`;
      heard?.();
    }
    expect(told).not.toHaveBeenCalled();
    until(ALERT_MARKS_MOST_MS);
    expect(told).toHaveBeenCalledTimes(1);
  });

  it("marks a group's change, and an item with no group as it was marked before groups", () => {
    const card = new Uint8Array([9]);
    const [one] = alertGroupsOf([group(1)], people, new Set(), new Set());
    expect(alertMarks(card, people, [])).toBe(alertMarks(card, people));
    expect(alertMarks(card, people, one === undefined ? [] : [one])).not.toBe(alertMarks(card, people));
    const renamed = one === undefined ? [] : [{ ...one, name: "Renamed" }];
    expect(alertMarks(card, people, renamed)).not.toBe(alertMarks(card, people, one === undefined ? [] : [one]));
  });
});

describe("the keeper", () => {
  it("writes the item at once, and again only when what it holds changed or the key is another", async () => {
    const { host, state } = fakeHost();
    const { source, state: given } = fakeSource();
    const { clock } = handClock();
    const keeper = keepAlertKeys(host, source, undefined, clock);
    await settle();
    expect(state.kept).toEqual(["one to 4"]);
    keeper.refresh();
    await settle();
    expect([state.kept, given.asked, given.sealed]).toEqual([["one to 4"], 2, 1]);
    given.item = "two";
    keeper.refresh();
    await settle();
    state.key = new Uint8Array(65).fill(5);
    keeper.refresh();
    await settle();
    expect(state.kept).toEqual(["one to 4", "two to 4", "two to 5"]);
  });

  it("wipes the item once the phone has no part in chats, writes nothing while it can't be told, and says when the core refused", async () => {
    const { host, state } = fakeHost();
    const { source, state: given } = fakeSource();
    const report = vi.fn();
    given.item = undefined;
    const keeper = keepAlertKeys(host, source, report, handClock().clock);
    await settle();
    expect([state.kept, state.wipes]).toEqual([[], 0]);
    given.item = "none";
    keeper.refresh();
    await settle();
    expect(state.wipes).toBe(1);
    given.item = "refused";
    keeper.refresh();
    await settle();
    keeper.refresh();
    await settle();
    expect([state.kept, report.mock.calls]).toEqual([[], [["seal"]]]);
  });

  it("writes nothing where the build has no key for it", async () => {
    const { host, state } = fakeHost();
    state.key = undefined;
    const { source, state: given } = fakeSource();
    keepAlertKeys(host, source, undefined, handClock().clock);
    await settle();
    expect([state.kept, given.sealed]).toEqual([[], 0]);
  });

  it("looks again once a burst of changes is over, never sooner than a minute after the last look, and every 30 minutes", async () => {
    const { host } = fakeHost();
    const { source, state: given, change } = fakeSource();
    const { clock, turn } = handClock();
    keepAlertKeys(host, source, undefined, clock);
    await settle();
    expect(given.asked).toBe(1);
    change();
    change();
    await turn(ALERT_SETTLE_MS);
    expect(given.asked).toBe(1);
    await turn(ALERT_GAP_MS - ALERT_SETTLE_MS);
    expect(given.asked).toBe(2);
    change();
    await turn(ALERT_SETTLE_MS - 1);
    change();
    await turn(ALERT_SETTLE_MS - 1);
    expect(given.asked).toBe(2);
    await turn(ALERT_GAP_MS);
    expect(given.asked).toBe(3);
    await turn(ALERT_LOOK_MS);
    expect(given.asked).toBe(4);
  });

  it("stops hearing changes and looking when stopped, and keeps the item", async () => {
    const { host, state } = fakeHost();
    const { source, state: given, listeners } = fakeSource();
    const { clock, turn } = handClock();
    const keeper = keepAlertKeys(host, source, undefined, clock);
    await settle();
    keeper.stop();
    await turn(ALERT_LOOK_MS * 2);
    keeper.refresh();
    await settle();
    expect([given.asked, listeners.size, state.wipes]).toEqual([1, 0, 0]);
  });

  it("wipes at sign-out now and once more after a write under way, which then keeps nothing", async () => {
    const { host, state } = fakeHost();
    const { source } = fakeSource();
    let letKeyGo: (() => void) | undefined;
    host.key = () =>
      new Promise((resolve) => {
        letKeyGo = () => resolve(new Uint8Array(65).fill(4));
      });
    const keeper = keepAlertKeys(host, source, undefined, handClock().clock);
    await settle();
    keeper.wipe();
    expect(state.wipes).toBe(1);
    letKeyGo?.();
    await settle();
    expect([state.kept, state.wipes]).toEqual([[], 2]);
  });

  it("keeps nothing that the core sealed after a wipe, when it answers the seal later", async () => {
    const { host, state } = fakeHost();
    let letSealGo: (() => void) | undefined;
    const source = {
      item: async (): Promise<AlertItem> => ({
        marks: "one",
        // the core answers the seal only when the test lets it, as a browser's key page answers by `postMessage`
        seal: () =>
          new Promise<Uint8Array | undefined>((resolve) => {
            letSealGo = () => resolve(new TextEncoder().encode("one to 4"));
          }),
      }),
    };
    const keeper = keepAlertKeys(host, source, undefined, handClock().clock);
    await settle();
    expect(letSealGo).toBeDefined();
    keeper.wipe();
    letSealGo?.();
    await settle();
    expect(state.kept).toEqual([]);
  });
});
