import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { describe, expect, test, vi } from "vitest";
import type { ChatStore as CoreChat } from "@/core/chat/store";

import type { Uploading } from "./attachments/staging";
import { attach, endLive, isLive, liveChat, sendLive, sendStagedLive, setThreadLive, showThread, typingLive } from "./live-chat";
import { readReferenceQuote } from "./reference";
import { splitReply } from "./reply";
import { setAim, useRunAim } from "./run-aim";

const chat = () => ({ setThread: vi.fn() }) as unknown as CoreChat & { setThread: ReturnType<typeof vi.fn> };

/** What the chat was handed, each message's own id left out: it is made at the tap, and the tests below are about the rest. */
const sentOf = (fn: ReturnType<typeof vi.fn>): unknown[][] =>
  fn.mock.calls.map((call) => call.map((arg) => (typeof arg === "object" && arg !== null && "clientMessageId" in arg ? withoutId(arg) : arg)));
const withoutId = ({ clientMessageId: _id, ...rest }: { clientMessageId?: unknown }) => rest;

/** Chips the composer staged that are all up already, as the message takes them at the tap. */
function upAlready(ids: readonly string[]): Uploading {
  const refs: AttachmentRef[] = ids.map((id) => ({ id, kind: "image", name: `${id}.jpg`, mime: "image/jpeg", size: 1 }));
  return {
    chips: refs.map((ref) => ({
      id: `chip-${ref.id}`,
      attach: ref.id,
      name: ref.name,
      mime: ref.mime,
      size: 1,
      kind: "image",
      source: null,
      phase: "ready",
      percent: 100,
      ref,
    })),
    refs: () => refs,
    onUp: () => () => {},
    settled: Promise.resolve({ refs, failed: 0 }),
    retryFailed: () => undefined,
    release: () => {},
  };
}

describe("signing out", () => {
  test("lets the chat go at once: nothing it says is mirrored, and nothing goes to it, before its link is undone", () => {
    const signedOut = chat();
    const mirror = vi.fn();
    const unlink = attach(signedOut, mirror, "user-1");
    showThread("side-1");
    expect(mirror).toHaveBeenCalledTimes(1);
    expect(liveChat()?.account).toBe("user-1");
    endLive();
    expect(isLive()).toBe(false);
    expect(liveChat()).toBeNull();
    showThread(null);
    setThreadLive("side-1", { pinned: true });
    expect(mirror).toHaveBeenCalledTimes(1);
    expect(signedOut.setThread).not.toHaveBeenCalled();
    // the next person's chat links as before, and the first one's late unlink leaves it linked
    const next = chat();
    attach(next, vi.fn(), "user-2");
    unlink();
    expect(liveChat()?.chat).toBe(next);
    expect(liveChat()?.account).toBe("user-2");
    expect(liveChat()?.thread).toBeNull();
  });
});

describe("a reply", () => {
  const replying = (items: { key: string; seq?: number }[]) => {
    const send = vi.fn();
    const live = { send, steer: vi.fn(), getSnapshot: () => ({ items, cards: [], runs: [] }) } as unknown as CoreChat;
    attach(live, vi.fn(), "user-1");
    return send;
  };

  test("names the message it answers by the id your Sylo knows it by, with the words it quotes", () => {
    const send = replying([
      { key: "p:client-1", seq: 1 },
      { key: "s:said-2", seq: 2 },
    ]);
    sendLive("> Booked.\n\nthanks", { rowId: "s:said-2", quote: "Booked." });
    sendLive("> Hello\n\nand again", { rowId: "p:client-1", quote: "Hello" });
    expect(sentOf(send)).toEqual([
      ["> Booked.\n\nthanks", { replyTo: { messageId: "said-2", quote: "Booked." } }],
      ["> Hello\n\nand again", { replyTo: { messageId: "client-1", quote: "Hello" } }],
    ]);
    endLive();
  });

  test("carries the words selected in the message, when it answers those alone", () => {
    const send = replying([{ key: "s:said-2", seq: 2 }]);
    sendLive("> for 8\n\nmake it 9", { rowId: "s:said-2", quote: "for 8", selected: "for 8" });
    expect(sentOf(send)[0]?.[1]).toEqual({ replyTo: { messageId: "said-2", quote: "for 8", selected: "for 8" } });
    endLive();
  });

  test("goes with its quote lines alone when the message is still on its way, or is not in the chat, or is not a message", () => {
    const send = replying([{ key: "p:sending" }]);
    sendLive("> Hi\n\nthere", { rowId: "p:sending", quote: "Hi" });
    sendLive("> Gone\n\nthere", { rowId: "s:gone", quote: "Gone" });
    sendLive("> Card\n\nthere", { rowId: "card-9", quote: "Card" });
    sendLive("plain");
    expect(sentOf(send).map((call) => call[1])).toEqual([{}, {}, {}, {}]);
    endLive();
  });
});

describe("a tap on a quick reply", () => {
  const tapping = () => {
    const send = vi.fn();
    attach({ send, steer: vi.fn(), getSnapshot: () => ({ items: [], cards: [], runs: [] }) } as unknown as CoreChat, vi.fn(), "user-1");
    return send;
  };

  test("says which message of your Sylo's it is a tap on, by the id your Sylo knows it by", () => {
    const send = tapping();
    sendLive("Yes, book it", undefined, "s:said-2:0");
    expect(sentOf(send)).toEqual([["Yes, book it", { tapped: "said-2" }]]);
    endLive();
  });

  test("names a stand-in for a message your Sylo has not kept, so the words are never read as typed", () => {
    const send = tapping();
    sendLive("Yes, book it", undefined, "a-12:0");
    expect(sentOf(send)).toEqual([["Yes, book it", { tapped: "unsent" }]]);
    endLive();
  });

  test("is sent as a tap and not steered into a run the composer is aimed at: a steer cannot say it is a tap, and the aim stays for the next message", () => {
    const send = vi.fn();
    const steer = vi.fn();
    attach({ send, steer, getSnapshot: () => ({ items: [], cards: [], runs: [{ runId: "run-1" }] }) } as unknown as CoreChat, vi.fn(), "user-1");
    setAim({ runId: "run-1", title: "Report", thread: null });
    sendLive("Yes, book it", undefined, "s:said-2:0");
    expect(steer).not.toHaveBeenCalled();
    expect(sentOf(send)).toEqual([["Yes, book it", { tapped: "said-2" }]]);
    expect(useRunAim.getState().aim?.runId).toBe("run-1");
    sendLive("typed");
    expect(steer.mock.calls.map((call) => call[0])).toEqual(["run-1"]);
    endLive();
  });

  test("is not marked on words that were typed", () => {
    const send = tapping();
    sendLive("Yes, book it");
    expect(sentOf(send)).toEqual([["Yes, book it", {}]]);
    endLive();
  });
});

describe("a reply aimed at a task (Reply in chat on a task)", () => {
  const linkedTo = (runs: readonly { runId: string }[] = [{ runId: "run-1" }]) => {
    const send = vi.fn();
    const steer = vi.fn();
    const sendAttached = vi.fn();
    attach(
      { send, steer, sendAttached, takesAttachments: true, getSnapshot: () => ({ items: [], cards: [], runs }) } as unknown as CoreChat,
      vi.fn(),
      "user-1",
    );
    return { send, steer, sendAttached };
  };

  test("carries the task it is about over its words, which every screen draws as that task", () => {
    const { steer } = linkedTo();
    setAim({ runId: "run-1", title: "Log into Wise with UK login", thread: null });
    sendLive("continue with this, what's blocking u");
    const [runId, words] = steer.mock.calls[0] ?? [];
    expect(runId).toBe("run-1");
    const { quote, body } = splitReply(words);
    expect(body).toBe("continue with this, what's blocking u");
    expect(readReferenceQuote(quote ?? "")).toEqual({ kind: "task", label: "Log into Wise with UK login" });
    endLive();
  });

  test("keeps the quote a message already opens with: a reply to a message names that message", () => {
    const { steer } = linkedTo();
    setAim({ runId: "run-1", title: "Report", thread: null });
    sendLive("> Booked for 8.\n\nthanks");
    expect(steer.mock.calls[0]?.[1]).toBe("> Booked for 8.\n\nthanks");
    endLive();
  });

  test("goes to the chat with the task over its words when it carries a picture, which a steer cannot", () => {
    const { steer, sendAttached } = linkedTo();
    setAim({ runId: "run-1", title: "Report", thread: null });
    sendStagedLive("is this the one", undefined, upAlready(["att-1"]));
    expect(steer).not.toHaveBeenCalled();
    expect(sendAttached.mock.calls[0]?.[0]).toBe("> About this task: Report\n\nis this the one");
    expect(useRunAim.getState().aim).toBeNull();
    endLive();
  });

  test("leaves the aim for the next message when the picture has no words to put the task over", () => {
    const { sendAttached } = linkedTo();
    setAim({ runId: "run-1", title: "Report", thread: null });
    sendStagedLive("", undefined, upAlready(["att-1"]));
    expect(sendAttached.mock.calls[0]?.[0]).toBe("");
    expect(useRunAim.getState().aim?.runId).toBe("run-1");
    endLive();
    useRunAim.setState({ aim: null, ended: null });
  });

  test("names the message a reply with a picture answers, as a reply without one does", () => {
    const sendAttached = vi.fn();
    const items = [{ kind: "sylo", key: "s:m-7", seq: 4, text: "Booked for 8." }];
    attach({ sendAttached, takesAttachments: true, getSnapshot: () => ({ items, cards: [], runs: [] }) } as unknown as CoreChat, vi.fn(), "user-1");
    sendStagedLive("> Booked for 8.\n\nthis one?", { rowId: "s:m-7", quote: "Booked for 8." }, upAlready(["att-1"]));
    expect(sentOf(sendAttached)[0]?.[2]).toEqual({ replyTo: { messageId: "m-7", quote: "Booked for 8." } });
    endLive();
  });
});

describe("typing", () => {
  test("reaches the chat once a second, and at the first key after a send", () => {
    const typing = vi.fn();
    const send = vi.fn();
    attach({ typing, send, steer: vi.fn(), getSnapshot: () => ({ items: [], cards: [], runs: [] }) } as unknown as CoreChat, vi.fn(), "user-1");
    typingLive(10_000);
    typingLive(10_500);
    typingLive(10_999);
    expect(typing).toHaveBeenCalledTimes(1);
    sendLive("Dinner Friday?");
    typingLive(11_100);
    expect(typing).toHaveBeenCalledTimes(2);
    typingLive(12_100);
    expect(typing).toHaveBeenCalledTimes(3);
    endLive();
    typingLive(20_000);
    expect(typing).toHaveBeenCalledTimes(3);
  });
});
