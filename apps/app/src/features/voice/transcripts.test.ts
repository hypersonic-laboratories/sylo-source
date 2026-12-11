import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { VoiceEvent, VoiceProblem } from "@/core/chat/store";

import type { HandedTake } from "./controller";
import { TranscriptDesk, WRITE_WAIT_MS } from "./transcripts";

const TAKE: HandedTake = { bytes: new Uint8Array([1, 2, 3]), format: "webm", ms: 3000, peak: 0.6 };

function setup(over: { id?: string | undefined; problem?: VoiceProblem } = {}) {
  const sent: Array<{ thread: string | null }> = [];
  const dropped: string[] = [];
  const hold: { desk: TranscriptDesk | undefined } = { desk: undefined };
  const desk = new TranscriptDesk({
    draft: (_take, thread) => {
      sent.push({ thread });
      if (over.problem !== undefined) hold.desk?.hear({ kind: "voice_not_sent", problem: over.problem });
      return "id" in over ? over.id : "d-1";
    },
    drop: (id) => void dropped.push(id),
    setTimeout: (task, ms) => setTimeout(task, ms),
    clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  });
  hold.desk = desk;
  return { desk, sent, dropped };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("a take written down", () => {
  it("resolves with the words your Sylo sends back under the take's id, and is not a message", async () => {
    const { desk, sent } = setup();
    const writing = desk.write(TAKE, "side-1");
    desk.hear({ kind: "voice_text", clientMessageId: "other", text: "not mine" });
    desk.hear({ kind: "voice_text", clientMessageId: "d-1", text: "Call the dentist" });
    expect(await writing.result).toEqual({ ok: true, text: "Call the dentist" });
    expect(sent).toEqual([{ thread: "side-1" }]);
  });

  it("resolves with why when your Sylo turns the take away", async () => {
    const { desk } = setup();
    const writing = desk.write(TAKE, null);
    desk.hear({ kind: "voice_refused", clientMessageId: "d-1", code: "day_limit" });
    expect(await writing.result).toEqual({ ok: false, code: "day_limit" });
  });

  it("resolves with why when the take could not go at all", async () => {
    const empty = setup({ id: undefined, problem: "unsupported" });
    expect(await empty.desk.write(TAKE, null).result).toEqual({ ok: false, code: "unsupported" });
    const offline = setup({ id: undefined });
    expect(await offline.desk.write(TAKE, null).result).toEqual({ ok: false, code: "offline" });
  });

  it("lets a take go on cancel: the wait ends, the draft is dropped, and words that come after are ignored", async () => {
    const { desk, dropped } = setup();
    const writing = desk.write(TAKE, null);
    writing.cancel();
    expect(dropped).toEqual(["d-1"]);
    desk.hear({ kind: "voice_text", clientMessageId: "d-1", text: "late" } satisfies VoiceEvent);
    const settled = vi.fn();
    void writing.result.then(settled);
    await vi.advanceTimersByTimeAsync(WRITE_WAIT_MS * 2);
    expect(settled).not.toHaveBeenCalled();
  });

  it("gives up after the wait, drops the draft, and says it could not reach your Sylo", async () => {
    const { desk, dropped } = setup();
    const writing = desk.write(TAKE, null);
    await vi.advanceTimersByTimeAsync(WRITE_WAIT_MS);
    expect(await writing.result).toEqual({ ok: false, code: "offline" });
    expect(dropped).toEqual(["d-1"]);
  });

  it("ends every wait when the chat is let go", async () => {
    const { desk, dropped } = setup();
    const writing = desk.write(TAKE, null);
    desk.reset();
    expect(await writing.result).toEqual({ ok: false, code: "offline" });
    expect(dropped).toEqual(["d-1"]);
  });
});
