import { describe, expect, it, vi } from "vitest";
import { type OfferPlace, offerWhenItMatters } from "./offer.ts";
import { type MomentChat, watchMoments } from "./offer-moments.ts";
import { notificationsRowWords, offerIsMoot, offerLine } from "./offer-words.ts";
import { notificationsAreOff, notificationsRowState, pressNotificationsRow, rowPress } from "./settings-row.ts";

type Snap = ReturnType<MomentChat["getSnapshot"]>;

function chat(start: Partial<Snap> = {}) {
  let snap: Snap = { runs: [], approvals: [], cards: [], steps: [], hasSynced: true, ...start };
  const listeners = new Set<() => void>();
  return {
    chat: {
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getSnapshot: () => snap,
    } as MomentChat,
    change(patch: Partial<Snap>) {
      snap = { ...snap, ...patch };
      for (const listener of listeners) {
        listener();
      }
    },
  };
}

const run = (runId: string) => ({ runId, title: "t", state: "running", startedAt: 1 }) as unknown as Snap["runs"][number];
const approval = (cardId: string) => ({ cardId }) as unknown as Snap["approvals"][number];
const ask = (cardId: string) => ({ cardId }) as unknown as Snap["cards"][number];
const step = () => ({}) as unknown as Snap["steps"][number];

describe("the moments when notifications first matter", () => {
  it("hears a task that starts, a question or approval that arrives, and work that begins in a turn; not what was there at the start", () => {
    const c = chat({ runs: [run("old")], approvals: [approval("a0")], cards: [ask("c0")], steps: [step()] });
    const heard = vi.fn();
    watchMoments(c.chat, heard);
    c.change({});
    expect(heard).not.toHaveBeenCalled();
    c.change({ runs: [run("old"), run("new")] });
    expect(heard).toHaveBeenLastCalledWith("done");
    c.change({ approvals: [approval("a0"), approval("a1")] });
    expect(heard).toHaveBeenLastCalledWith("needs");
    c.change({ cards: [ask("c0"), ask("c1")] });
    expect(heard).toHaveBeenLastCalledWith("needs");
    expect(heard).toHaveBeenCalledTimes(3);
    // a turn already taking steps at the start is not new work; one that goes quiet and starts again is
    c.change({ steps: [] });
    c.change({ steps: [step()] });
    expect(heard).toHaveBeenCalledTimes(4);
    expect(heard).toHaveBeenLastCalledWith("done");
    c.change({ steps: [step(), step()] });
    expect(heard).toHaveBeenCalledTimes(4);
  });

  it("takes what the first replay of the thread brings as already there, so opening the app offers nothing", () => {
    const c = chat({ hasSynced: false });
    const heard = vi.fn();
    watchMoments(c.chat, heard);
    c.change({ runs: [run("old")], approvals: [approval("a0")], steps: [step()] });
    c.change({ hasSynced: true });
    expect(heard).not.toHaveBeenCalled();
    c.change({ runs: [run("old"), run("new")] });
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("says one moment for a burst, the question before the finished work, and nothing after it stops", () => {
    const c = chat();
    const heard = vi.fn();
    const stop = watchMoments(c.chat, heard);
    c.change({ runs: [run("r")], approvals: [approval("a")] });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard).toHaveBeenCalledWith("needs");
    stop();
    c.change({ runs: [run("r"), run("s")] });
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

function place(offered: boolean): OfferPlace & { shown: string[] } {
  const shown: string[] = [];
  return { shown, get: () => ({ offered, open: undefined }), show: (moment) => shown.push(moment) };
}
const phone = (permission: string) => ({ getSnapshot: () => ({ permission }) }) as never;

describe("the card that offers notifications", () => {
  it("shows at the first moment while the phone has not been asked, and asks nothing itself", () => {
    const c = chat();
    const p = place(false);
    offerWhenItMatters(c.chat, () => phone("undetermined"), p);
    c.change({});
    expect(p.shown).toEqual([]);
    c.change({ runs: [run("r")] });
    expect(p.shown).toEqual(["done"]);
  });

  it("never shows after it was shown once, or where the phone already allowed, refused, or has no notifications", () => {
    for (const [offered, permission] of [
      [true, "undetermined"],
      [false, "granted"],
      [false, "denied"],
      [false, "unknown"],
    ] as const) {
      const c = chat();
      const p = place(offered);
      offerWhenItMatters(c.chat, () => phone(permission), p);
      c.change({ runs: [run("r")] });
      expect(p.shown).toEqual([]);
    }
    const c = chat();
    const p = place(false);
    offerWhenItMatters(c.chat, () => undefined, p);
    c.change({ runs: [run("r")] });
    expect(p.shown).toEqual([]);
  });

  it("says what the person will hear about, in the moment they are in, without the words a person does not use for their Sylo", () => {
    expect(offerLine("done", "Sylo")).toBe("Turn on notifications so Sylo can tell you when this is done.");
    expect(offerLine("needs", "Sylo")).toBe("Turn on notifications so Sylo can tell you when something needs you.");
    for (const text of [
      offerLine("done", "Sylo"),
      offerLine("needs", "Sylo"),
      offerLine("done", "Sylo", true),
      ...(["ask", "settings"] as const).flatMap((press) => Object.values(notificationsRowWords(press))),
    ]) {
      expect(text).not.toMatch(/agent|assistant|bot\b|—|–/i);
    }
  });
});

describe("the card after the work is answered", () => {
  it("stops saying 'this' once Sylo has answered, and leaves the question moment as it was", () => {
    expect(offerLine("done", "Sylo", false)).toBe("Turn on notifications so Sylo can tell you when this is done.");
    expect(offerLine("done", "Sylo", true)).toBe("Turn on notifications so Sylo can tell you when something is done.");
    expect(offerLine("needs", "Sylo", true)).toBe(offerLine("needs", "Sylo", false));
  });

  it("has nothing left to offer once the phone has been allowed or refused, from the card or from its settings, and not before", () => {
    expect(offerIsMoot("granted")).toBe(true);
    expect(offerIsMoot("denied")).toBe(true);
    expect(offerIsMoot("undetermined")).toBe(false);
    expect(offerIsMoot("unknown")).toBe(false);
  });
});

describe("Settings > Notifications", () => {
  it("is there while the phone has not allowed notifications, and gone when it has or has nothing to ask", () => {
    expect(notificationsRowState({ permission: "undetermined" })).toBe("undetermined");
    expect(notificationsRowState({ permission: "denied" })).toBe("denied");
    expect(notificationsRowState({ permission: "granted" })).toBeUndefined();
    expect(notificationsRowState({ permission: "unknown" })).toBeUndefined();
  });

  it("asks when the phone has not been asked or can ask again, and opens the phone's settings when it will not", async () => {
    const open = vi.fn();
    for (const [permission, canAskAgain, asks, opens] of [
      ["undetermined", true, 1, 0],
      ["denied", true, 1, 0],
      ["denied", false, 0, 1],
      ["granted", false, 0, 0],
    ] as const) {
      open.mockClear();
      const asked = vi.fn(async () => "granted" as const);
      // the row's hint and its press say the same thing
      expect(rowPress({ permission, canAskAgain }) === "ask").toBe(asks === 1);
      expect(rowPress({ permission, canAskAgain }) === "settings").toBe(opens === 1);
      await pressNotificationsRow({ getSnapshot: () => ({ permission, canAskAgain }) as never, ask: asked }, open);
      expect([asked.mock.calls.length, open.mock.calls.length]).toEqual([asks, opens]);
    }
  });

  it("reads, in its line and to a screen reader, what a press does: asks while the phone will show its prompt, the phone's settings when it will not", async () => {
    // [permission, canAskAgain, the line the row shows, what the screen reader is told, whether the row is there and notifications are off]
    const states = [
      ["undetermined", true, "Tap to allow notifications", "Asks your phone to allow notifications", true],
      ["denied", true, "Tap to allow notifications", "Asks your phone to allow notifications", true],
      ["denied", false, "Allow them in your phone’s settings", "Opens your phone’s settings", true],
      ["granted", false, undefined, undefined, false],
    ] as const;
    for (const [permission, canAskAgain, line, hint, off] of states) {
      const snapshot = { permission, canAskAgain };
      const press = rowPress(snapshot);
      const words = press === undefined ? undefined : notificationsRowWords(press);
      expect(words?.line).toBe(line);
      expect(words?.hint).toBe(hint);
      expect(notificationsAreOff(snapshot)).toBe(off);
      // and a press really does what the line says
      const asked = vi.fn(async () => "granted" as const);
      const open = vi.fn();
      await pressNotificationsRow({ getSnapshot: () => snapshot as never, ask: asked }, open);
      expect(open.mock.calls.length === 1).toBe(line === "Allow them in your phone’s settings");
      expect(asked.mock.calls.length === 1).toBe(line === "Tap to allow notifications");
    }
  });
});
