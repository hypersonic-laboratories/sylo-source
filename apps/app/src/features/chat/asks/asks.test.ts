// Every ask in Chat has two states, waiting and answered, and stands whole in the conversation. This holds that:
// - what became of an ask is kept where it was answered, and never steps back (./kept.ts), and the confirm, Vault and Locked shelves keep an answer
//   or a card through a connection that starts over;
// - every kind of ask stands at the conversation's end (./ChatAsks.tsx, the transcript's footer), none over the composer, and none scrolls inside itself.
import type { ConfirmCardFrame } from "@sylo/protocol/client/frames";
import type { VaultRequestFrame } from "@sylo/protocol/client/vault-requests";
import { describe, expect, test, vi } from "vitest";

const cache = vi.hoisted(() => ({ wipes: [] as (() => void)[], slots: [] as string[] }));
vi.mock("@/core/cache/cache", () => ({
  keepInCache: (_store: unknown, slot: string) => {
    cache.slots.push(slot);
    return () => {};
  },
  onCacheWipe: (listener: () => void) => {
    cache.wipes.push(listener);
    return () => {};
  },
}));
vi.mock("../list-items", () => ({ listedItems: (s: { items: { id: string }[] }) => s.items }));
vi.mock("../store", () => ({ useChat: { getState: () => ({ items: [{ id: "u1" }, { id: "a1" }] }) } }));

import { readFileSync } from "../../../ui/headlessChrome";
import { ANSWER_GRACE_MS, ConfirmShelf } from "../confirm/shelf";
import { VaultRequestShelf } from "../vault/shelf";
import { KEEP_MAX, keepReceipt, keptAfter, liveReceipt, newestRow, SAME_ENDING_MS, unkeepReceipt, useKept, withKept } from "./kept";
import { askHead, askPreview, openPreview, usePreviewSheet } from "./preview";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const AT = Date.UTC(2026, 11, 3, 14, 0, 0);

describe("what became of an ask stays where it was answered", () => {
  test("it is kept under the newest row, drawn there only once its card has let it go", () => {
    expect(newestRow()).toBe("a1");
    liveReceipt("approval:c1", true);
    keepReceipt("approval:c1", newestRow(), "done", "Sent to Priya", AT);
    expect(keptAfter(useKept.getState(), "a1")).toEqual([]);
    liveReceipt("approval:c1", false);
    expect(keptAfter(useKept.getState(), "a1").map((k) => k.text)).toEqual(["Sent to Priya"]);
  });

  test("a later ending of the same ask replaces its words, under the row it was first answered under", () => {
    keepReceipt("approval:c1", "u9", "neutral", "You said not now.", AT + 5);
    const kept = useKept.getState().kept.filter((k) => k.id === "approval:c1");
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({ after: "a1", text: "You said not now.", mark: "neutral" });
  });

  test("with its first row gone from the conversation, the same id is a new ask too", () => {
    const first = withKept([], { id: "y", after: "gone", mark: "done", text: "Done.", at: AT });
    expect(withKept(first, { id: "y", after: "r2", mark: "done", text: "Done.", at: AT + 1 }, (row) => row !== "gone")[0]?.after).toBe("r2");
  });

  test("long after, the same id is a new ask: it stands under the row it is answered under now", () => {
    const first = withKept([], { id: "x", after: "r1", mark: "done", text: "Done.", at: AT });
    const again = withKept(first, { id: "x", after: "r9", mark: "done", text: "Done.", at: AT + SAME_ENDING_MS + 1 });
    expect(again).toEqual([{ id: "x", after: "r9", mark: "done", text: "Done.", at: AT + SAME_ENDING_MS + 1 }]);
  });

  test("an answer still on its way is not an ending, and an Undo takes the kept copy away", () => {
    keepReceipt("routine:r1", "a1", "working", "Approved. Sending it…", AT);
    expect(useKept.getState().kept.some((k) => k.id === "routine:r1")).toBe(false);
    unkeepReceipt("approval:c1");
    expect(useKept.getState().kept.some((k) => k.id === "approval:c1")).toBe(false);
  });

  test("they are kept sealed in the account's cache, never in the device's plain storage, and a sign-out takes them", () => {
    expect(cache.slots).toContain("chat.keptReceipts");
    expect(read("./kept.ts")).not.toMatch(/state\/storage|kv\./);
    keepReceipt("confirm:z", "a1", "done", "Allowed.", AT);
    expect(useKept.getState().kept.length).toBeGreaterThan(0);
    for (const wipe of cache.wipes) wipe();
    expect(useKept.getState().kept).toEqual([]);
  });

  test("with no row to stand under nothing is kept, and only the newest are kept", () => {
    keepReceipt("held:h1", undefined, "done", "Pre-approved: sent", AT);
    expect(useKept.getState().kept.some((k) => k.id === "held:h1")).toBe(false);
    let list: ReturnType<typeof withKept> = [];
    for (let i = 0; i < KEEP_MAX + 5; i++) list = withKept(list, { id: `k${i}`, after: "a1", mark: "done", text: `${i}`, at: AT + i });
    expect(list).toHaveLength(KEEP_MAX);
    expect(list[0]?.id).toBe("k5");
  });
});

const card = (more: Partial<ConfirmCardFrame> = {}): ConfirmCardFrame => ({
  type: "confirm_card",
  cardId: "card-1",
  state: "open",
  what: "command",
  command: "note add",
  flags: { text: "Dentist on Friday" },
  expires: AT + 180_000,
  ...more,
});

describe("a receipt opens what the ask showed", () => {
  test("the preview is the ask's head, where it acts, every row and its words in full, kept as plain strings", () => {
    const preview = askPreview({
      title: "Sylo drafted an email",
      glyph: "mail",
      surface: "maya@example.com",
      rows: [
        { label: "To", value: "priya@example.com" },
        { label: "When", value: "Thursday", note: "your time" },
      ],
      detail: "Hi Priya,\n\nI'll be ten minutes late.",
    });
    expect(preview).toEqual({
      title: "Sylo drafted an email",
      art: "mail",
      lead: "maya@example.com",
      rows: [
        { label: "To", value: "priya@example.com" },
        { label: "When", value: "Thursday (your time)" },
      ],
      body: "Hi Priya,\n\nI'll be ten minutes late.",
    });
    expect(JSON.parse(JSON.stringify(preview))).toEqual(preview);
  });

  test("a preview is kept with the ending, and its picture comes back by name", () => {
    keepReceipt("vault:v9", "a1", "done", "Saved your login.", AT, { title: "Save your login", art: "login", rows: [] });
    expect(useKept.getState().kept.find((k) => k.id === "vault:v9")?.preview?.art).toBe("login");
    expect(read("./preview-art.ts")).toMatch(/login: require\("@\/assets\/clay\/keys\.webp"\)/);
  });

  test("a Locked ask keeps its head alone: the names Locked hides are never kept outside it", () => {
    const ask = { title: "Move into Locked?", glyph: "locked" as const, rows: [{ label: "Items", value: "passport.pdf" }], detail: "passport.pdf, visa.pdf" };
    expect(askHead(ask)).toEqual({ title: "Move into Locked?", art: "locked", rows: [] });
    expect(read("../locked-asks/LockedAskDock.tsx")).toMatch(/keeps="head"/);
  });

  test("a sign-out closes a preview left open, so the next person never sees it", () => {
    openPreview({ preview: { title: "Sylo drafted an email", rows: [] }, mark: "done", text: "Sent." });
    expect(usePreviewSheet.getState().open).not.toBeNull();
    for (const wipe of cache.wipes) wipe();
    expect(usePreviewSheet.getState().open).toBeNull();
  });

  test("every receipt that opens something says so with a chevron, and an ask's receipt opens its preview", () => {
    expect(read("../cards/Receipt.tsx")).toMatch(/\{onPress \? \(?\s*<SymbolView\s+name=\{CHEVRON\}/);
    expect(read("../cards/CardShell.tsx")).toMatch(/openPreview\(/);
    expect(read("./KeptReceipts.tsx")).toMatch(/openPreview\(/);
    expect(read("../../../app/(app)/chat/index.tsx")).toMatch(/<AskPreviewSheet \/>/);
  });
});

describe("a confirm card never steps back", () => {
  test("answered, it keeps its answer while the chat's list blinks, and goes only once its time is well past", () => {
    const shelf = new ConfirmShelf(new Map([["card-1", card()]]));
    shelf.answered("card-1", true);
    shelf.sync(new Map(), new Set());
    expect(shelf.list(AT)[0]?.answered).toBe(true);
    expect(shelf.list(AT + 180_000 + ANSWER_GRACE_MS + 1)).toEqual([]);
  });

  test("a card listed again after a connection started over sits still: it Appears only the first time", () => {
    const shelf = new ConfirmShelf(new Map());
    shelf.sync(new Map([["card-1", card()]]), new Set());
    expect(shelf.list(AT)[0]?.fresh).toBe(true);
    shelf.sync(new Map(), new Set());
    shelf.sync(new Map([["card-1", card()]]), new Set());
    expect(shelf.list(AT)[0]?.fresh).toBe(false);
  });
});

describe("a Vault request is never shown ended before your Sylo says so", () => {
  const request = {
    requestId: "v1",
    state: "open",
    expires: AT + 300_000,
    ask: { what: "login", op: "add", site: "united.com" },
  } as unknown as VaultRequestFrame;
  test("missing from the chat's list for a moment, it stays open; past its time, it ends as out of time", () => {
    const shelf = new VaultRequestShelf(new Map([["v1", request]]));
    shelf.sync(new Map(), AT);
    expect(shelf.list(AT)[0]?.request.state).toBe("open");
    shelf.sync(new Map(), AT + 300_001);
    expect(shelf.list(AT + 300_001)[0]?.request.state).toBe("expired");
  });
});

describe("every ask stands whole at the conversation's end", () => {
  const docks = [
    "../approval/ApprovalDock.tsx",
    "../confirm/ConfirmDock.tsx",
    "../vault/VaultRequestDock.tsx",
    "../locked-asks/LockedAskDock.tsx",
    "../../routines/RoutineDock.tsx",
    "../held/HeldDock.tsx",
  ];

  test("Chat draws them as the transcript's footer, and none of them over the composer while the conversation has a row", () => {
    const chat = read("../../../app/(app)/chat/index.tsx");
    expect(chat).toMatch(/footer=\{hasItems && !windowed \? asks : undefined\}/);
    expect(chat).not.toMatch(/<(ApprovalDock|ConfirmDock|VaultRequestDock|LockedAskDock|RoutineDock|HeldDock)\b/);
  });

  test("no kind of ask scrolls inside itself or caps its height", () => {
    for (const file of docks) {
      const source = read(file);
      expect(source, file).not.toMatch(/ScrollView|maxHeight|bodyMaxHeight/);
      expect(source, file).toMatch(/AskColumn/);
    }
    expect(read("../../routines/RoutineCard.tsx")).not.toMatch(/ScrollView|More below/);
  });

  test("a Vault answer is the card's only when the session takes it: one it can't ends the card, never a \"Done\" that didn't go", () => {
    const dock = read("../vault/VaultRequestDock.tsx");
    expect(dock).toMatch(/if \(chat\.answerVaultRequest\(requestId, outcome\)\) shelf\.answered\(requestId, outcome\);/);
    // every answer goes through that one way
    expect(dock.match(/chat\.answerVaultRequest\(/g)).toHaveLength(1);
    expect(read("../../../core/chat/store.ts")).toMatch(/answerVaultRequest\(requestId: string, outcome: VaultAnswerFrame\["outcome"\]\): boolean \{/);
  });

  test("each card keeps its ending in the conversation", () => {
    for (const file of docks.slice(0, 5)) expect(read(file), file).toMatch(/keep=\{`\w+:/);
    expect(read("../held/held-lines.ts")).toMatch(/keepReceipt\(/);
  });
});
