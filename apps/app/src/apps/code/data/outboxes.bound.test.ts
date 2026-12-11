/** A send that goes out and is not taken is never left "Checking" for ever: it says "Not sent" (Retry, Delete) within NOT_SENT_AFTER_MS, whatever the computer is doing. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { NOT_SENT_AFTER_MS } from "@/features/chat/send-foot";
import { useCode } from "../store";
import { closeCodeCache, openCodeCache } from "./cache";
import { attachView, discard, enqueue, ensureBox, resetOutboxes, retry } from "./outboxes";
import { fakeSealer, memoryShelf } from "./test-rig";
import type { SendAnswer, Transport } from "./transport";

const ID = "h1.s1";
const KEY = { hostId: "h1", session: "s1" };
const TARGET = { hostId: "h1", session: "s1" };

type Ask = { key: string; text: string; again?: "send" | "check" | undefined };
let asks: Ask[];
let answer: (ask: Ask) => Promise<SendAnswer>;

const transport = (): Transport =>
  ({ send: (_key: unknown, args: Ask) => answer(args), connected: () => true, silentFor: () => undefined }) as unknown as Transport;
const entry = () => ensureBox(ID).snap.entries[0];

beforeEach(() => {
  vi.useFakeTimers();
  closeCodeCache(true);
  openCodeCache(fakeSealer(), memoryShelf());
  asks = [];
  answer = async () => ({ state: "unreachable", code: "offline" });
  attachView(ID, { key: KEY, transport: transport(), host: "Bison", blocks: () => [] });
});
afterEach(() => {
  resetOutboxes();
  closeCodeCache(true);
  vi.useRealTimers();
});

const sendWords = async (text = "BRAVO-B") => {
  const key = enqueue(ID, TARGET, { text });
  await vi.advanceTimersByTimeAsync(0);
  return key;
};

describe("words that went out and were not taken", () => {
  it("a computer that answers nothing (it vanished with no close frame): Not sent within the bound, never Checking for ever", async () => {
    answer = (ask) => (asks.push(ask), new Promise<SendAnswer>(() => undefined));
    await sendWords();
    expect(entry()).toMatchObject({ text: "BRAVO-B" });
    expect(entry()?.refused).not.toBe(true);
    await vi.advanceTimersByTimeAsync(NOT_SENT_AFTER_MS + 100);
    expect(entry()).toMatchObject({ refused: true, checking: false });
    expect(entry()?.problem).toBeTruthy();
  });

  it("a computer the edge calls offline: Checking, then Not sent within the bound (it was Checking until the computer came back)", async () => {
    await sendWords();
    expect(entry()?.checking).toBe(true);
    await vi.advanceTimersByTimeAsync(NOT_SENT_AFTER_MS + 100);
    expect(entry()).toMatchObject({ refused: true, checking: false });
    // nothing was lost: the words are still the row's, under the same key, for Retry or Delete
    expect(entry()?.text).toBe("BRAVO-B");
  });

  it("Retry goes under the same key, asked about first, and a computer that took the words clears the row", async () => {
    const key = await sendWords();
    await vi.advanceTimersByTimeAsync(NOT_SENT_AFTER_MS + 100);
    expect(entry()?.refused).toBe(true);
    answer = async (ask) => (asks.push(ask), { state: "written" });
    retry(ID, key);
    await vi.advanceTimersByTimeAsync(10);
    expect(asks.length).toBeGreaterThan(0);
    expect(asks.every((ask) => ask.key === key)).toBe(true);
    expect(entry()).toMatchObject({ taken: true, refused: false });
  });

  it("an answer that comes after the bound says the words went: the row is not Not sent any more", async () => {
    let settle: (a: SendAnswer) => void = () => undefined;
    answer = () => new Promise<SendAnswer>((resolve) => (settle = resolve));
    await sendWords();
    await vi.advanceTimersByTimeAsync(NOT_SENT_AFTER_MS + 100);
    expect(entry()?.refused).toBe(true);
    settle({ state: "written" });
    await vi.advanceTimersByTimeAsync(10);
    expect(entry()).toMatchObject({ taken: true, refused: false });
  });

  it("Delete takes the unsent row away", async () => {
    const key = await sendWords();
    await vi.advanceTimersByTimeAsync(NOT_SENT_AFTER_MS + 100);
    discard(ID, key);
    expect(ensureBox(ID).snap.entries).toHaveLength(0);
  });

  it("while this device has no link to your Sylo the words wait for it: not unsent, and the clock starts over", async () => {
    const was = useCode.getState().snapshot;
    useCode.setState({ snapshot: { ...was, unavailable: true } });
    try {
      await sendWords();
      await vi.advanceTimersByTimeAsync(NOT_SENT_AFTER_MS + 100);
      expect(entry()?.refused).not.toBe(true);
      useCode.setState({ snapshot: { ...was, unavailable: false } });
      await vi.advanceTimersByTimeAsync(NOT_SENT_AFTER_MS + 100);
      expect(entry()?.refused).toBe(true);
    } finally {
      useCode.setState({ snapshot: was });
    }
  });
});
