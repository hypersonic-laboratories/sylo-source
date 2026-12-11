// The scripted host drops and brings back a computer (`setHostOnline`), as the pictures of the offline view need: its sessions stay listed, words written meanwhile wait in the
// outbox and are refused nowhere, and the return sends them oldest first, once.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFixture } from "./fixture";
import { forgetStartKey, resetCode, setForeground, useCode } from "./store";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  setForeground(undefined);
  resetCode();
  forgetStartKey();
  vi.useRealTimers();
});

describe("the scripted computer going away and coming back", () => {
  it("keeps the session, queues what is written and sends it in order when the computer returns", async () => {
    const host = createFixture("interrupted");
    const key = host.focus ?? "";
    const kinds = () => useCode.getState().threads[key]?.sent.map((m) => m.state.kind);
    const lines = () => useCode.getState().threads[key]?.lines ?? [];
    useCode.getState().attach(host);
    useCode.getState().open(key);
    await vi.advanceTimersByTimeAsync(3000);
    const before = lines().length;
    host.setHostOnline("host-bison", false);
    await vi.advanceTimersByTimeAsync(100);
    expect(useCode.getState().snapshot.sessions.some((s) => s.key === key)).toBe(true);
    await useCode.getState().send("one");
    await useCode.getState().send("two");
    expect(kinds()).toEqual(["queued", "queued"]);
    expect(lines()).toHaveLength(before);
    host.setHostOnline("host-bison", true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(kinds()).toEqual(["delivered", "delivered"]);
    expect(lines().length).toBeGreaterThan(before);
  });
});

describe("the scripted address that takes the computer away and brings it back", () => {
  it("an older computer that drops with an unanswered send resends once inside nine minutes of the try", async () => {
    const host = createFixture("interrupted", { failSends: 1, older: true });
    const key = host.focus ?? "";
    useCode.getState().attach(host);
    useCode.getState().open(key);
    await vi.advanceTimersByTimeAsync(3000);
    await useCode.getState().send("first");
    await vi.advanceTimersByTimeAsync(100);
    // the answer was lost and the computer went with it: the words wait to be checked, and an older computer cannot say
    expect(useCode.getState().threads[key]?.sent[0]?.state.kind).toBe("unknown");
    expect(useCode.getState().snapshot.hosts.every((h) => !h.online)).toBe(true);
    host.setHostOnline("host-bison", true);
    await vi.advanceTimersByTimeAsync(100);
    // back inside nine minutes: the same key goes once more and is taken
    expect(useCode.getState().threads[key]?.sent[0]?.state.kind).toBe("delivered");
  });

  it("does not send an older computer's words again when it comes back after nine minutes", async () => {
    const host = createFixture("interrupted", { failSends: 1, older: true });
    const key = host.focus ?? "";
    useCode.getState().attach(host);
    useCode.getState().open(key);
    await vi.advanceTimersByTimeAsync(3000);
    await useCode.getState().send("first");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    host.setHostOnline("host-bison", true);
    await vi.advanceTimersByTimeAsync(100);
    expect(useCode.getState().threads[key]?.sent[0]?.state).toMatchObject({ kind: "manual", late: true });
  });
});

describe("words in doubt are never left waiting for a computer that is back", () => {
  it("a return told while the app is not in front still resolves the row once the list is published: past nine minutes it asks the person", async () => {
    let active = true;
    let back: (() => void) | undefined;
    setForeground({
      active: () => active,
      onActive: (listener) => {
        back = listener;
        return () => undefined;
      },
    });
    const host = createFixture("interrupted", { failSends: 1, older: true });
    const key = host.focus ?? "";
    useCode.getState().attach(host);
    useCode.getState().open(key);
    await vi.advanceTimersByTimeAsync(3000);
    await useCode.getState().send("first");
    await vi.advanceTimersByTimeAsync(100);
    expect(useCode.getState().threads[key]?.sent[0]?.state.kind).toBe("unknown");
    active = false;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    // the computer's return is told, but the store's list still has it away: the check found nothing to ask
    host.setHostOnline("host-bison", true);
    await vi.advanceTimersByTimeAsync(100);
    // the bound counts from the send, so the row was handed over long ago, and the return only asks again
    expect(useCode.getState().threads[key]?.sent[0]?.state).toMatchObject({ kind: "manual", doubt: true });
    active = true;
    back?.();
    await vi.advanceTimersByTimeAsync(100);
    expect(useCode.getState().threads[key]?.sent[0]?.state).toMatchObject({ kind: "manual", late: true });
  });
});
