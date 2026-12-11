import { encodeServerFrame } from "@sylo/protocol/client/codec";
import type { OnboardingFrame, OnboardingStep } from "@sylo/protocol/client/frames";
import { ChatSession } from "@sylo/protocol/client/session";
import { ROUTINE_SET_MINOR } from "@sylo/protocol/client/watch";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ANSWER_TIMEOUT_MS, LiveOnboarding, type OnboardingLink } from "./live";
import type { PlaceLookup } from "./place";

type Heard = Parameters<OnboardingLink["onOnboarding"]>[0];

/** A chat's guided-start seam, with the frames it would be told. */
function fakeChat(options: { companion?: boolean; sends?: boolean; refuses?: boolean } = {}) {
  const listeners = new Set<Heard>();
  const sent: { opId: string; step: OnboardingStep }[] = [];
  const chat = {
    marker: undefined as OnboardingFrame | undefined,
    get onboarding() {
      return chat.marker;
    },
    getSnapshot: () => ({ ...(options.companion ? { isCompanion: true as const } : {}), isOpen: chat.open }) as ReturnType<OnboardingLink["getSnapshot"]>,
    told: [] as string[],
    open: false,
    setPlace(text?: string) {
      if (options.refuses === true) return false;
      if (text !== undefined) chat.told.push(text);
      return true;
    },
    skipOnboarding(opId: string, step: OnboardingStep) {
      sent.push({ opId, step });
      return options.sends !== false;
    },
    onOnboarding(listener: Heard) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    say(marker: OnboardingFrame | undefined) {
      chat.marker = marker;
      for (const listener of listeners) listener({ kind: "onboarding" });
    },
    answer(opId: string, outcome: "done" | "refused" | "offline" | "unsupported", code?: string) {
      for (const listener of listeners) listener({ kind: "onboarding_answer", opId, outcome, ...(code === undefined ? {} : { code }) });
    },
    sent,
    listeners,
  };
  return chat;
}

const asked: OnboardingFrame = { type: "onboarding", email: "asked", import: "open" };

function holder() {
  let n = 0;
  return new LiveOnboarding({ newId: () => `op-${++n}` });
}

describe("the live guided start", () => {
  test("holds no marker before one is told, and the marker as it is told after", () => {
    const live = holder();
    const chat = fakeChat();
    expect(live.state.marker).toBeUndefined();
    live.link(chat);
    expect(live.state).toMatchObject({ marker: undefined, linked: true, companion: false });
    chat.say(asked);
    expect(live.state.marker).toEqual(asked);
    chat.say({ type: "onboarding", email: "skipped", import: "asked" });
    expect(live.state.marker).toMatchObject({ email: "skipped", import: "asked" });
    chat.say(undefined);
    expect(live.state.marker).toBeUndefined();
  });

  test("reads a marker the chat already holds when it is linked, and says when the chat is a companion's", () => {
    const live = holder();
    const chat = fakeChat({ companion: true });
    chat.marker = asked;
    live.link(chat);
    expect(live.state).toMatchObject({ marker: asked, companion: true });
  });

  test("tells its subscribers of each change", () => {
    const live = holder();
    const chat = fakeChat();
    live.link(chat);
    let told = 0;
    const off = live.subscribe(() => {
      told += 1;
    });
    chat.say(asked);
    expect(told).toBe(1);
    off();
    chat.say(undefined);
    expect(told).toBe(1);
  });

  test("sends Not now once for a step, whatever the taps, and keeps the card spent until the result", () => {
    const live = holder();
    const chat = fakeChat();
    live.link(chat);
    chat.say(asked);
    expect(live.skip("email")).toBe(true);
    expect(live.skip("email")).toBe(false);
    expect(live.skip("email")).toBe(false);
    expect(chat.sent).toEqual([{ opId: "op-1", step: "email" }]);
    expect(live.state.answers.byStep.email).toBe("answering");
    chat.answer("op-1", "done");
    expect(live.state.answers.byStep.email).toBe("spent");
    expect(live.skip("email")).toBe(false);
    expect(chat.sent).toHaveLength(1);
  });

  test("puts the taps back when the result is a refusal that settles nothing, so a second tap can send", () => {
    const live = holder();
    const chat = fakeChat();
    live.link(chat);
    live.skip("import");
    chat.answer("op-1", "refused", "unavailable");
    expect(live.state.answers.byStep.import).toBeUndefined();
    expect(live.skip("import")).toBe(true);
    expect(chat.sent.map((each) => each.opId)).toEqual(["op-1", "op-2"]);
    chat.answer("op-2", "refused", "settled");
    expect(live.state.answers.byStep.import).toBe("spent");
  });

  test("puts the taps back when the connection could not send it, even if it says so before the send returns", () => {
    const live = holder();
    const chat = fakeChat();
    chat.skipOnboarding = (opId: string, step: OnboardingStep) => {
      chat.sent.push({ opId, step });
      chat.answer(opId, "offline");
      return true;
    };
    live.link(chat);
    expect(live.skip("email")).toBe(true);
    expect(live.state.answers.byStep.email).toBeUndefined();
  });

  test("sends nothing without a chat, and lets everything go with the chat it held", () => {
    const live = holder();
    expect(live.skip("email")).toBe(false);
    const chat = fakeChat();
    live.link(chat);
    chat.say(asked);
    live.skip("email");
    live.unlink(fakeChat());
    expect(live.state.marker).toEqual(asked);
    live.unlink(chat);
    expect(live.state).toMatchObject({ marker: undefined, linked: false });
    expect(live.state.answers.byStep).toEqual({});
    expect(chat.listeners.size).toBe(0);
    expect(live.skip("email")).toBe(false);
  });

  test("hears only the chat it is linked to now", () => {
    const live = holder();
    const first = fakeChat();
    const second = fakeChat();
    live.link(first);
    live.link(second);
    expect(first.listeners.size).toBe(0);
    first.say(asked);
    expect(live.state.marker).toBeUndefined();
    second.say(asked);
    expect(live.state.marker).toEqual(asked);
  });

  describe("when Not now is not answered", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    test("gives the taps back after ten seconds and says it did not go through, so a second tap can send", () => {
      expect(ANSWER_TIMEOUT_MS).toBe(10_000);
      const live = holder();
      const chat = fakeChat();
      live.link(chat);
      chat.say(asked);
      live.skip("email");
      vi.advanceTimersByTime(ANSWER_TIMEOUT_MS - 1);
      expect(live.state.answers.byStep.email).toBe("answering");
      expect(live.state.answers.failed.email).toBeUndefined();
      vi.advanceTimersByTime(1);
      expect(live.state.answers.byStep.email).toBeUndefined();
      expect(live.state.answers.failed.email).toBe(true);
      expect(live.skip("email")).toBe(true);
      expect(live.state.answers.failed.email).toBeUndefined();
      expect(chat.sent.map((each) => each.opId)).toEqual(["op-1", "op-2"]);
    });

    test("does not time out an answer that came, and ignores one that comes after the timeout", () => {
      const live = holder();
      const chat = fakeChat();
      live.link(chat);
      live.skip("email");
      chat.answer("op-1", "done");
      vi.advanceTimersByTime(ANSWER_TIMEOUT_MS * 2);
      expect(live.state.answers).toMatchObject({ byStep: { email: "spent" }, failed: {} });
      live.skip("import");
      vi.advanceTimersByTime(ANSWER_TIMEOUT_MS);
      chat.answer("op-2", "done");
      expect(live.state.answers.byStep.import).toBeUndefined();
      expect(live.state.answers.failed.import).toBe(true);
    });

    test("says it did not go through when the server refuses, or the connection could not send", () => {
      const live = holder();
      const chat = fakeChat();
      live.link(chat);
      live.skip("import");
      chat.answer("op-1", "refused", "unavailable");
      expect(live.state.answers).toMatchObject({ byStep: {}, failed: { import: true } });
      chat.skipOnboarding = (opId: string, step: OnboardingStep) => {
        chat.sent.push({ opId, step });
        return false;
      };
      expect(live.skip("email")).toBe(false);
      expect(live.state.answers).toMatchObject({ byStep: {}, failed: { import: true, email: true } });
    });

    test("lets go of the wait with the chat", () => {
      const live = holder();
      const chat = fakeChat();
      live.link(chat);
      live.skip("email");
      live.unlink(chat);
      vi.advanceTimersByTime(ANSWER_TIMEOUT_MS * 2);
      expect(live.state.answers.failed).toEqual({});
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});

describe("the place step's taps", () => {
  test("a place is told through the linked chat as one place_set, and to none when no chat is linked", () => {
    const live = holder();
    expect(live.tellPlace("Oakland, California, United States")).toBe(false);
    const chat = fakeChat();
    live.link(chat);
    expect(live.tellPlace("Oakland, California, United States")).toBe(true);
    expect(chat.told).toEqual(["Oakland, California, United States"]);
  });

  test("Not now on the place card sends a skip of the place step, once", () => {
    const live = holder();
    const chat = fakeChat();
    live.link(chat);
    chat.say({ type: "onboarding", email: "skipped", import: "skipped", place: "asked" });
    expect(live.skip("place")).toBe(true);
    expect(live.skip("place")).toBe(false);
    expect(chat.sent).toEqual([{ opId: "op-1", step: "place" }]);
  });
});

describe("Enable location, kept in the holder", () => {
  const PLACE: OnboardingFrame = { type: "onboarding", email: "skipped", import: "skipped", place: "asked" };
  const logged: [string, number][] = [];
  const placeHolder = (locate: () => Promise<PlaceLookup>) => new LiveOnboarding({ locate, log: (stage, ms) => void logged.push([stage, ms]) });
  const flush = () => vi.advanceTimersByTimeAsync(0);

  beforeEach(() => {
    vi.useFakeTimers();
    logged.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  test("sends the geocoded place and clears when the marker reaches set", async () => {
    const live = placeHolder(async () => ({ text: "Lisboa, Portugal" }));
    const chat = fakeChat();
    chat.open = true;
    live.link(chat);
    chat.say(PLACE);
    void live.locatePlace();
    await flush();
    expect(chat.told).toEqual(["Lisboa, Portugal"]);
    expect(live.state.placeStage).toEqual({ stage: "sending", typed: false });
    chat.say({ ...PLACE, place: "set" });
    expect(live.state.placeStage).toEqual({ stage: "idle" });
    expect(logged.map(([stage]) => stage)).toEqual(["geocoded", "sent"]);
  });

  test("opens the typed field with a note and the line when the marker never reaches set", async () => {
    const live = placeHolder(async () => ({ text: "Lisboa, Portugal" }));
    const chat = fakeChat();
    live.link(chat);
    chat.say(PLACE);
    void live.locatePlace();
    await flush();
    vi.advanceTimersByTime(ANSWER_TIMEOUT_MS + 1);
    expect(live.state.placeStage).toEqual({ stage: "typing", note: "Couldn't save that. Check it and tap Save.", prefill: "Lisboa, Portugal" });
    expect(logged.map(([stage]) => stage)).toEqual(["geocoded", "queued", "timed_out"]);
  });

  test("opens the typed field at once when the chat can't carry the place", async () => {
    const live = placeHolder(async () => ({ text: "Lisboa, Portugal" }));
    live.link(fakeChat({ refuses: true }));
    void live.locatePlace();
    await flush();
    expect(live.state.placeStage).toMatchObject({ stage: "typing", prefill: "Lisboa, Portugal" });
    expect(logged.map(([stage]) => stage)).toEqual(["geocoded", "refused"]);
  });

  test("a denied or failed lookup opens the typed field with the lookup's note and sends nothing", async () => {
    const live = placeHolder(async () => ({ denied: true }));
    const chat = fakeChat();
    live.link(chat);
    void live.locatePlace();
    await flush();
    expect(live.state.placeStage).toEqual({ stage: "typing", note: "No problem, type it in.", prefill: undefined });
    expect(chat.told).toEqual([]);
  });

  test("a card that mounts again meanwhile finds the stage in the holder, not idle", async () => {
    let finish: (lookup: PlaceLookup) => void = () => undefined;
    const live = placeHolder(() => new Promise<PlaceLookup>((resolve) => void (finish = resolve)));
    live.link(fakeChat());
    void live.locatePlace();
    expect(live.state.placeStage).toEqual({ stage: "looking" });
    const remounted = live.state; // what a new subscriber reads
    expect(remounted.placeStage.stage).toBe("looking");
    finish({ failed: true });
    await flush();
    expect(live.state.placeStage.stage).toBe("typing");
  });

  test("a typed place that is not kept returns to the typed field with the note", () => {
    const live = placeHolder(async () => ({ failed: true }));
    live.link(fakeChat());
    expect(live.tellPlace("Lisboa")).toBe(true);
    expect(live.state.placeStage).toEqual({ stage: "sending", typed: true });
    vi.advanceTimersByTime(ANSWER_TIMEOUT_MS + 1);
    expect(live.state.placeStage).toMatchObject({ stage: "typing", prefill: "Lisboa" });
  });

  test("with the app sent away and back around a fast lookup, the place still lands after the reconnect and the marker reaches set", async () => {
    const session = new ChatSession({ afterSeq: 0, client: "test/1.0", now: () => 0, newId: () => "id-1" });
    const frames: unknown[] = [];
    const take = (step: { readonly frames: readonly string[] }) => frames.push(...step.frames.map((wire) => JSON.parse(wire)));
    const chat = fakeChat();
    chat.setPlace = (text) => {
      const step = session.setPlace(text);
      take(step);
      return !step.events.some((event) => event.kind === "not_sent");
    };
    const live = placeHolder(async () => ({ text: "Lisboa, Portugal" }));
    live.link(chat);
    chat.say(PLACE);
    // the permission dialog stopped the chat: no connection is open when the lookup ends
    void live.locatePlace();
    await flush();
    expect(frames.filter((frame) => (frame as { type: string }).type === "place_set")).toEqual([]);
    session.connected();
    const minor = { type: "welcome", minor: ROUTINE_SET_MINOR, latestSeq: 0, serverMinor: ROUTINE_SET_MINOR } as const;
    take(session.received(encodeServerFrame(minor)));
    expect(frames.filter((frame) => (frame as { type: string }).type === "place_set")).toEqual([{ v: 1, type: "place_set", text: "Lisboa, Portugal" }]);
    chat.say({ ...PLACE, place: "set" });
    expect(live.state.placeStage).toEqual({ stage: "idle" });
    expect(vi.getTimerCount()).toBe(0);
  });
});
