// A Kit saved for this account is offered at sign-in on a device that needs it: one tap joins, "Type my words" shows the 24-word field, a Kit the
// backend says doesn't open the account is never deleted whatever the answer (the person chooses), and a Kit saved for another account is never
// found. The words are never in the view.
import { ENGLISH_WORDS } from "@sylo/protocol/recovery-words";
import { describe, expect, it } from "vitest";

import { platformKitStore, savedKit } from "../../../core/recovery/kit-store";
import type { JoinResult, Recovery, RecoveryStatus } from "../../../core/recovery/recovery";
import { fakeNativeKitStore } from "../../../core/recovery/test-kit-store";
import { JOIN_LINES, JoinFlow } from "./flow";

const ACCOUNT = "account_one";
const OTHER = "account_two";
const SAVED = ENGLISH_WORDS.slice(300, 324).join(" ");
const TYPED = ENGLISH_WORDS.slice(600, 624).join(" ");

function phone(options: { account?: string; saved?: string; status?: RecoveryStatus; joins?: (JoinResult | "throws")[] } = {}) {
  const native = fakeNativeKitStore();
  if (options.saved !== undefined) native.items.set(ACCOUNT, options.saved);
  const store = platformKitStore(native);
  if (store === undefined) throw new Error("no store");
  const joins = [...(options.joins ?? [])];
  const asked: string[] = [];
  const r: Recovery = {
    status: async () => options.status ?? { kind: "made", at: 1 },
    show: async () => undefined,
    join: async (text) => {
      asked.push(text);
      const next = joins.shift() ?? { ok: true };
      if (next === "throws") throw new Error("core");
      return next;
    },
    kit: savedKit(store, async () => options.account ?? ACCOUNT),
  };
  return { r, native, asked };
}

async function started(options: Parameters<typeof phone>[0] = {}) {
  const p = phone(options);
  const flow = new JoinFlow(() => p.r);
  await flow.start();
  return { ...p, flow };
}

describe("a Kit saved for the account is found at sign-in", () => {
  it("is offered before the 24-word field, and the words are nowhere in the view", async () => {
    const { flow } = await started({ saved: SAVED });
    expect(flow.view.phase).toBe("found");
    expect(JSON.stringify(flow.view)).not.toContain(ENGLISH_WORDS[300]);
  });

  it("joins in one tap with the saved words, typing nothing", async () => {
    const { flow, asked } = await started({ saved: SAVED });
    expect(await flow.openWithFound()).toBe(true);
    expect(asked).toEqual([SAVED]);
    expect(flow.view).toMatchObject({ busy: true, text: "" });
  });

  it("is not offered where nothing is saved, where it is saved for another account, or where the store can't be read", async () => {
    expect((await started()).flow.view.phase).toBe("entry");
    expect((await started({ saved: SAVED, account: OTHER })).flow.view.phase).toBe("entry");
    const unreadable = phone({ saved: SAVED });
    unreadable.native.failing.add("find");
    const flow = new JoinFlow(() => unreadable.r);
    await flow.start();
    expect(flow.view.phase).toBe("entry");
  });

  it("is not offered where the account has no words yet: that is told first", async () => {
    const { flow } = await started({ saved: SAVED, status: { kind: "none" } });
    expect(flow.view.phase).toBe("no-words");
  });

  it("is not offered where the saved item isn't a Kit", async () => {
    expect((await started({ saved: "something else entirely" })).flow.view.phase).toBe("entry");
  });
});

describe("Type my words", () => {
  it("keeps the 24-word field, leaves the saved Kit where it is, and doesn't offer it again over what is typed", async () => {
    const { flow, native, asked } = await started({ saved: SAVED });
    flow.notNow();
    expect(flow.view).toMatchObject({ phase: "entry", problem: null });
    expect(native.items.get(ACCOUNT)).toBe(SAVED);
    flow.type(TYPED);
    await flow.start();
    expect(flow.view.phase).toBe("entry");
    expect(await flow.openWithFound()).toBe(false);
    expect(await flow.join()).toBe(true);
    expect(asked).toEqual([TYPED]);
  });
});

describe("a Kit the backend says does not open the account", () => {
  it("is never deleted: the person is told it may be out of date and chooses, to try it again or to type their words", async () => {
    const { flow, native, asked } = await started({ saved: SAVED, joins: [{ ok: false, problem: { kind: "mismatch" } }, { ok: true }] });
    expect(await flow.openWithFound()).toBe(false);
    expect(flow.view).toMatchObject({ phase: "found", busy: false, problem: JOIN_LINES.stale });
    expect(JOIN_LINES.stale).toContain("may be out of date");
    expect(native.items.get(ACCOUNT)).toBe(SAVED);
    expect(native.calls.some((call) => call.startsWith("forget:"))).toBe(false);
    // try it again: the Kit is still there to use
    expect(await flow.openWithFound()).toBe(true);
    expect(asked).toEqual([SAVED, SAVED]);
  });

  it("is left alone too when the account turns out to have no words (a 404 is no proof the Kit is wrong)", async () => {
    const { flow, native } = await started({ saved: SAVED, joins: [{ ok: false, problem: { kind: "no-words" } }] });
    await flow.openWithFound();
    expect(flow.view).toMatchObject({ phase: "found", problem: JOIN_LINES.stale });
    expect(native.items.get(ACCOUNT)).toBe(SAVED);
    expect(native.calls.some((call) => call.startsWith("forget:"))).toBe(false);
  });

  it("lets the person type their words instead, and the Kit is still saved afterwards", async () => {
    const { flow, native, asked } = await started({ saved: SAVED, joins: [{ ok: false, problem: { kind: "mismatch" } }, { ok: true }] });
    await flow.openWithFound();
    flow.notNow();
    expect(flow.view).toMatchObject({ phase: "entry", problem: null });
    flow.type(TYPED);
    expect(await flow.join()).toBe(true);
    expect(asked).toEqual([SAVED, TYPED]);
    expect(native.items.get(ACCOUNT)).toBe(SAVED);
  });

  it("stays on the offer, saved, when only the connection failed, and says so", async () => {
    const { flow, native } = await started({ saved: SAVED, joins: [{ ok: false, problem: { kind: "network" } }, { ok: true }] });
    expect(await flow.openWithFound()).toBe(false);
    expect(flow.view).toMatchObject({ phase: "found", busy: false });
    expect(flow.view.problem).toContain("Can't reach");
    expect(native.items.get(ACCOUNT)).toBe(SAVED);
    expect(await flow.openWithFound()).toBe(true);
  });

  it("stays on the offer when the core fails, and joins nothing on a second tap while one is under way", async () => {
    const { flow, asked } = await started({ saved: SAVED, joins: ["throws"] });
    expect(await flow.openWithFound()).toBe(false);
    expect(flow.view.phase).toBe("found");
    expect(asked).toHaveLength(1);
  });
});

describe("leaving", () => {
  it("drops the offer, and a Kit found after the screen left is not used", async () => {
    const { flow, asked } = await started({ saved: SAVED });
    flow.leave();
    expect(await flow.openWithFound()).toBe(false);
    expect(asked).toEqual([]);
  });
});
