import { describe, expect, it, vi } from "vitest";

import type { HandedTake } from "./controller";
import { rowIdOf, VoiceDesk } from "./desk";

const TAKE: HandedTake = { bytes: new Uint8Array([1, 2, 3]), format: "webm", ms: 4000, peak: 0.7 };

function harness() {
  let now = 1000;
  let n = 0;
  const sent: Array<{ take: HandedTake; thread: string | null }> = [];
  let answer: (desk: VoiceDesk) => string | undefined = () => `cm-${++n}`;
  const desk: VoiceDesk = new VoiceDesk({
    now: () => now++,
    newId: () => `x${++n}`,
    send: (take, thread) => {
      sent.push({ take, thread });
      return answer(desk);
    },
  });
  return {
    desk,
    sent,
    answer: (fn: (desk: VoiceDesk) => string | undefined) => {
      answer = fn;
    },
  };
}

describe("a take on its way", () => {
  it("shows at once with the id its message will have, and leaves when that message is in the thread", () => {
    const h = harness();
    const heard = vi.fn();
    h.desk.subscribe(heard);
    const id = h.desk.add(TAKE, null);
    expect(id).toBe(rowIdOf("cm-1"));
    expect(h.desk.inChat(null)).toEqual([{ id, thread: null, at: 1000, ms: 4000, status: "sending", again: false }]);
    expect(heard).toHaveBeenCalledTimes(1);
    h.desk.settle(new Set(["p:other"]));
    expect(h.desk.inChat(null)).toHaveLength(1);
    h.desk.settle(new Set([id]));
    expect(h.desk.inChat(null)).toEqual([]);
  });

  it("belongs to the chat it was recorded in", () => {
    const h = harness();
    h.desk.add(TAKE, "side-1");
    expect(h.sent[0]?.thread).toBe("side-1");
    expect(h.desk.inChat(null)).toEqual([]);
    expect(h.desk.inChat("side-1")).toHaveLength(1);
  });

  it("holds no bytes in what it shows", () => {
    const h = harness();
    h.desk.add(TAKE, null);
    expect(JSON.stringify(h.desk.getState())).not.toContain("bytes");
  });
});

describe("a take that could not go", () => {
  it("is a failed bubble with the take in hand, when the connection would not carry it", () => {
    const h = harness();
    h.answer((desk) => {
      desk.hear({ kind: "voice_not_sent", problem: "unsupported" });
      return undefined;
    });
    const id = h.desk.add(TAKE, null);
    expect(id.startsWith("p:local-")).toBe(true);
    expect(h.desk.inChat(null)).toMatchObject([{ id, status: "failed", code: "unsupported", again: true }]);
  });

  it("is sent again from where it stands, keeping its place and taking the id of the new send", () => {
    const h = harness();
    h.answer((desk) => {
      desk.hear({ kind: "voice_not_sent", problem: "unsupported" });
      return undefined;
    });
    const id = h.desk.add(TAKE, null);
    h.answer(() => "cm-9");
    h.desk.retry(id);
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1]?.take).toBe(TAKE);
    expect(h.desk.inChat(null)).toMatchObject([{ id: "p:cm-9", at: 1000, status: "sending" }]);
  });

  it("is too long or empty: said in words, nothing to send again", () => {
    const h = harness();
    h.answer((desk) => {
      desk.hear({ kind: "voice_not_sent", problem: "too_long" });
      return undefined;
    });
    h.desk.add(TAKE, null);
    expect(h.desk.inChat(null)).toMatchObject([{ status: "failed", code: "too_long", again: false }]);
  });
});

describe("a take your Sylo turned away", () => {
  it("keeps its bytes for a try again when a moment may mend it (busy, unavailable)", () => {
    const h = harness();
    const id = h.desk.add(TAKE, null);
    h.desk.hear({ kind: "voice_refused", clientMessageId: "cm-1", code: "busy" });
    expect(h.desk.inChat(null)).toMatchObject([{ id, status: "failed", code: "busy", again: true }]);
    h.desk.retry(id);
    expect(h.sent).toHaveLength(2);
    expect(h.desk.inChat(null)[0]?.status).toBe("sending");
  });

  it("lets go of the bytes for one that is turned away for what is in it (nothing heard, too large)", () => {
    const h = harness();
    h.desk.add(TAKE, null);
    h.desk.hear({ kind: "voice_refused", clientMessageId: "cm-1", code: "nothing_heard" });
    expect(h.desk.inChat(null)).toMatchObject([{ status: "failed", code: "nothing_heard", again: false }]);
    h.desk.retry("p:cm-1");
    expect(h.sent).toHaveLength(1);
  });

  it("ignores a refusal for a take it does not know", () => {
    const h = harness();
    const heard = vi.fn();
    h.desk.subscribe(heard);
    h.desk.hear({ kind: "voice_refused", clientMessageId: "nobody", code: "busy" });
    expect(heard).not.toHaveBeenCalled();
  });

  it("can be dismissed", () => {
    const h = harness();
    const id = h.desk.add(TAKE, null);
    h.desk.hear({ kind: "voice_refused", clientMessageId: "cm-1", code: "nothing_heard" });
    h.desk.dismiss(id);
    expect(h.desk.inChat(null)).toEqual([]);
  });

  it("keeps the bytes of the newest three failed takes only", () => {
    const h = harness();
    for (let i = 0; i < 4; i++) {
      h.desk.add(TAKE, null);
      h.desk.hear({ kind: "voice_refused", clientMessageId: `cm-${i + 1}`, code: "unavailable" });
    }
    expect(h.desk.inChat(null).map((each) => each.again)).toEqual([false, true, true, true]);
  });
});

describe("reset", () => {
  it("forgets everything when the chat is let go", () => {
    const h = harness();
    h.desk.add(TAKE, null);
    h.desk.reset();
    expect(h.desk.inChat(null)).toEqual([]);
  });
});
