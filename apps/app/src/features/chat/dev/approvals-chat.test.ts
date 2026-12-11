// The confirm-side-chat dev state's stand-in: the Chat tab's badge (nav/accessory `useChatBadge`) reads the approvals chat's snapshot and its
// confirm cards, so a card the pretend chat holds must count there, and stop counting once it is answered.
import type { ConfirmCardFrame } from "@sylo/protocol/client/frames";
import { describe, expect, test, vi } from "vitest";

import { cardsWaiting } from "../../../nav/accessory/waiting.ts";
import { PretendAutonomyChat } from "../../autonomy/pretend.ts";
import { asApprovalsChat } from "./approvals-chat.ts";

const card = { cardId: "confirm-1", expires: Date.now() + 180_000, what: "command", command: "note add", flags: { text: "Dentist" }, thread: "side" } as Omit<
  ConfirmCardFrame,
  "type" | "state"
>;

const count = (chat: ReturnType<typeof asApprovalsChat>) => cardsWaiting(chat.getSnapshot(), null);

describe("asApprovalsChat", () => {
  test("holds a side chat's open confirm card where the badge counts it, and drops it when answered", () => {
    vi.useFakeTimers();
    const pretend = new PretendAutonomyChat({ level: "conservative" });
    pretend.confirmIn = 900;
    const chat = asApprovalsChat(pretend);
    expect(count(chat)).toBe(0);
    pretend.open(card);
    expect(count(chat)).toBe(1);
    pretend.confirm("confirm-1", true);
    vi.advanceTimersByTime(1000);
    expect(count(chat)).toBe(0);
    vi.useRealTimers();
  });

  test("keeps one snapshot until a confirm card changes, so a screen reading it is not redrawn for nothing", () => {
    const pretend = new PretendAutonomyChat({ level: "conservative" });
    const chat = asApprovalsChat(pretend);
    const first = chat.getSnapshot();
    expect(chat.getSnapshot()).toBe(first);
    pretend.open(card);
    expect(chat.getSnapshot()).not.toBe(first);
    expect(chat.getSnapshot()).toBe(chat.getSnapshot());
  });

  test("tells the badge when the cards change", () => {
    const pretend = new PretendAutonomyChat({ level: "conservative" });
    const chat = asApprovalsChat(pretend);
    const heard = vi.fn();
    chat.subscribe(heard);
    pretend.open(card);
    expect(heard).toHaveBeenCalled();
  });
});
