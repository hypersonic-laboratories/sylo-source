// "Save it for me" on the Emergency Kit: the words go to the account and then to the phone's credential store, so the store never holds words the
// account may not have taken (a connection that fails or an account that refuses leaves the Kit as it was), a store that fails keeps the words on
// screen with the account having them, a save that works counts as saved ("hello-kept-words"), and none of it is offered before the words have
// been looked at once.
import { ENGLISH_WORDS } from "@sylo/protocol/recovery-words";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { platformKitStore, savedKit } from "../../../core/recovery/kit-store";
import type { Recovery, RecoveryStatus, SaveResult } from "../../../core/recovery/recovery";
import { fakeNativeKitStore } from "../../../core/recovery/test-kit-store";
import { claimSettled, pendingClaims } from "../../../core/stickers/claims";
import { KIT_LINES, KitFlow } from "./flow";

const ACCOUNT = "account_one";
const WORDS = (batch: number) => ENGLISH_WORDS.slice(batch * 24, batch * 24 + 24);

beforeEach(() => claimSettled("hello-kept-words"));

/** A Recovery on a phone with a Kit store, as core/recovery/recovery.ts builds it: save() to the account, and keep() into the store only after it. */
function phone(options: { kind?: string; status?: RecoveryStatus; saves?: SaveResult[]; noStore?: boolean } = {}) {
  const native = fakeNativeKitStore(options.kind);
  const store = platformKitStore(native);
  const kit = store === undefined ? undefined : savedKit(store, async () => ACCOUNT);
  const saves = [...(options.saves ?? [])];
  const sent: string[] = [];
  let made = 0;
  const r: Recovery = {
    status: async () => options.status ?? { kind: "none" },
    show: async () => {
      made += 1;
      const words = WORDS(made);
      let accountTook = false;
      return {
        words,
        save: async () => {
          sent.push(words.join(" "));
          const next = saves.shift() ?? { ok: true };
          accountTook = next.ok;
          return next;
        },
        ...(kit === undefined || options.noStore
          ? {}
          : {
              keep: async () => (accountTook ? kit.save(words.join(" ")) : { ok: false as const }),
            }),
      };
    },
    join: async () => ({ ok: true }),
    ...(kit === undefined || options.noStore ? {} : { kit }),
  };
  return { r, native, sent };
}

/** The Kit opened and its words looked at, as "Save it for me" is offered. */
async function opened(options: Parameters<typeof phone>[0] & { unseen?: boolean } = {}) {
  const p = phone(options);
  const answered = vi.fn();
  const flow = new KitFlow(() => p.r, answered);
  await flow.start();
  await flow.peel();
  if (options.unseen !== true) flow.seen();
  return { ...p, flow, answered };
}

describe("offering Save it for me", () => {
  it("is offered where the phone has a store that backs it up, and not where it could only keep it on the phone", async () => {
    const synced = phone();
    const flow = new KitFlow(() => synced.r, vi.fn());
    await flow.start();
    expect(flow.view).toMatchObject({ phase: "kit", keeping: "synced" });
    const local = phone({ kind: "local" });
    const flowLocal = new KitFlow(() => local.r, vi.fn());
    await flowLocal.start();
    // a store that keeps it on this phone only is no way back after losing the phone: not offered
    expect(flowLocal.view.keeping).toBeNull();
    await flowLocal.peel();
    await flowLocal.keepForMe();
    expect(flowLocal.view.phase).toBe("kit");
    expect(local.native.items.size).toBe(0);
    expect(pendingClaims()).not.toContain("hello-kept-words");
  });

  it("is not offered where there is no store: the web, the desktop app, a phone without Google Play services", async () => {
    for (const p of [phone({ noStore: true }), phone({ kind: "none" })]) {
      const flow = new KitFlow(() => p.r, vi.fn());
      await flow.start();
      expect(flow.view).toMatchObject({ phase: "kit", keeping: null });
      await flow.peel();
      await flow.keepForMe();
      expect(flow.view.phase).toBe("kit");
      expect(p.native.items.size).toBe(0);
    }
  });
});

describe("Save it for me", () => {
  it("is not offered before the words have been looked at once: nothing is stored, so the store is a second copy and never the only one", async () => {
    const { flow, answered, native } = await opened({ unseen: true });
    expect(flow.view).toMatchObject({ opened: true, seen: false, keeping: "synced" });
    await flow.keepForMe();
    expect(native.items.size).toBe(0);
    expect(answered).not.toHaveBeenCalled();
    flow.seen();
    await flow.keepForMe();
    expect(native.items.get(ACCOUNT)).toBe(WORDS(1).join(" "));
    expect(answered).toHaveBeenCalledTimes(1);
  });

  it("stores the words, saves them to the account, answers the offer and counts as saved", async () => {
    const { flow, answered, native } = await opened();
    expect(flow.view).toMatchObject({ opened: true, seen: true });
    await flow.keepForMe();
    expect(native.items.get(ACCOUNT)).toBe(WORDS(1).join(" "));
    expect(answered).toHaveBeenCalledTimes(1);
    expect(flow.view).toMatchObject({ phase: "answered", words: null });
    expect(pendingClaims()).toContain("hello-kept-words");
  });

  it("keeps the words on screen with a line when the store doesn't take them, the account having them, and tries only the store again", async () => {
    const { flow, answered, native, sent } = await opened();
    native.failing.add("save");
    await flow.keepForMe();
    expect(flow.view).toMatchObject({ phase: "kit", saving: false, line: KIT_LINES.keepFailed, words: WORDS(1) });
    expect(sent).toEqual([WORDS(1).join(" ")]);
    expect(answered).not.toHaveBeenCalled();
    // the account took them: that is the saved that earns the sticker
    expect(pendingClaims()).toContain("hello-kept-words");
    // the store back: the same words are kept, and the account is not sent them again
    native.failing.clear();
    await flow.keepForMe();
    expect(sent).toHaveLength(1);
    expect(native.items.get(ACCOUNT)).toBe(WORDS(1).join(" "));
    expect(answered).toHaveBeenCalledTimes(1);
  });

  it("is busy while a retry writes the store alone, so a second tap does nothing", async () => {
    const { flow, native, sent } = await opened();
    native.failing.add("save");
    await flow.keepForMe();
    native.failing.clear();
    const retry = flow.keepForMe();
    expect(flow.view.saving).toBe(true);
    await flow.keepForMe();
    await retry;
    expect(sent).toHaveLength(1);
    expect(native.calls.filter((call) => call.startsWith("save:"))).toHaveLength(2);
  });

  it("goes on at once from I've saved it after the store failed, without sending the account the words again", async () => {
    const { flow, answered, native, sent } = await opened();
    native.failing.add("save");
    await flow.keepForMe();
    await flow.save();
    expect(sent).toHaveLength(1);
    expect(answered).toHaveBeenCalledTimes(1);
    expect(flow.view.phase).toBe("answered");
  });

  it("leaves the Kit already saved untouched when the account refuses the words, and makes new ones, as a refused save does", async () => {
    const OLD = WORDS(9).join(" ");
    const { flow, answered, native } = await opened({ saves: [{ ok: false, problem: "refused" }] });
    native.items.set(ACCOUNT, OLD);
    await flow.keepForMe();
    // never written, so nothing to put back
    expect(native.calls.some((call) => call.startsWith("save:") || call.startsWith("forget:"))).toBe(false);
    expect(native.items.get(ACCOUNT)).toBe(OLD);
    expect(flow.view).toMatchObject({ refused: true, words: null, line: KIT_LINES.refused });
    expect(answered).not.toHaveBeenCalled();
    await flow.makeAgain();
    expect(flow.view.words).toEqual(WORDS(2));
    flow.seen();
    await flow.keepForMe();
    expect(native.items.get(ACCOUNT)).toBe(WORDS(2).join(" "));
    expect(answered).toHaveBeenCalledTimes(1);
  });

  it("writes nothing to the store while the connection fails, so it never holds words the account may not have, then keeps both on the retry", async () => {
    const OLD = WORDS(9).join(" ");
    const { flow, answered, native } = await opened({ saves: [{ ok: false, problem: "network" }] });
    native.items.set(ACCOUNT, OLD);
    await flow.keepForMe();
    expect(flow.view).toMatchObject({ phase: "kit", line: KIT_LINES.network, words: WORDS(1) });
    expect(native.items.get(ACCOUNT)).toBe(OLD);
    expect(native.calls.some((call) => call.startsWith("save:") || call.startsWith("forget:"))).toBe(false);
    await flow.keepForMe();
    expect(native.items.get(ACCOUNT)).toBe(WORDS(1).join(" "));
    expect(answered).toHaveBeenCalledTimes(1);
  });

  it("leaves the Kit as it was when the screen is left after a connection that failed", async () => {
    const OLD = WORDS(9).join(" ");
    const { flow, native } = await opened({ saves: [{ ok: false, problem: "network" }] });
    native.items.set(ACCOUNT, OLD);
    await flow.keepForMe();
    flow.leave();
    expect(native.items.get(ACCOUNT)).toBe(OLD);
  });

  it("finishes the store when the screen was left after the account took the words, so the two agree", async () => {
    const { flow, answered, native } = await opened();
    const keeping = flow.keepForMe();
    flow.leave();
    await keeping;
    expect(native.items.get(ACCOUNT)).toBe(WORDS(1).join(" "));
    expect(answered).not.toHaveBeenCalled();
  });

  it("does nothing before there are words, and I've saved it still waits for the words to be looked at", async () => {
    const p = phone();
    const flow = new KitFlow(() => p.r, vi.fn());
    await flow.start();
    await flow.keepForMe();
    expect(p.native.items.size).toBe(0);
    await flow.peel();
    await flow.save();
    expect(flow.view.phase).toBe("kit");
    flow.seen();
    await flow.save();
    expect(flow.view.phase).toBe("answered");
    expect(p.native.items.size).toBe(0);
  });

  it("never puts a word in a line the person reads", async () => {
    const { flow, native } = await opened({ saves: [{ ok: false, problem: "refused" }] });
    native.failing.add("save");
    await flow.keepForMe();
    for (const word of WORDS(1)) expect(flow.view.line ?? "").not.toContain(` ${word} `);
  });
});
