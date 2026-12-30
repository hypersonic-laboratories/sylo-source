/**
 * One chat with a person, the real screen over the example chats: what each state puts where, what each act asks the chat for, and what a new message costs.
 * React runs for real (fx/test-hook-root); the list, the box and the header stand in as parts that keep what they were handed.
 */
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EXAMPLE_NOW, EXAMPLES, type Example, ExampleChats } from "@/core/chats/example-chats";
import type { Chats, WhyNot } from "@/core/chats/face";
import { forgetRowSizes } from "@/features/chat/held-rows";
import { SETTLE_MS } from "@/features/chat/scroll-history";
import type { ThreadScopeValue } from "@/features/chat/thread-scope";
import { type HookRoot, hookRoot } from "@/fx/test-hook-root";
import type { ChatMenuItem } from "./chat-acts";
import { PersonChat } from "./PersonChatScreen";
import type { PersonDraft } from "./person-draft";
import type { PersonThread } from "./person-thread";
import type { LaidItem } from "./thread-rows";

interface ListProps {
  items: LaidItem[];
  renderItem: (item: LaidItem) => ReactNode;
  composer: ReactNode;
  empty?: ReactNode;
  restsAtFoot: boolean;
  held?: { rows: readonly { row: { id: string }; index: number }[]; onSize: (index: number, height: number, width: number) => void };
  onVisibleIdsChange: (ids: string[]) => void;
}
interface BoxProps {
  notes: readonly string[];
  answers?: { key: string };
  draft: PersonDraft;
  onSend: (words: string) => boolean;
  onDropAnswer: () => void;
}
interface Seen {
  list?: ListProps;
  box?: BoxProps;
  instead?: { why: WhyNot; onInvite: () => void };
  first?: object;
  bones?: object;
  notYet?: { name: string | undefined };
  confirm?: { row: { key: string }; onCancel: () => void; onConfirm: () => void };
  blocking?: { name: string | undefined; busy: boolean; onCancel: () => void; onConfirm: () => void };
  header?: { isAlone: boolean; onPerson?: () => void; onMore?: (at: object) => void };
  menu?: { items: ChatMenuItem[]; note?: string };
  thread?: PersonThread;
  scope?: ThreadScopeValue;
  note?: string | null;
}
const at = vi.hoisted(() => {
  const all: Record<string, unknown> = {};
  /** A part that draws nothing and keeps what it was handed last, under `name`. */
  const part = (name: string) => (props: object) => {
    all[name] = props;
    return null;
  };
  return { seen: all as object, part, drawn: new Map<string, number>(), headers: { drawn: 0 }, pushed: [] as unknown[], focused: true };
});
const seen = at.seen as Seen;

vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
  Platform: { OS: "ios" },
  StyleSheet: { create: (sheet: object) => sheet },
  View: "view",
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("expo-router", () => ({ router: { push: (to: unknown) => at.pushed.push(to), replace: () => undefined }, useLocalSearchParams: () => ({}) }));
vi.mock("@/design", () => ({
  announce: () => undefined,
  useReducedMotion: () => true,
  useScreenFocused: () => at.focused,
  useTheme: () => ({ colors: { bg: { canvas: "white" } } }),
}));
vi.mock("@/session/session", () => ({ useSession: () => undefined }));
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/nav/PageTop", () => ({ popOr: () => () => at.pushed.push("back") }));
vi.mock("@/core/platform/device-clipboard", () => ({ writeDeviceClipboard: async () => true }));
vi.mock("@/features/chat/copy-message", () => ({ copyMessageWords: async (words: string) => at.pushed.push(`copied ${words}`) }));
vi.mock("@/features/chat/open-message-mark", () => ({ startMark: () => undefined, clearMark: () => undefined }));
vi.mock("@/features/chat/ThreadFrame", () => ({
  ThreadFrame: ({ value, children }: { value: object; children: ReactNode }) => {
    (at.seen as Seen).scope = value as ThreadScopeValue;
    return children;
  },
}));
vi.mock("@/ui/Toast", () => ({
  Toast: ({ message }: { message: string | null }) => {
    (at.seen as Seen).note = message;
    return null;
  },
}));
vi.mock("@/features/chat/Transcript", async () => {
  const { createElement: h, Fragment, memo } = await import("react");
  // a row is drawn again when its own item is another, as the list does for each of its places
  const Cell = memo(({ item, draw }: { item: LaidItem; draw: ListProps["renderItem"] }) => h(Fragment, null, draw(item)));
  return {
    Transcript: (props: ListProps) => {
      (at.seen as Seen).list = props;
      return h(Fragment, null, props.empty, ...props.items.map((item) => h(Cell, { key: item.id, item, draw: props.renderItem })), props.composer);
    },
  };
});
vi.mock("./PersonRow", async () => {
  const { memo, useContext } = await import("react");
  const { PersonThreadScope } = await import("./person-thread");
  return {
    PersonRow: memo(({ item }: { item: LaidItem }) => {
      (at.seen as Seen).thread = useContext(PersonThreadScope);
      at.drawn.set(item.id, (at.drawn.get(item.id) ?? 0) + 1);
      return null;
    }),
  };
});
vi.mock("./PersonComposer", () => ({ PersonComposer: at.part("box") }));
vi.mock("./PersonHeader", () => ({
  PersonHeader: (props: object) => {
    at.headers.drawn += 1;
    return at.part("header")(props);
  },
}));
vi.mock("./ChatParts", () => ({
  InBoxPlace: at.part("instead"),
  NotYetPlace: at.part("notYet"),
  RemoveConfirm: at.part("confirm"),
  BlockConfirm: at.part("blocking"),
  FirstMessage: at.part("first"),
  Bones: at.part("bones"),
}));
vi.mock("./ChatMenu", () => ({ ChatMenu: at.part("menu") }));

let root: HookRoot;
const now = () => EXAMPLE_NOW;

function show(example: Example, chats: Chats = new ExampleChats({ of: [example], takesMs: 500 }), more: Partial<Parameters<typeof PersonChat>[0]> = {}) {
  const person = { account: example.account, name: example.name, photo: undefined };
  root.render(createElement(PersonChat, { chats, person, page: "people/c1", now, ...more }));
  root.flush();
  return chats;
}
/** The chat's own object as the screen has it, its acts watched. */
function watched(example: Example) {
  const chats = new ExampleChats({ of: [example], takesMs: 500 });
  const chat = chats.open(example.account);
  if (chat === undefined) throw new Error("no such example");
  const spies = {
    send: vi.spyOn(chat, "send"),
    retry: vi.spyOn(chat, "retry"),
    remove: vi.spyOn(chat, "remove"),
    older: vi.spyOn(chat, "older"),
    read: vi.spyOn(chat, "read"),
  };
  vi.spyOn(chats, "open").mockReturnValue(chat);
  show(example, chats);
  return { chats, chat, ...spies };
}
const pass = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  root.flush();
};
const items = () => seen.list?.items ?? [];

beforeEach(() => {
  vi.useFakeTimers({ now: EXAMPLE_NOW });
  forgetRowSizes();
  for (const key of Object.keys(seen)) delete (seen as Record<string, unknown>)[key];
  at.drawn.clear();
  at.pushed.length = 0;
  at.focused = true;
  root = hookRoot();
});
afterEach(() => {
  root.unmount();
  vi.useRealTimers();
});

describe("what each state shows", () => {
  it("is the messages over the box while one may write", () => {
    show(EXAMPLES.talking);
    expect(items().length).toBeGreaterThan(3);
    expect(seen.box?.notes).toEqual([]);
    expect([seen.instead, seen.first, seen.bones, seen.header?.isAlone]).toEqual([undefined, undefined, undefined, false]);
  });

  it("is who it is and the box where nothing was said", () => {
    show(EXAMPLES.empty);
    expect([seen.first !== undefined, seen.header?.isAlone, seen.box !== undefined]).toEqual([true, true, true]);
  });

  it("is bones while the first messages are read", () => {
    show(EXAMPLES.reading);
    expect(seen.bones).toBeDefined();
    expect(seen.first).toBeUndefined();
  });

  it("says over the box why messages wait", () => {
    const notes = (example: Example) => {
      show(example);
      return seen.box?.notes[0];
    };
    expect(notes(EXAMPLES.theyWait)).toMatch(/can’t get messages right now/u);
    root.unmount();
    root = hookRoot();
    expect(notes(EXAMPLES.paused)).toMatch(/lives on your computer/u);
    root.unmount();
    root = hookRoot();
    expect(notes(EXAMPLES.offline)).toBe("Can’t reach Sylo right now.");
  });

  for (const [key, why] of [
    ["linkAgain", "link_again"],
    ["notConnected", "not_connected"],
    ["closed", "closed"],
    ["broken", "broken"],
    ["update", "update"],
    ["shut", "shut"],
  ] as const) {
    it(`puts the reason in the box's place: ${why}`, () => {
      show(EXAMPLES[key]);
      expect(seen.instead?.why).toBe(why);
      expect(seen.box).toBeUndefined();
      expect(seen.header?.isAlone).toBe(false);
    });
  }

  it("has no bones where the chat can't be opened, and the reason alone", () => {
    show(EXAMPLES.shut);
    expect([seen.bones, seen.instead?.why]).toEqual([undefined, "shut"]);
  });

  it("says in the box's place that a contact can't get messages yet, and offers nothing to write or answer", () => {
    show(EXAMPLES.notYet);
    expect(seen.notYet?.name).toBe(EXAMPLES.notYet.name);
    expect([seen.box, seen.first, seen.header?.isAlone]).toEqual([undefined, undefined, false]);
    root.unmount();
    root = hookRoot();
    Reflect.deleteProperty(seen, "notYet");
    Reflect.deleteProperty(seen, "first");
    show(EXAMPLES.reachUnknown);
    expect([seen.notYet, seen.box !== undefined, seen.first !== undefined]).toEqual([undefined, true, true]);
  });

  it("rests a short chat on the box only once nothing can come in over it", () => {
    show(EXAMPLES.talking);
    expect(seen.list?.restsAtFoot).toBe(true);
    root.unmount();
    root = hookRoot();
    show(EXAMPLES.older);
    expect(seen.list?.restsAtFoot).toBe(false);
  });
});

describe("what each act asks for", () => {
  it("sends the words, with the message they answer, and lets the answer go", () => {
    const { send } = watched(EXAMPLES.talking);
    const first = items().find((each) => each.row.is === "words" && !each.row.mine) as LaidItem;
    seen.thread?.answer(first.row as never);
    root.flush();
    expect(seen.box?.answers?.key).toBe(first.id);
    expect(seen.box?.onSend("On my way")).toBe(true);
    root.flush();
    // with the way back to the box, should the store turn the write back (core/chats/face `send`)
    expect(send).toHaveBeenCalledExactlyOnceWith("On my way", first.id, expect.any(Function));
    expect(seen.box?.answers).toBeUndefined();
    expect(items().at(-1)?.row).toMatchObject({ words: "On my way", mine: true, state: "sending" });
  });

  it("gives the words back to the box, with what they answered, where the store turned their write back after it took them", () => {
    const { send } = watched(EXAMPLES.talking);
    let lose: (() => void) | undefined;
    send.mockImplementation((_words, _answers, onLost) => {
      lose = onLost;
      return true;
    });
    const first = items().find((each) => each.row.is === "words" && !each.row.mine) as LaidItem;
    seen.thread?.answer(first.row as never);
    root.flush();
    expect(seen.box?.onSend("On my way")).toBe(true);
    seen.box?.draft.words.set("");
    root.flush();
    expect(seen.box?.answers).toBeUndefined();
    lose?.();
    root.flush();
    expect(seen.box?.draft.words.get()).toBe("On my way");
    expect(seen.box?.answers?.key).toBe(first.id);
    expect(seen.note).toBe("Not sent. Your words are back in the box.");
  });

  it("keeps the answer when the chat didn't take the words, and lets it go when it is put away", () => {
    const { send } = watched(EXAMPLES.talking);
    send.mockReturnValue(false);
    const [first] = items() as [LaidItem];
    seen.thread?.answer(first.row as never);
    root.flush();
    expect(seen.box?.onSend("x")).toBe(false);
    root.flush();
    expect(seen.box?.answers?.key).toBe(first.id);
    seen.box?.onDropAnswer();
    root.flush();
    expect(seen.box?.answers).toBeUndefined();
  });

  it("tries again and removes by the message's key, and offers Remove on one's own alone", () => {
    const { retry, remove } = watched(EXAMPLES.failed);
    const failed = items().find((each) => each.row.is === "words" && each.row.state === "failed") as LaidItem;
    seen.thread?.retry(failed.id);
    expect(retry).toHaveBeenCalledExactlyOnceWith(failed.id);
    const acts = seen.scope?.actions?.(failed.id) ?? [];
    // Remove asks once first: Cancel leaves the message, the second press of Remove takes it
    acts.find((act) => act.key === "delete")?.run();
    root.flush();
    expect(remove).not.toHaveBeenCalled();
    expect(seen.confirm?.row.key).toBe(failed.id);
    seen.confirm?.onCancel();
    root.flush();
    expect(remove).not.toHaveBeenCalled();
    acts.find((act) => act.key === "delete")?.run();
    root.flush();
    seen.confirm?.onConfirm();
    expect(remove).toHaveBeenCalledExactlyOnceWith(failed.id);
    acts.find((act) => act.key === "copy")?.run();
    expect(at.pushed).toEqual([`copied ${(failed.row as { words: string }).words}`]);
    // one that didn't go can't be answered; one of theirs can, and can't be removed (Report stands under Copy where a report can be made)
    expect(acts.map((act) => act.key)).toEqual(["copy", "delete"]);
    const theirs = items().find((each) => each.row.is === "words" && !each.row.mine) as LaidItem;
    expect((seen.scope?.actions?.(theirs.id) ?? []).map((act) => act.key)).toEqual(["reply", "copy"]);
  });

  it("asks before Remove about the message as it is now, while the confirm is open", async () => {
    const { chat } = watched(EXAMPLES.talking);
    expect(chat.send("On my way")).toBe(true);
    root.flush();
    const mine = items().at(-1) as LaidItem;
    expect(mine.row).toMatchObject({ mine: true, state: "sending" });
    (seen.scope?.actions?.(mine.id) ?? []).find((act) => act.key === "delete")?.run();
    root.flush();
    expect((seen.confirm?.row as { state?: string } | undefined)?.state).toBe("sending");
    await pass(600);
    expect((seen.confirm?.row as { state?: string } | undefined)?.state).toBe("sent");
  });

  it("lets the confirm go for good once its message is gone, so a re-read that brings the message back doesn't open it again", () => {
    const { chat } = watched(EXAMPLES.talking);
    const mine = items().findLast((each) => each.row.is === "words" && each.row.mine) as LaidItem;
    const withIt = chat.view;
    (seen.scope?.actions?.(mine.id) ?? []).find((act) => act.key === "delete")?.run();
    root.flush();
    expect(seen.confirm?.row.key).toBe(mine.id);
    // taken back from another of the person's devices: the row stands as removed, and the confirm goes
    chat.remove(mine.id);
    root.flush();
    Reflect.deleteProperty(seen, "confirm");
    root.flush();
    expect(seen.confirm).toBeUndefined();
    // a re-read gives the same key as words again, as before it was taken back: nothing asks
    vi.spyOn(chat, "view", "get").mockReturnValue({ ...withIt });
    chat.send("Coming");
    root.flush();
    expect(items().some((each) => each.id === mine.id && each.row.is === "words")).toBe(true);
    expect(seen.confirm).toBeUndefined();
  });

  it("offers nothing on what stands in a message's place", () => {
    show(EXAMPLES.unchecked);
    const place = items().find((each) => each.row.is === "unchecked") as LaidItem;
    expect(seen.scope?.actions?.(place.id)).toEqual([]);
  });

  it("offers Mute, Hide chat and the contact's page from the header, and says when one didn't go through", async () => {
    const chats = new ExampleChats({ of: [EXAMPLES.talking], isUnanswered: true, takesMs: 10 });
    show(EXAMPLES.talking, chats);
    seen.header?.onMore?.({ x: 0, y: 0, width: 1, height: 1 });
    root.flush();
    expect(seen.menu?.items.map((item) => item.label)).toEqual(["Contact page", "Mute", "Hide chat"]);
    const [page, mute] = seen.menu?.items ?? [];
    page?.run();
    expect(at.pushed).toEqual(["/settings/people/c1"]);
    mute?.run();
    await pass(20);
    expect(seen.note).toBe("That didn’t go through. Try again in a moment.");
  });

  it("offers Report under Copy on a message of theirs alone, which opens the sheet for that message, and none on one's own", () => {
    const report = vi.fn();
    show(EXAMPLES.talking, undefined, { report });
    const theirs = items().find((each) => each.row.is === "words" && !each.row.mine) as LaidItem;
    const acts = seen.scope?.actions?.(theirs.id) ?? [];
    expect(acts.map((act) => act.key)).toEqual(["reply", "copy", "report"]);
    acts.find((act) => act.key === "report")?.run();
    expect(report).toHaveBeenCalledExactlyOnceWith(theirs.id);
    const mine = items().findLast((each) => each.row.is === "words" && each.row.mine) as LaidItem;
    expect((seen.scope?.actions?.(mine.id) ?? []).map((act) => act.key)).not.toContain("report");
  });

  it("offers Report and Block last on the header; Block asks once, blocks on the second press, and says when it didn't go through", async () => {
    const report = vi.fn();
    let answer = { ok: false };
    const block = vi.fn(async () => answer);
    show(EXAMPLES.talking, undefined, { report, block });
    seen.header?.onMore?.({ x: 0, y: 0, width: 1, height: 1 });
    root.flush();
    expect(seen.menu?.items.map((item) => item.key)).toEqual(["page", "mute", "list", "report", "block"]);
    seen.menu?.items.find((item) => item.key === "report")?.run();
    // of the person: no message named
    expect(report).toHaveBeenCalledExactlyOnceWith();
    seen.menu?.items.find((item) => item.key === "block")?.run();
    root.flush();
    expect(block).not.toHaveBeenCalled();
    expect(seen.blocking?.name).toBe(EXAMPLES.talking.name);
    seen.blocking?.onCancel();
    Reflect.deleteProperty(seen, "blocking");
    root.flush();
    expect(seen.blocking).toBeUndefined();
    seen.menu?.items.find((item) => item.key === "block")?.run();
    root.flush();
    seen.blocking?.onConfirm();
    await pass(0);
    expect(block).toHaveBeenCalledOnce();
    expect(seen.note).toBe("That didn’t go through. Try again in a moment.");
    expect(at.pushed).not.toContain("back");
    answer = { ok: true };
    seen.menu?.items.find((item) => item.key === "block")?.run();
    root.flush();
    seen.blocking?.onConfirm();
    await pass(0);
    expect(block).toHaveBeenCalledTimes(2);
    // blocked: the chat leaves the list, and the screen goes back to it
    expect(at.pushed).toEqual(["back"]);
  });

  it("offers no Block in a browser, which blocks nobody, and says where that is done (the chats spec, rule 55.4)", () => {
    const block = vi.fn(async () => ({ ok: true }));
    show(EXAMPLES.talking, new ExampleChats({ of: [EXAMPLES.talking], isBrowser: true }), { report: vi.fn(), block });
    seen.header?.onMore?.({ x: 0, y: 0, width: 1, height: 1 });
    root.flush();
    expect(seen.menu?.items.map((item) => item.key)).toEqual(["page", "mute", "list", "report"]);
    expect(seen.menu?.note).toBe("To block someone, use the Sylo app on your phone or computer.");
    expect(seen.blocking).toBeUndefined();
    expect(block).not.toHaveBeenCalled();
  });

  it("offers no Report or Block where neither can be made from here", () => {
    show(EXAMPLES.talking);
    seen.header?.onMore?.({ x: 0, y: 0, width: 1, height: 1 });
    root.flush();
    expect(seen.menu?.items.map((item) => item.key)).toEqual(["page", "mute", "list"]);
  });

  it("leads to the contacts to link again", () => {
    show(EXAMPLES.linkAgain);
    seen.instead?.onInvite();
    expect(at.pushed).toEqual(["/settings/people"]);
  });

  it("says a message was read when it is on the screen of the app in front, once, and not behind another screen", () => {
    const { read } = watched(EXAMPLES.talking);
    const theirs = items().findLast((each) => !each.row.mine) as LaidItem;
    const all = items().map((each) => each.id);
    seen.list?.onVisibleIdsChange(all);
    seen.list?.onVisibleIdsChange(all);
    expect(read).toHaveBeenCalledExactlyOnceWith(theirs.id);
    root.unmount();
    root = hookRoot();
    at.focused = false;
    const behind = watched(EXAMPLES.talking);
    seen.list?.onVisibleIdsChange(items().map((each) => each.id));
    expect(behind.read).not.toHaveBeenCalled();
  });
});

/** A long chat: `count` messages, a minute apart, the newest one's own. */
const long = (count: number, more: Partial<Example> = {}): Example => ({
  ...EXAMPLES.talking,
  rows: Array.from({ length: count }, (_, i) => {
    const own = (count - 1 - i) % 3 === 0;
    return { is: "words", mine: own, words: `Message ${i}`, ago: (count - i) * 60_000, ...(own ? { state: "sent" } : {}) } as never;
  }),
  ...more,
});

describe("the list around the chat", () => {
  it("isn't kept up to the second for it, and a change of another chat draws nothing of it; a change of its own does", async () => {
    const chats = new ExampleChats({ of: [EXAMPLES.talking, EXAMPLES.muted], takesMs: 500 });
    show(EXAMPLES.talking, chats);
    expect(chats.watchers).toBe(0);
    const drawn = at.headers.drawn;
    await chats.setMuted(EXAMPLES.muted.account, false);
    root.flush();
    expect(at.headers.drawn).toBe(drawn);
    await chats.setMuted(EXAMPLES.talking.account, true);
    root.flush();
    expect(at.headers.drawn).toBeGreaterThan(drawn);
  });
});

describe("what a message costs in a chat of a thousand", () => {
  it("is the row that came and the one it goes on from; then the row alone as it goes", async () => {
    watched(long(1000));
    expect(items()).toHaveLength(1000);
    at.drawn.clear();
    seen.box?.onSend("one more");
    root.flush();
    const [above, sent] = items().slice(-2) as [LaidItem, LaidItem];
    expect([...at.drawn]).toEqual([
      [above.id, 1],
      [sent.id, 1],
    ]);
    at.drawn.clear();
    await pass(600);
    expect(at.drawn.size).toBeLessThanOrEqual(2);
    expect(at.drawn.get(sent.id)).toBe(1);
  });

  it("is no row at all for what is typed beside it, an answer begun, or a menu opened", () => {
    watched(long(1000));
    at.drawn.clear();
    seen.thread?.answer((items()[998] as LaidItem).row as never);
    root.flush();
    seen.header?.onMore?.({ x: 0, y: 0, width: 1, height: 1 });
    root.flush();
    expect(at.drawn.size).toBe(0);
  });
});

describe("older messages", () => {
  it("are measured off the list first, then go in over the top, drawing none of the rows that were there but the first", async () => {
    const earlier = long(100).rows.map((row) => ({ ...row, ago: (row as { ago: number }).ago + 90 * 86_400_000 }) as never);
    const { older } = watched(long(100, { earlier }));
    seen.list?.onVisibleIdsChange(
      items()
        .slice(-8)
        .map((each) => each.id),
    );
    await pass(SETTLE_MS + 50);
    expect(older).not.toHaveBeenCalled();
    seen.list?.onVisibleIdsChange(
      items()
        .slice(0, 8)
        .map((each) => each.id),
    );
    await pass(0);
    expect(older).toHaveBeenCalledTimes(1);
    at.drawn.clear();
    await pass(600);
    // read, and held off the list until its rows were measured
    expect(items()).toHaveLength(100);
    const held = seen.list?.held;
    expect(held?.rows).toHaveLength(101);
    held?.rows.forEach((_, index) => held.onSize(index, 48, 390));
    root.flush();
    expect(items()).toHaveLength(200);
    const before = new Set(
      items()
        .slice(100)
        .map((each) => each.id),
    );
    expect([...at.drawn.keys()].filter((id) => before.has(id))).toHaveLength(1);
  });
});
