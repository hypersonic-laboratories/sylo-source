// The card's state with the storage faked (vitest gives react-native-mmkv an in-memory stand-in): it is marked shown when it appears and stays so
// through Not now and Turn on, so it never returns; Not now asks nothing, Turn on asks once; and nothing in the card asks when it mounts.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { offerWhenItMatters } from "../../../core/notifications/offer.ts";
import type { MomentChat } from "../../../core/notifications/offer-moments.ts";
import { kv } from "../../../state/storage";
import { notNow, turnOn } from "./offer-actions";
import { offerPlace, useOffer } from "./offer-store";

const KEY = "sylo.notice-offer";

beforeEach(() => {
  kv.remove(KEY);
  useOffer.setState({ offered: false, open: undefined });
});

describe("the offer card's memory", () => {
  it("is marked shown when it appears, and kept, so a later launch has it already", () => {
    useOffer.getState().show("done");
    expect(useOffer.getState()).toMatchObject({ offered: true, open: "done" });
    expect(JSON.parse(kv.getString(KEY) ?? "{}").state).toEqual({ offered: true });
  });

  it("stays shown after it closes, and the next moment does not bring it back", () => {
    useOffer.getState().show("needs");
    useOffer.getState().close();
    expect(useOffer.getState()).toMatchObject({ offered: true, open: undefined });
    const listeners = new Set<() => void>();
    let runs: { runId: string }[] = [];
    const chat = {
      subscribe: (l: () => void) => (listeners.add(l), () => listeners.delete(l)),
      getSnapshot: () => ({ runs, approvals: [], cards: [], steps: [], hasSynced: true }),
    } as unknown as MomentChat;
    offerWhenItMatters(chat, () => ({ getSnapshot: () => ({ permission: "undetermined" }) }) as never, offerPlace);
    runs = [{ runId: "r" }];
    for (const l of listeners) {
      l();
    }
    expect(useOffer.getState().open).toBeUndefined();
  });
});

describe("the card's buttons", () => {
  it("Not now closes the card and asks nothing; Turn on closes it and asks once", () => {
    const ask = vi.fn(async () => "granted" as const);
    const close = vi.fn();
    notNow(close);
    expect([close.mock.calls.length, ask.mock.calls.length]).toEqual([1, 0]);
    turnOn(close, { ask });
    expect([close.mock.calls.length, ask.mock.calls.length]).toEqual([2, 1]);
    expect(() => turnOn(close, undefined)).not.toThrow();
  });

  it("asks nothing when it mounts: the card's component never calls ask itself, only Turn on's press reaches it", () => {
    const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
    const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
    const dock = fs.readFileSync(new URL("./NotifyDock.tsx", import.meta.url), "utf8");
    expect(dock).not.toMatch(/\bask\b/);
    expect(dock).toMatch(/label=\{offerTurnOn\(\)\} onPress=\{\(\) => turnOn\(close, useSession\.getState\(\)\.notifications\)\}/);
    expect(dock).toMatch(/label=\{offerNotNow\(\)\} onPress=\{\(\) => notNow\(close\)\}/);
    expect(dock.match(/turnOn\(/g)).toHaveLength(1);
  });
});
