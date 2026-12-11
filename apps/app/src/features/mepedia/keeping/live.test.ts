// A signed-in build's "What Sylo keeps", driven the way the app drives it: src/core's real chat store over a socket that never touches
// the network, a pretend Sylo on its far end that answers the keeping frames as the edge does (../noted/pretend), and the live holder
// the screen draws (./live). What a person would read is taken from that holder's state; nothing draws.
import { type ClientFrame, KEEPING_MINOR, TURN_NAMES_MINOR } from "@sylo/protocol/client/frames";
import { DEFAULT_KEEPING, type KeepingSetting, MAX_LEFT_OUT, MAX_LEFT_OUT_BYTES, MAX_LEFT_OUT_TOPIC } from "@sylo/protocol/client/keeping";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ChatStore } from "../../../core/chat/store";
import { type PretendOptions, PretendSylo } from "../noted/pretend";
import { LiveKeeping, READ_GRACE_MS, SLOW_MS, STARTS_OVER } from "./live";
import type { KeepingShown, KeepingState } from "./source";

const AT = Date.UTC(2026, 9, 13, 9, 41, 0);
const MINUTE = 60_000;
const HEALTH: KeepingSetting = { remember: true, say: true, leaveOut: ["health"] };

/** A chat on a pretend Sylo, not yet started. */
function chatOn(sylo: PretendSylo) {
  let ids = 0;
  return new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => sylo.socket(),
    newId: () => `msg-${++ids}`,
    random: () => 0.5,
    now: () => Date.now(),
  });
}

/** A signed-in session: the chat connected, the live holder linked and watched. */
async function signedIn(options: Partial<PretendOptions> = {}, open = true) {
  const sylo = new PretendSylo({ now: () => Date.now(), ...options });
  const chat = chatOn(sylo);
  let ops = 0;
  const live = new LiveKeeping({ newId: () => `op-${++ops}` });
  live.link(chat);
  const states: KeepingState[] = [];
  live.subscribe(() => states.push(live.getState()));
  chat.start();
  await vi.waitFor(() => expect(sylo.latest).toBeDefined());
  // waiting moved the clock on: every test starts from the same moment
  vi.setSystemTime(AT);
  if (open) sylo.latest?.open();
  const state = () => live.getState();
  const shown = (): KeepingShown => {
    const drawn = state().shown;
    if (drawn === undefined) throw new Error("no setting is shown");
    return drawn;
  };
  const sent = () => sylo.askedKeeping;
  /** The connection is lost and opens again, as after a moment in the background. */
  const reconnect = async () => {
    const before = sylo.latest;
    before?.drop();
    await vi.advanceTimersByTimeAsync(600);
    await vi.waitFor(() => expect(sylo.latest).not.toBe(before));
    sylo.latest?.open();
  };
  return { sylo, chat, live, does: live.does, state, states, shown, sent, reconnect };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date", "queueMicrotask"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("reading the setting", () => {
  test("shows the setting your Sylo keeps: the one that holds until any is set, then the one set, with when", async () => {
    const never = await signedIn();
    expect(never.state()).toEqual({ status: "ready", shown: { setting: DEFAULT_KEEPING } });
    const set = await signedIn({ keeping: { remember: false, leaveOut: ["health", "work gossip"], version: 4 } });
    expect(set.state()).toEqual({ status: "ready", shown: { setting: { remember: false, say: true, leaveOut: ["health", "work gossip"] }, at: AT } });
    // nothing was asked of your Sylo to read it: the setting comes with the sync
    expect(set.sent()).toEqual([]);
  });

  test("shows its bones while the setting is on its way, then says it isn't connected, and shows the setting once it is", async () => {
    const t = await signedIn({ keeping: HEALTH }, false);
    expect(t.state()).toEqual({ status: "loading" });
    await vi.advanceTimersByTimeAsync(READ_GRACE_MS - 100);
    expect(t.state().status).toBe("loading");
    await vi.advanceTimersByTimeAsync(200);
    expect(t.state()).toEqual({ status: "offline" });
    t.sylo.latest?.open();
    expect(t.state()).toMatchObject({ status: "ready", shown: { setting: HEALTH } });
  });

  test("a sealed Sylo without keys sends no setting: locked, with nothing shown, and the setting once keys come", async () => {
    const t = await signedIn({ sealed: true, keeping: HEALTH });
    expect(t.state()).toEqual({ status: "locked" });
    // however long it stays sealed, it is sealed: not a setting that never came
    await vi.advanceTimersByTimeAsync(READ_GRACE_MS * 3);
    expect(t.state()).toEqual({ status: "locked" });
    t.sylo.unseal();
    expect(t.state()).toMatchObject({ status: "ready", shown: { setting: HEALTH } });
  });

  test("a Sylo from before the setting has none: older, with nothing shown, however long", async () => {
    const t = await signedIn({ minor: KEEPING_MINOR - 1, keeping: HEALTH });
    expect(t.state()).toEqual({ status: "older" });
    await vi.advanceTimersByTimeAsync(READ_GRACE_MS * 3);
    expect(t.state()).toEqual({ status: "older" });
  });

  test("a setting that never comes on an open connection ends in words, never in bones", async () => {
    const t = await signedIn({ withholdsKeeping: true });
    expect(t.state()).toEqual({ status: "loading" });
    await vi.advanceTimersByTimeAsync(READ_GRACE_MS + 50);
    expect(t.state()).toEqual({ status: "silent" });
  });

  test("a setting is waited for from when its connection opened, however long the connection took to open", async () => {
    const t = await signedIn({ withholdsKeeping: true }, false);
    await vi.advanceTimersByTimeAsync(READ_GRACE_MS - 2000);
    expect(t.state()).toEqual({ status: "loading" });
    t.sylo.latest?.open();
    await vi.advanceTimersByTimeAsync(3000);
    // open for three seconds: its setting is still on its way, not one your Sylo never sent
    expect(t.state()).toEqual({ status: "loading" });
    await vi.advanceTimersByTimeAsync(READ_GRACE_MS - 3000 + 50);
    expect(t.state()).toEqual({ status: "silent" });
  });

  test("a connection that comes back after a while is checked first: the setting last read is not called one that never came", async () => {
    const t = await signedIn({ keeping: HEALTH });
    const before = t.shown();
    const seen: string[] = [];
    t.live.subscribe(() => seen.push(t.state().status));
    t.sylo.latest?.drop();
    await vi.advanceTimersByTimeAsync(READ_GRACE_MS + 500);
    expect(t.state()).toEqual({ status: "offline", shown: before });
    t.sylo.latest?.open();
    expect(t.state()).toEqual({ status: "ready", shown: before });
    expect(seen).not.toContain("silent");
  });

  test("a setting your Sylo can't read is never shown as one: what is shown is what setting it again would write, marked so", async () => {
    const t = await signedIn({ keeping: { unavailable: true, version: 3 } });
    expect(t.state()).toEqual({ status: "unavailable", shown: { setting: STARTS_OVER, anew: "fresh" } });
    // and that starts with remembering off: your Sylo adds nothing while the setting can't be read, and goes on adding nothing
    expect(STARTS_OVER).toEqual({ remember: false, say: true, leaveOut: [] });
  });

  test("a lost connection keeps the setting last read on screen, as last read, and nothing can be changed", async () => {
    const t = await signedIn({ keeping: HEALTH });
    const before = t.shown();
    t.sylo.latest?.drop();
    // between a restart's quick reconnects it is only being checked
    expect(t.state()).toEqual({ status: "checking", shown: before });
    t.does.change(before, { kind: "remember", on: false });
    expect(t.sent()).toEqual([]);
    expect(t.state().failed).toBeUndefined();
    // and lost for good, it says so
    for (let i = 0; i < 6; i += 1) {
      await vi.advanceTimersByTimeAsync(20_000);
      t.sylo.latest?.drop();
    }
    expect(t.state()).toEqual({ status: "offline", shown: before });
    t.does.change(before, { kind: "remember", on: false });
    expect(t.sent()).toEqual([]);
  });

  test("a connection that comes back shows the setting as it is by then", async () => {
    const t = await signedIn({ keeping: HEALTH });
    t.sylo.latest?.drop();
    // changed on another device while this one was away
    t.sylo.elsewhereSets({ remember: false });
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.open();
    expect(t.state()).toMatchObject({ status: "ready", shown: { setting: { remember: false, say: true, leaveOut: ["health"] } } });
    expect(t.state().said).toEqual({ seq: 1, kind: "moved" });
  });

  test("a change made on another device arrives while the page is open, and is said once", async () => {
    const t = await signedIn({ keeping: HEALTH });
    const before = t.shown();
    t.sylo.elsewhereSets({ leaveOut: ["health", "money"] });
    expect(t.state()).toMatchObject({ status: "ready", shown: { setting: { leaveOut: ["health", "money"] } }, said: { seq: 1, kind: "moved" } });
    expect(t.shown()).not.toBe(before);
    t.sylo.elsewhereSets({ say: false });
    expect(t.state().said).toEqual({ seq: 2, kind: "moved" });
    // the same setting again under a later version is nothing new to read, though a change from here names the later version
    const same = t.shown();
    t.sylo.elsewhereSets({});
    expect(t.state().said).toEqual({ seq: 2, kind: "moved" });
    expect(t.shown()).not.toBe(same);
    expect(t.shown().setting).toEqual(same.setting);
  });

  test("draws the same setting as the same object, so a press is known to be on what is shown", async () => {
    const t = await signedIn({ keeping: HEALTH });
    const before = t.shown();
    await t.reconnect();
    expect(t.shown()).toBe(before);
  });

  test("lets go of a setting read from a newer Sylo when the one reached is from before the setting", async () => {
    const t = await signedIn({ keeping: { remember: false, say: false, leaveOut: ["health"] } });
    expect(t.live.says).toBe(false);
    // the edge is rolled back: the next connection's welcome speaks the minor before
    t.sylo.minor = KEEPING_MINOR - 1;
    await t.reconnect();
    expect(t.state()).toEqual({ status: "older" });
    expect(t.live.says).toBe(true);
  });
});

describe("changing the setting", () => {
  const frame = (opId: string, keeping: KeepingSetting, version: number): ClientFrame => ({
    type: "keeping_set",
    opId,
    keeping: { remember: keeping.remember, say: keeping.say, leaveOut: [...keeping.leaveOut] },
    version,
  });

  test("sends each change as the whole setting, from the version the setting shown was read at", async () => {
    const t = await signedIn({ keeping: { ...HEALTH, version: 4 } });
    t.does.change(t.shown(), { kind: "remember", on: false });
    t.does.change(t.shown(), { kind: "say", on: false });
    t.does.change(t.shown(), { kind: "leave", topic: "work gossip" });
    t.does.change(t.shown(), { kind: "allow", topic: "health" });
    expect(t.sent()).toEqual([
      frame("op-1", { remember: false, say: true, leaveOut: ["health"] }, 4),
      frame("op-2", { remember: false, say: false, leaveOut: ["health"] }, 5),
      frame("op-3", { remember: false, say: false, leaveOut: ["health", "work gossip"] }, 6),
      frame("op-4", { remember: false, say: false, leaveOut: ["work gossip"] }, 7),
    ]);
    expect(t.sylo.keeping).toEqual({ version: 8, setting: { remember: false, say: false, leaveOut: ["work gossip"] } });
    expect(t.state()).toMatchObject({ status: "ready", shown: { setting: { remember: false, say: false, leaveOut: ["work gossip"] } } });
    expect(t.state().failed).toBeUndefined();
  });

  test("keeps a topic as your Sylo would: one space between its words, none at its ends, a typed apostrophe as the plain one", async () => {
    const t = await signedIn();
    t.does.change(t.shown(), { kind: "leave", topic: "  My   sister’s\n  plans " });
    expect(t.sent()).toEqual([frame("op-1", { remember: true, say: true, leaveOut: ["My sister's plans"] }, 0)]);
    expect(t.shown().setting.leaveOut).toEqual(["My sister's plans"]);
  });

  test("shows what was pressed as on its way, and the setting as it was, until your Sylo answers", async () => {
    const t = await signedIn({ keeping: HEALTH });
    t.sylo.hold = true;
    const before = t.shown();
    t.does.change(before, { kind: "remember", on: false });
    expect(t.state()).toEqual({ status: "ready", shown: before, doing: { change: { kind: "remember", on: false } } });
    expect(t.shown().setting.remember).toBe(true);
    t.sylo.release();
    expect(t.state()).toEqual({
      status: "ready",
      shown: { setting: { remember: false, say: true, leaveOut: ["health"] }, at: AT },
      said: { seq: 1, kind: "done", change: { kind: "remember", on: false } },
    });
  });

  test("takes one change at a time: a press while one is on its way asks nothing", async () => {
    const t = await signedIn({ keeping: HEALTH });
    t.sylo.hold = true;
    t.does.change(t.shown(), { kind: "remember", on: false });
    t.does.change(t.shown(), { kind: "remember", on: false });
    t.does.change(t.shown(), { kind: "say", on: false });
    t.does.change(t.shown(), { kind: "leave", topic: "money" });
    expect(t.sent()).toHaveLength(1);
    t.sylo.release();
    expect(t.shown().setting).toEqual({ remember: false, say: true, leaveOut: ["health"] });
    // and once it is answered the next is taken
    t.sylo.hold = false;
    t.does.change(t.shown(), { kind: "say", on: false });
    expect(t.sent()).toHaveLength(2);
  });

  test("asks nothing for a change that changes nothing: a switch already there, a topic that isn't on the list", async () => {
    const t = await signedIn({ keeping: HEALTH });
    t.does.change(t.shown(), { kind: "remember", on: true });
    t.does.change(t.shown(), { kind: "say", on: true });
    t.does.change(t.shown(), { kind: "allow", topic: "money" });
    expect(t.sent()).toEqual([]);
    expect(t.state()).toEqual({ status: "ready", shown: t.shown() });
  });

  test("sends no topic your Sylo would refuse, and says which rule it breaks", async () => {
    const t = await signedIn({ keeping: HEALTH });
    const refused = (topic: string) => {
      t.does.change(t.shown(), { kind: "leave", topic });
      return t.state().failed;
    };
    expect(refused("   ")).toEqual({ change: { kind: "leave", topic: "   " }, why: "topic_empty" });
    expect(refused("x".repeat(MAX_LEFT_OUT_TOPIC + 1))?.why).toBe("topic_too_long");
    expect(refused("x".repeat(MAX_LEFT_OUT_TOPIC))).toBeUndefined();
    for (const topic of ["Dr. Patel", "health!", "a/b", "-health", "'health", "“health”", "health:", "h​ealth", "ǃhealth", "heʹalth"]) {
      expect(refused(topic)?.why, topic).toBe("topic_characters");
    }
    expect(refused("HEALTH")?.why).toBe("topic_twice");
    // only the one topic that could be kept was sent
    expect(t.sent()).toHaveLength(1);
    expect(t.shown().setting.leaveOut).toEqual(["health", "x".repeat(MAX_LEFT_OUT_TOPIC)]);
  });

  test("a list that holds as many topics as it may takes no more, and neither does one whose topics are as long as they may be together", async () => {
    const eight = Array.from({ length: MAX_LEFT_OUT }, (_, i) => `topic ${i + 1}`);
    const many = await signedIn({ keeping: { leaveOut: eight } });
    many.does.change(many.shown(), { kind: "leave", topic: "one more" });
    expect(many.state().failed).toEqual({ change: { kind: "leave", topic: "one more" }, why: "too_many" });
    // full before its last place is taken: by the length of what it holds
    const long = Array.from({ length: MAX_LEFT_OUT_BYTES / MAX_LEFT_OUT_TOPIC }, (_, i) => `${i}`.padEnd(MAX_LEFT_OUT_TOPIC, "x"));
    expect(long.length).toBeLessThan(MAX_LEFT_OUT);
    const full = await signedIn({ keeping: { leaveOut: long } });
    full.does.change(full.shown(), { kind: "leave", topic: "a" });
    expect(full.state().failed).toEqual({ change: { kind: "leave", topic: "a" }, why: "too_long_together" });
    expect([...many.sent(), ...full.sent()]).toEqual([]);
    // removing one makes room
    full.does.change(full.shown(), { kind: "allow", topic: long[0] ?? "" });
    full.does.change(full.shown(), { kind: "leave", topic: "a" });
    expect(full.shown().setting.leaveOut).toEqual([...long.slice(1), "a"]);
  });

  test("a change your Sylo turns down for now says so, changes nothing, and can be asked again", async () => {
    const t = await signedIn({ keeping: HEALTH });
    const before = t.shown();
    t.sylo.refuse = () => "busy";
    t.does.change(before, { kind: "remember", on: false });
    expect(t.state()).toEqual({ status: "ready", shown: before, failed: { change: { kind: "remember", on: false }, why: "busy" } });
    t.sylo.refuse = undefined;
    t.does.change(before, { kind: "remember", on: false });
    expect(t.state()).toMatchObject({ shown: { setting: { remember: false } }, said: { kind: "done" } });
    expect(t.state().failed).toBeUndefined();
    // a refusal this app has no word for is said as that
    t.sylo.refuse = () => "something_new";
    t.does.change(t.shown(), { kind: "say", on: false });
    expect(t.state().failed).toEqual({ change: { kind: "say", on: false }, why: "refused" });
  });

  test("a change made from a setting another device changed first is refused by your Sylo: nothing is done, and the newer setting shows", async () => {
    const t = await signedIn({ keeping: HEALTH });
    // changed elsewhere just before this device's change arrives, and this device hasn't heard yet
    t.sylo.refuse = (asked) => {
      if (asked.type === "keeping_set") t.sylo.elsewhereSets({ leaveOut: ["health", "money"] });
      return undefined;
    };
    t.does.change(t.shown(), { kind: "leave", topic: "my ex" });
    expect(t.sylo.keeping.setting?.leaveOut).toEqual(["health", "money"]);
    expect(t.state()).toMatchObject({
      status: "ready",
      shown: { setting: { leaveOut: ["health", "money"] } },
      failed: { change: { kind: "leave", topic: "my ex" }, why: "changed" },
    });
    // said once, as the refusal: not also as a change that arrived
    expect(t.state().said).toBeUndefined();
    // asked again from the setting as it is now, it is taken
    t.sylo.refuse = undefined;
    t.does.change(t.shown(), { kind: "leave", topic: "my ex" });
    expect(t.sylo.keeping.setting?.leaveOut).toEqual(["health", "money", "my ex"]);
  });

  test("a press on a setting that has moved on since it was drawn sends nothing, and says it changed", async () => {
    const t = await signedIn({ keeping: HEALTH });
    const drawn = t.shown();
    t.sylo.elsewhereSets({ remember: false });
    // the screen hasn't drawn the newer one yet: the press was aimed at "on"
    t.does.change(drawn, { kind: "say", on: false });
    expect(t.sent()).toEqual([]);
    expect(t.state().failed).toEqual({ change: { kind: "say", on: false }, why: "changed" });
    expect(t.sylo.keeping.setting).toEqual({ remember: false, say: true, leaveOut: ["health"] });
    t.does.settle();
    expect(t.state().failed).toBeUndefined();
  });

  test("a change on its way across a lost connection says it is kept, goes again once the device is back, and is done once", async () => {
    const t = await signedIn({ keeping: HEALTH });
    t.sylo.mute = (asked) => asked.type === "keeping_set";
    t.does.change(t.shown(), { kind: "remember", on: false });
    t.sylo.latest?.drop();
    expect(t.state().doing).toEqual({ change: { kind: "remember", on: false }, held: "offline" });
    t.sylo.mute = undefined;
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.open();
    expect(t.sent()).toHaveLength(2);
    expect(t.sent()[1]).toEqual(t.sent()[0]);
    expect(t.state()).toMatchObject({ status: "ready", shown: { setting: { remember: false } }, said: { kind: "done" } });
    expect(t.state().doing).toBeUndefined();
    expect(t.sylo.keeping.version).toBe(2);
  });

  test("a change your Sylo never answers says it is still waiting, and nothing is said to have happened", async () => {
    const t = await signedIn({ keeping: HEALTH });
    t.sylo.mute = (asked) => asked.type === "keeping_set";
    t.does.change(t.shown(), { kind: "leave", topic: "money" });
    expect(t.state().doing).toEqual({ change: { kind: "leave", topic: "money" } });
    await vi.advanceTimersByTimeAsync(SLOW_MS + 50);
    expect(t.state().doing).toEqual({ change: { kind: "leave", topic: "money" }, held: "slow" });
    expect(t.state().said).toBeUndefined();
    expect(t.shown().setting).toEqual(HEALTH);
  });

  test("a change given up after half a day ends in words: not known whether it was made", async () => {
    const t = await signedIn({ keeping: HEALTH });
    t.sylo.mute = (asked) => asked.type === "keeping_set";
    t.does.change(t.shown(), { kind: "remember", on: false });
    t.sylo.latest?.drop();
    vi.setSystemTime(AT + 12 * 60 * MINUTE + 1);
    await vi.advanceTimersByTimeAsync(20_000);
    t.sylo.latest?.open();
    expect(t.state().failed).toEqual({ change: { kind: "remember", on: false }, why: "unknown" });
    expect(t.state().doing).toBeUndefined();
  });

  test("a sealed Sylo keeps the change waiting for keys, says so, and takes it once it wakes with them", async () => {
    const t = await signedIn({ keeping: HEALTH });
    t.sylo.sealed = true;
    t.does.change(t.shown(), { kind: "say", on: false });
    expect(t.state().doing).toEqual({ change: { kind: "say", on: false }, held: "locked" });
    expect(t.shown().setting.say).toBe(true);
    t.sylo.say({ type: "presence", state: "sleeping", since: AT });
    t.sylo.sealed = false;
    t.sylo.say({ type: "presence", state: "idle", since: AT });
    expect(t.state()).toMatchObject({ shown: { setting: { say: false } }, said: { kind: "done" } });
  });

  test("a change carried out whose answer was lost is said as made when it is sent again and refused: the setting reads as asked", async () => {
    const t = await signedIn({ keeping: { ...HEALTH, leaveOut: ["health", "money"] } });
    t.sylo.mute = (asked) => asked.type === "keeping_set";
    t.does.change(t.shown(), { kind: "allow", topic: "health" });
    // your Sylo carried it out, and the connection was lost before its answer came; then another device changed something else
    t.sylo.latest?.drop();
    t.sylo.elsewhereSets({ leaveOut: ["money"] });
    t.sylo.elsewhereSets({ say: false });
    t.sylo.mute = undefined;
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.open();
    // sent again from the version it was drawn at, your Sylo refuses it: the setting has moved on
    expect(t.sent()).toHaveLength(2);
    expect(t.sylo.keeping).toEqual({ version: 3, setting: { remember: true, say: false, leaveOut: ["money"] } });
    // and "health" is off the list, as asked: nothing here says it wasn't removed
    expect(t.state().failed).toBeUndefined();
    expect(t.state()).toMatchObject({
      status: "ready",
      shown: { setting: { remember: true, say: false, leaveOut: ["money"] } },
      said: { kind: "done", change: { kind: "allow", topic: "health" } },
    });
    expect(t.state().doing).toBeUndefined();
  });

  test("the same when your Sylo turns the second sending down for now, and for a topic added: it is on the list", async () => {
    const t = await signedIn({ keeping: HEALTH });
    t.sylo.mute = (asked) => asked.type === "keeping_set";
    t.does.change(t.shown(), { kind: "leave", topic: " My  ex " });
    t.sylo.latest?.drop();
    t.sylo.elsewhereSets({ leaveOut: ["health", "My ex"] });
    t.sylo.mute = undefined;
    t.sylo.refuse = () => "busy";
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.open();
    expect(t.sent()).toHaveLength(2);
    expect(t.state().failed).toBeUndefined();
    expect(t.state().said).toMatchObject({ kind: "done", change: { kind: "leave", topic: " My  ex " } });
    // a refusal while the setting does not read as asked is still a refusal
    t.does.change(t.shown(), { kind: "remember", on: false });
    expect(t.state().failed).toEqual({ change: { kind: "remember", on: false }, why: "busy" });
    expect(t.shown().setting.remember).toBe(true);
  });

  test("only a setting read on this connection makes a change read as made: one given up says it couldn't be confirmed", async () => {
    const t = await signedIn({ keeping: HEALTH });
    t.sylo.mute = (asked) => asked.type === "keeping_set";
    const change = { kind: "remember", on: false } as const;
    t.does.change(t.shown(), change);
    // carried out and told to every device, and the answer alone lost with the connection
    t.sylo.elsewhereSets({ remember: false });
    expect(t.shown().setting.remember).toBe(false);
    t.sylo.latest?.drop();
    vi.setSystemTime(AT + 12 * 60 * MINUTE + 1);
    await vi.advanceTimersByTimeAsync(20_000);
    // given up as the next connection opens, before its setting has come: what was read half a day ago says nothing of now
    const heard: (string | undefined)[] = [];
    t.live.subscribe(() => heard.push(t.state().failed?.why));
    t.sylo.latest?.open();
    expect(heard).toContain("unknown");
    expect(t.state().failed).toEqual({ change, why: "unknown" });
    // and nothing says another device changed it: the one change read meanwhile was the one asked from here
    expect(t.state().said).toBeUndefined();
  });

  test("a change from another device that arrives under one your Sylo turns down is still said", async () => {
    const t = await signedIn({ keeping: HEALTH });
    // another device adds a topic just before this device's change arrives, and your Sylo turns this one down for now
    t.sylo.refuse = (asked) => {
      if (asked.type === "keeping_set") t.sylo.elsewhereSets({ leaveOut: ["health", "money"] });
      return "busy";
    };
    t.does.change(t.shown(), { kind: "remember", on: false });
    expect(t.state()).toMatchObject({
      status: "ready",
      shown: { setting: { remember: true, leaveOut: ["health", "money"] } },
      failed: { change: { kind: "remember", on: false }, why: "busy" },
      said: { kind: "moved" },
    });
    // once: the next change from here says only what became of it
    t.sylo.refuse = undefined;
    t.does.change(t.shown(), { kind: "remember", on: false });
    expect(t.state().said).toMatchObject({ kind: "done" });
  });

  test("with no connection nothing is sent and nothing is kept to send later", async () => {
    const t = await signedIn({ keeping: HEALTH });
    const drawn = t.shown();
    t.sylo.latest?.drop();
    // the screen's controls are off by now; a press that got in is not taken
    t.does.change(drawn, { kind: "remember", on: false });
    await t.reconnect();
    expect(t.sent()).toEqual([]);
    expect(t.shown().setting.remember).toBe(true);
  });
});

describe("a setting your Sylo can't read", () => {
  test("is set again by naming the version its answer carried, with remembering off when this device read none", async () => {
    const t = await signedIn({ keeping: { unavailable: true, version: 3 } });
    t.does.change(t.shown(), { kind: "again" });
    expect(t.sent()).toEqual([{ type: "keeping_set", opId: "op-1", keeping: { remember: false, say: true, leaveOut: [] }, version: 3 }]);
    expect(t.sylo.keeping).toEqual({ version: 4, setting: { remember: false, say: true, leaveOut: [] } });
    expect(t.state()).toEqual({
      status: "ready",
      shown: { setting: { remember: false, say: true, leaveOut: [] }, at: AT },
      said: { seq: 1, kind: "done", change: { kind: "again" } },
    });
    // and from there it is a setting like any other
    t.does.change(t.shown(), { kind: "remember", on: true });
    expect(t.sylo.keeping.setting?.remember).toBe(true);
  });

  test("broken at the very version this device read, it is set again exactly as last read: nothing happened that this device didn't see", async () => {
    const mine: KeepingSetting = { remember: true, say: false, leaveOut: ["health", "my ex"] };
    const t = await signedIn({ keeping: { ...mine, version: 2 } });
    const read = t.shown();
    t.sylo.damagesKeeping();
    expect(t.state()).toEqual({ status: "unavailable", shown: { setting: mine, anew: "last" } });
    expect(t.shown()).not.toBe(read);
    t.does.change(t.shown(), { kind: "again" });
    expect(t.sent()).toEqual([{ type: "keeping_set", opId: "op-1", keeping: mine, version: 2 }]);
    expect(t.sylo.keeping).toEqual({ version: 3, setting: mine });
    expect(t.state()).toMatchObject({ status: "ready", shown: { setting: mine } });
  });

  test("broken at another version than this device read, it is set again with remembering off, the topics and saying so as last read, at the answer's version", async () => {
    const mine: KeepingSetting = { remember: true, say: false, leaveOut: ["health", "my ex"] };
    const closed: KeepingSetting = { ...mine, remember: false };
    // a later record than this device was ever sent, and an earlier one (a history read back moved the version)
    for (const version of [7, 1]) {
      const t = await signedIn({ keeping: { ...mine, version: 2 } });
      t.sylo.damagesKeeping(version);
      // what the page is given to show is what will be written: remembering off, whatever this device last read of it
      expect(t.state()).toEqual({ status: "unavailable", shown: { setting: closed, anew: "older" } });
      t.does.change(t.shown(), { kind: "again" });
      expect(t.sent()).toEqual([{ type: "keeping_set", opId: "op-1", keeping: closed, version }]);
      expect(t.sylo.keeping).toEqual({ version: version + 1, setting: closed });
      expect(t.state()).toMatchObject({ status: "ready", shown: { setting: closed }, said: { kind: "done", change: { kind: "again" } } });
    }
    // remembering already off as last read: the same setting is written, and it is still marked as the guarded one
    const off = await signedIn({ keeping: { ...closed, version: 2 } });
    off.sylo.damagesKeeping(5);
    expect(off.state()).toEqual({ status: "unavailable", shown: { setting: closed, anew: "older" } });
  });

  test("setting it again never turns remembering back on over another device's off that this device didn't see", async () => {
    const t = await signedIn({ keeping: { remember: true, say: true, leaveOut: ["health"], version: 2 } });
    expect(t.shown().setting.remember).toBe(true);
    // while this device is away the person turns remembering off on another, and then the record breaks
    t.sylo.latest?.drop();
    t.sylo.elsewhereSets({ remember: false });
    t.sylo.damagesKeeping();
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.open();
    expect(t.state()).toEqual({ status: "unavailable", shown: { setting: { remember: false, say: true, leaveOut: ["health"] }, anew: "older" } });
    t.does.change(t.shown(), { kind: "again" });
    expect(t.sent()).toEqual([{ type: "keeping_set", opId: "op-1", keeping: { remember: false, say: true, leaveOut: ["health"] }, version: 3 }]);
    expect(t.sylo.keeping.setting?.remember).toBe(false);
    // only the person turns it on again, by its own switch
    t.does.change(t.shown(), { kind: "remember", on: true });
    expect(t.sylo.keeping.setting?.remember).toBe(true);
  });

  test("takes nothing but being set again, and a press drawn before it broke sends nothing", async () => {
    const t = await signedIn({ keeping: HEALTH });
    const read = t.shown();
    t.sylo.damagesKeeping();
    t.does.change(read, { kind: "remember", on: false });
    // nothing is said of it either: the page already says, over its controls, why they take nothing
    expect(t.state().failed).toBeUndefined();
    t.does.change(t.shown(), { kind: "remember", on: true });
    t.does.change(t.shown(), { kind: "leave", topic: "money" });
    t.does.change(t.shown(), { kind: "allow", topic: "health" });
    expect(t.sent()).toEqual([]);
    expect(t.state()).toEqual({ status: "unavailable", shown: { setting: HEALTH, anew: "last" } });
    // and Set it again pressed on the page as it was drawn before the setting broke is not taken for a press on this one
    t.does.change(read, { kind: "again" });
    expect(t.sent()).toEqual([]);
    expect(t.state().failed).toBeUndefined();
  });

  test("setting it again asks once, says when your Sylo turns it down, and a readable setting is never set again", async () => {
    const t = await signedIn({ keeping: { unavailable: true, version: 3 } });
    t.sylo.refuse = () => "busy";
    t.does.change(t.shown(), { kind: "again" });
    expect(t.state()).toMatchObject({ status: "unavailable", failed: { change: { kind: "again" }, why: "busy" } });
    t.sylo.refuse = undefined;
    t.sylo.hold = true;
    t.does.change(t.shown(), { kind: "again" });
    t.does.change(t.shown(), { kind: "again" });
    expect(t.sent()).toHaveLength(2);
    t.sylo.release();
    expect(t.state().status).toBe("ready");
    t.sylo.hold = false;
    t.does.change(t.shown(), { kind: "again" });
    expect(t.sent()).toHaveLength(2);
  });

  test("another device setting it again shows here as the setting, with nothing asked from this one", async () => {
    const t = await signedIn({ keeping: { unavailable: true, version: 3 } });
    t.sylo.elsewhereSets({ remember: true, leaveOut: ["health"] });
    expect(t.state()).toEqual({ status: "ready", shown: { setting: { remember: true, say: true, leaveOut: ["health"] }, at: AT } });
    expect(t.sent()).toEqual([]);
  });
});

// Your Sylo marks the setting with the store its version counts in (client protocol, rule 176): the pretend Sylo here speaks the minor
// that brought the marker, where every test above runs against one of the minor before, which marks none and is asked exactly as it
// always was.
describe("the store the setting was read under", () => {
  const marked = (options: Partial<PretendOptions> = {}) => signedIn({ minor: TURN_NAMES_MINOR, keeping: { ...HEALTH, version: 4 }, ...options });
  const OFF: KeepingSetting = { remember: false, say: true, leaveOut: ["health"] };
  const set = (opId: string, keeping: KeepingSetting, version: number, store: string): ClientFrame => ({
    type: "keeping_set",
    opId,
    keeping: { remember: keeping.remember, say: keeping.say, leaveOut: [...keeping.leaveOut] },
    version,
    store,
  });

  test("each change names the marker the setting shown was read under, with its version", async () => {
    const t = await marked();
    expect(t.chat.keeping.store).toBe("pretend-store-1");
    t.does.change(t.shown(), { kind: "remember", on: false });
    expect(t.sent()).toEqual([set("op-1", OFF, 4, "pretend-store-1")]);
    expect(t.state()).toMatchObject({ status: "ready", shown: { setting: OFF }, said: { kind: "done" } });
  });

  test("a Sylo of the minor before is asked with no marker, as it always was", async () => {
    // the minor before says its highest minor in its welcome, and marks nothing
    const t = await signedIn({ minor: TURN_NAMES_MINOR - 1, keeping: { ...HEALTH, version: 4 } });
    expect(t.chat.serverMinor).toBe(TURN_NAMES_MINOR - 1);
    expect(t.chat.keeping.store).toBeUndefined();
    t.does.change(t.shown(), { kind: "remember", on: false });
    expect(t.sent()).toEqual([{ type: "keeping_set", opId: "op-1", keeping: { ...OFF, leaveOut: ["health"] }, version: 4 }]);
  });

  test("a change on its way when your Sylo reads its history back is dropped, never sent again, and said as read again", async () => {
    const t = await marked();
    t.sylo.mute = () => true;
    t.does.change(t.shown(), { kind: "remember", on: false });
    expect(t.state().doing).toEqual({ change: { kind: "remember", on: false } });
    // the storage was lost, and the history held the setting from before another device's last change: version 4 is another setting's now
    t.sylo.readsBack({ say: false, version: 4 });
    expect(t.chat.keeping.ops.size).toBe(0);
    expect(t.state()).toEqual({
      status: "ready",
      shown: { setting: { remember: true, say: false, leaveOut: ["health"] }, at: AT },
      failed: { change: { kind: "remember", on: false }, why: "reread" },
    });
    t.sylo.mute = undefined;
    const sent = t.sent().length;
    await t.reconnect();
    expect(t.sent()).toHaveLength(sent);
    expect(t.sylo.keeping).toEqual({ version: 4, setting: { remember: true, say: false, leaveOut: ["health"] } });
    // and from the setting as it reads now, under the marker it has now, the change is made
    t.does.change(t.shown(), { kind: "remember", on: false });
    expect(t.sent().at(-1)).toEqual(set("op-2", { remember: false, say: false, leaveOut: ["health"] }, 4, "pretend-store-2"));
    expect(t.sylo.keeping).toEqual({ version: 5, setting: { remember: false, say: false, leaveOut: ["health"] } });
  });

  test("a press on a setting drawn before your Sylo read it again sends nothing, and says it was read again, not changed on a device", async () => {
    const t = await marked();
    const drawn = t.shown();
    // the same setting at the same version, under another marker: nothing a person can see differs
    t.sylo.readsBack();
    expect(t.shown()).not.toBe(drawn);
    expect(t.shown()).toEqual(drawn);
    t.does.change(drawn, { kind: "say", on: false });
    expect(t.sent()).toEqual([]);
    expect(t.state().failed).toEqual({ change: { kind: "say", on: false }, why: "reread" });
    // where only another device's change came between, it still says that
    const again = t.shown();
    t.does.settle();
    t.sylo.elsewhereSets({ remember: false });
    t.does.change(again, { kind: "say", on: false });
    expect(t.state().failed).toEqual({ change: { kind: "say", on: false }, why: "changed" });
  });

  test("a setting your Sylo read again that reads otherwise is said as read again, once, and never as changed on another device", async () => {
    const t = await marked();
    t.sylo.readsBack({ say: false, version: 3 });
    expect(t.state()).toEqual({
      status: "ready",
      shown: { setting: { remember: true, say: false, leaveOut: ["health"] }, at: AT },
      said: { seq: 1, kind: "moved", reread: true },
    });
    // read again and reading the same, there is nothing to say
    t.sylo.readsBack();
    expect(t.state().said).toEqual({ seq: 1, kind: "moved", reread: true });
    // and another device's change is still said as that
    t.sylo.elsewhereSets({ remember: false });
    expect(t.state().said).toEqual({ seq: 2, kind: "moved" });
  });

  test("your Sylo's own stale, for a change that reached it under a marker it no longer has, is said the same way", async () => {
    const t = await marked();
    t.sylo.refuse = () => "stale";
    t.does.change(t.shown(), { kind: "remember", on: false });
    expect(t.state()).toMatchObject({ status: "ready", shown: { setting: HEALTH }, failed: { change: { kind: "remember", on: false }, why: "reread" } });
    expect(t.state().said).toBeUndefined();
  });

  test("a change kept across a lost connection goes again with its marker, and the pretend Sylo refuses it as stale once it holds another", async () => {
    const t = await marked();
    t.sylo.mute = () => true;
    t.does.change(t.shown(), { kind: "leave", topic: "money" });
    t.sylo.latest?.drop();
    t.sylo.mute = undefined;
    // read back while this device was away: the sync that follows names the new marker before the change is answered
    t.sylo.readsBack();
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.open();
    expect(t.sent().map((frame) => frame.store)).toEqual(["pretend-store-1", "pretend-store-1"]);
    expect(t.sylo.keeping).toEqual({ version: 4, setting: HEALTH });
    expect(t.state().failed).toEqual({ change: { kind: "leave", topic: "money" }, why: "reread" });
  });

  test("a setting that can't be read under another marker than this device read is no reading of this device's: set again with remembering off", async () => {
    const mine: KeepingSetting = { remember: true, say: false, leaveOut: ["health"] };
    const t = await marked({ keeping: { ...mine, version: 2 } });
    // read back as a record that can't be read, at the very version number this device last read: another storage's version 2
    t.sylo.readsBack({ unavailable: true });
    expect(t.state()).toEqual({ status: "unavailable", shown: { setting: { ...mine, remember: false }, anew: "older" } });
    t.does.change(t.shown(), { kind: "again" });
    expect(t.sent()).toEqual([set("op-1", { ...mine, remember: false }, 2, "pretend-store-2")]);
    // where it broke under the marker this device read it under, it is still set again exactly as read
    const same = await marked({ keeping: { ...mine, version: 2 } });
    same.sylo.damagesKeeping();
    expect(same.state()).toEqual({ status: "unavailable", shown: { setting: mine, anew: "last" } });
  });
});

describe("between one session and the next", () => {
  test("unlinking lets go of everything: the setting, its topics, a change on its way and what was said", async () => {
    const t = await signedIn({ keeping: { remember: false, say: false, leaveOut: ["health", "my ex"] } });
    t.sylo.refuse = () => "busy";
    t.does.change(t.shown(), { kind: "remember", on: true });
    expect(t.state().failed).toBeDefined();
    t.live.unlink(t.chat);
    expect(t.state()).toEqual({ status: "loading" });
    expect(JSON.stringify(t.state())).not.toMatch(/health|my ex/);
    expect(t.live.says).toBe(true);
    // and it hears no more of that chat
    t.sylo.elsewhereSets({ leaveOut: ["health", "my ex", "money"] });
    expect(t.state()).toEqual({ status: "loading" });
  });

  test("another person's session shows their setting, and nothing of the one before", async () => {
    const t = await signedIn({ keeping: { remember: false, say: false, leaveOut: ["health", "my ex"] } });
    const mine = t.shown();
    const theirs = new PretendSylo({ now: () => Date.now() });
    const next = chatOn(theirs);
    // linked in the same step the first is let go, as a session's change does it
    t.live.link(next);
    expect(t.state()).toEqual({ status: "loading" });
    expect(t.live.says).toBe(true);
    next.start();
    await vi.waitFor(() => expect(theirs.latest).toBeDefined());
    theirs.latest?.open();
    expect(t.state()).toEqual({ status: "ready", shown: { setting: DEFAULT_KEEPING } });
    // a press on the first person's setting, still on a screen that hasn't drawn again, changes nothing of the second's
    t.does.change(mine, { kind: "remember", on: true });
    t.does.change(mine, { kind: "allow", topic: "health" });
    expect(theirs.askedKeeping).toEqual([]);
    expect(t.state().failed).toBeUndefined();
    // and the first person's Sylo hears nothing more from this holder, nor this holder anything more of it
    expect(t.sent()).toEqual([]);
    const drawn = t.states.length;
    t.sylo.elsewhereSets({ leaveOut: ["health", "my ex", "money"] });
    expect(t.states).toHaveLength(drawn);
  });

  test("with no session linked nothing is held, and nothing asked is kept for the next", async () => {
    let ops = 0;
    const live = new LiveKeeping({ newId: () => `op-${++ops}` });
    expect(live.getState()).toEqual({ status: "loading" });
    const made: KeepingShown = { setting: HEALTH };
    live.does.change(made, { kind: "remember", on: false });
    live.does.change(made, { kind: "leave", topic: "money" });
    expect(live.getState()).toEqual({ status: "loading" });
    const sylo = new PretendSylo({ now: () => Date.now() });
    const chat = chatOn(sylo);
    live.link(chat);
    chat.start();
    await vi.waitFor(() => expect(sylo.latest).toBeDefined());
    sylo.latest?.open();
    expect(sylo.askedKeeping).toEqual([]);
    expect(live.getState()).toEqual({ status: "ready", shown: { setting: DEFAULT_KEEPING } });
  });

  test("an answer to a change of the session before is nobody's in the next", async () => {
    const t = await signedIn({ keeping: HEALTH });
    t.sylo.hold = true;
    t.does.change(t.shown(), { kind: "remember", on: false });
    const theirs = new PretendSylo({ now: () => Date.now() });
    const next = chatOn(theirs);
    t.live.link(next);
    next.start();
    await vi.waitFor(() => expect(theirs.latest).toBeDefined());
    theirs.latest?.open();
    t.sylo.release();
    expect(t.state()).toEqual({ status: "ready", shown: { setting: DEFAULT_KEEPING } });
  });
});

describe("an answer that isn't to the change on its way", () => {
  test("a late answer to a change asked before the chat was linked again is not taken for the one asked since", async () => {
    const t = await signedIn({ keeping: HEALTH });
    t.sylo.hold = true;
    t.does.change(t.shown(), { kind: "remember", on: false });
    // the same chat let go and linked again, as when a session is checked again: the first change is the session's to finish
    t.live.unlink(t.chat);
    t.live.link(t.chat);
    expect(t.state()).toEqual({ status: "ready", shown: { setting: HEALTH, at: AT } });
    t.does.change(t.shown(), { kind: "say", on: false });
    expect(t.sent()).toHaveLength(2);
    // both answers come: the first change is made, and the second, made from the version before it, is refused
    t.sylo.release();
    expect(t.sylo.keeping.setting).toEqual({ remember: false, say: true, leaveOut: ["health"] });
    expect(t.state()).toEqual({
      status: "ready",
      shown: { setting: { remember: false, say: true, leaveOut: ["health"] }, at: AT },
      failed: { change: { kind: "say", on: false }, why: "changed" },
    });
  });

  test("a change the chat won't send at all ends in words at once, and nothing is left on its way", () => {
    let ops = 0;
    const live = new LiveKeeping({ newId: () => `op-${++ops}` });
    const asked: unknown[] = [];
    // a chat that takes nothing: the session found something it couldn't put in a frame
    live.link({
      keeping: { state: "set", version: 3, setting: HEALTH, ops: new Map() },
      setKeeping: (...args) => {
        asked.push(args);
        return false;
      },
      onKeeping: () => () => undefined,
      subscribe: () => () => undefined,
      getSnapshot: () => ({ isOpen: true, status: { kind: "connecting", attempt: 0 }, isSyncHeld: false }),
    });
    const shown = live.getState().shown;
    if (shown === undefined) throw new Error("no setting is shown");
    live.does.change(shown, { kind: "remember", on: false });
    // the version it was drawn at, and the marker it was read under: none here, from a Sylo that marks no setting
    expect(asked).toEqual([["op-1", { remember: false, say: true, leaveOut: ["health"] }, 3, undefined]]);
    expect(live.getState()).toEqual({ status: "ready", shown, failed: { change: { kind: "remember", on: false }, why: "refused" } });
    // and the next press is taken
    live.does.change(shown, { kind: "say", on: false });
    expect(asked).toHaveLength(2);
  });
});

describe("whether Chat says when your Sylo remembers", () => {
  test("goes by the setting last read under this session, and says so until one is read", async () => {
    const t = await signedIn({ keeping: { say: false } }, false);
    expect(t.live.says).toBe(true);
    t.sylo.latest?.open();
    expect(t.live.says).toBe(false);
    // a moment without a connection doesn't bring the line back
    t.sylo.latest?.drop();
    expect(t.live.says).toBe(false);
    await vi.advanceTimersByTimeAsync(600);
    t.sylo.latest?.open();
    t.does.change(t.shown(), { kind: "say", on: true });
    expect(t.live.says).toBe(true);
    // and what is pressed is not it: only your Sylo's answer is
    t.sylo.hold = true;
    t.does.change(t.shown(), { kind: "say", on: false });
    expect(t.live.says).toBe(true);
    t.sylo.release();
    expect(t.live.says).toBe(false);
  });

  test("a setting your Sylo can't read, a sealed Sylo and an older one hide nothing", async () => {
    expect((await signedIn({ keeping: { unavailable: true } })).live.says).toBe(true);
    expect((await signedIn({ sealed: true, keeping: { say: false } })).live.says).toBe(true);
    expect((await signedIn({ minor: KEEPING_MINOR - 1, keeping: { say: false } })).live.says).toBe(true);
  });
});
