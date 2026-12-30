/** The Chats page, a new message, the sidebar's People and a contact's page, over the example chats: what a press on each asks for and where it leads. */
import { createElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EXAMPLE_NOW, EXAMPLES, type Example, ExampleChats } from "@/core/chats/example-chats";
import { holdChatTap } from "@/core/notifications/chat-tap";
import { type HookRoot, hookRoot } from "@/fx/test-hook-root";
import { ChatsPage } from "./ChatsScreen";
import { ContactMessage, ContactMute } from "./ContactChat";
import type { ChatMenuItem } from "./chat-acts";
import { type ChatPeople, chatPeople, type PersonFace } from "./chat-people";
import { NewMessage } from "./NewMessageScreen";
import { LatestChats } from "./SidebarPeople";

type Props = Record<string, unknown> & { onPress?: () => void };
const at = vi.hoisted(() => {
  /** Every part drawn since the last look, by its name, with what it was handed. */
  const drawn: { name: string; props: Record<string, unknown> }[] = [];
  /** A part that keeps what it was handed, and draws what is in it. */
  const part = (name: string) => (props: { children?: unknown }) => {
    drawn.push({ name, props });
    return props.children as never;
  };
  return { drawn, part, went: [] as unknown[], drawer: [] as boolean[], reduced: true };
});

vi.mock("react-native", async () => {
  const { createElement: h, Fragment } = await import("react");
  type List = { data: unknown[]; renderItem: (row: { item: unknown }) => ReactNode; ListHeaderComponent?: ReactNode; ListEmptyComponent?: ReactNode };
  return {
    FlatList: ({ data, renderItem, ListHeaderComponent, ListEmptyComponent }: List) =>
      h(
        Fragment,
        null,
        ListHeaderComponent,
        ...data.map((item, key) => h(Fragment, { key }, renderItem({ item }))),
        data.length === 0 ? ListEmptyComponent : null,
      ),
    AppState: { currentState: "active", addEventListener: () => ({ remove: () => undefined }) },
    Platform: { OS: "ios" },
    StyleSheet: { create: (sheet: object) => sheet },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
    View: "view",
  };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
vi.mock("expo-router", () => {
  const go = (how: string) => (to: unknown) => at.went.push(`${how} ${String(to)}`);
  return { router: { push: go("push"), replace: go("replace"), navigate: go("navigate"), dismissTo: go("dismissTo") } };
});
vi.mock("@/design", () => ({
  layout: { hit: 44, gutter: { compact: 16 }, sheetPad: 20 },
  space: { 24: 24 },
  useTheme: () => ({ colors: { bg: {}, text: {}, accent: {} } }),
}));
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/session/session", () => ({ useSession: () => undefined }));
vi.mock("@/nav/PageTop", () => ({ pageTopInset: () => 0, popOr: () => () => undefined }));
vi.mock("@/nav/TabTitle", () => ({ ScrollEdge: () => null }));
vi.mock("@/nav/useScrollEdge", () => ({ useScrollEdge: () => ({}) }));
vi.mock("@/features/chat/KeyboardColumn", () => ({ KeyboardColumn: at.part("Column") }));
vi.mock("@/features/sidechats/rows", () => ({ chatListRows: () => [] }));
vi.mock("@/features/sidechats/title", () => ({ threadTitle: (title: string) => title }));
vi.mock("@/features/sidechats/parts", async () => {
  const { createElement: h, Fragment } = await import("react");
  return { SectionLabel: ({ trailing, children }: { trailing: ReactNode; children: ReactNode }) => h(Fragment, null, children, trailing) };
});
vi.mock("@/features/sidechats/store", () => ({
  useSideChats: Object.assign(() => undefined, { getState: () => ({ setDrawer: (on: boolean) => at.drawer.push(on) }) }),
}));
vi.mock("@/features/settings/parts", () => ({ ErrorLine: at.part("ErrorLine"), Group: at.part("Group"), ToggleRow: at.part("ToggleRow") }));
vi.mock("@/ui", async () => {
  const { createElement: h, Fragment } = await import("react");
  return {
    Text: at.part("Text"),
    Button: at.part("Button"),
    GlassIconButton: at.part("GlassIconButton"),
    PressableScale: at.part("PressableScale"),
    DetailSheet: ({ header, children }: { header: ReactNode; children: ReactNode }) => h(Fragment, null, header, children),
    // the sheet goes, then what was asked for runs
    useSheetClose: () => ({ leaving: false, close: (then?: () => void) => then?.() }),
  };
});
vi.mock("@/ui/BackButton", () => ({ BackButton: () => null }));
vi.mock("@/ui/scroll-inset", () => ({ NEVER_INSET: "never" }));
vi.mock("@/ui/Toast", () => ({ Toast: at.part("Toast") }));
vi.mock("./ChatSearch", () => ({ ChatSearch: at.part("ChatSearch"), SEARCH_ROOM: 76 }));
vi.mock("./ChatMenu", () => ({ ChatMenu: at.part("ChatMenu") }));
vi.mock("./go-to-chat", () => ({ goToSylo: (id: string | null) => at.went.push(`sylo ${id}`) }));
vi.mock("./ListRows", () => ({
  ListedRow: at.part("ListedRow"),
  SideChatRow: at.part("SideChatRow"),
  SyloListRow: at.part("SyloListRow"),
  ContactRow: at.part("ContactRow"),
}));
vi.mock("./use-sylo-row", () => ({ useSyloRow: () => ({ name: "Sylo", unread: false }) }));

let root: HookRoot;
const now = () => EXAMPLE_NOW;
const { talking, muted, hidden, empty, notYet, reachUnknown } = EXAMPLES;
const refOf = new Map<string, string>(Object.entries(EXAMPLES).map(([key, each]) => [each.account, `c-${key}`]));
const faceOf = (each: Example): PersonFace => ({ id: refOf.get(each.account) as string, account: each.account, name: each.name }) as PersonFace;
const peopleOf = (...of: Example[]): ChatPeople => chatPeople(of.map(faceOf), true);
const sylo = { name: "Sylo", unread: false };

const draw = (what: ReactElement) => {
  at.drawn.length = 0;
  root.render(what);
  root.flush();
};
/** The parts by that name as they were last drawn. */
const parts = (name: string) => at.drawn.filter((each) => each.name === name).map((each) => each.props as Props);
const labelled = (label: string) => {
  const found = at.drawn.findLast((each) => each.props["label"] === label || String(each.props["accessibilityLabel"] ?? "").startsWith(label));
  if (found === undefined) throw new Error(`nothing is called ${label}`);
  return found.props as Props;
};
const words = () =>
  parts("Text")
    .map((each) => each["children"])
    .filter((each) => typeof each === "string");
/** Does something with what is drawn, then looks only at what was drawn for it. */
const again = (act: () => void) => {
  act();
  at.drawn.length = 0;
  root.flush();
};
const settle = async () => {
  at.drawn.length = 0;
  await new Promise<void>((done) => setTimeout(done, 0));
  root.flush();
};

beforeEach(() => {
  at.drawn.length = 0;
  at.went.length = 0;
  at.drawer.length = 0;
  root = hookRoot();
});
afterEach(() => root.unmount());

describe("the Chats page", () => {
  const page = (chats: ExampleChats, people = peopleOf(talking, muted, hidden, empty, notYet)) =>
    createElement(ChatsPage, { chats, people, sylo, side: [{ id: "s1", title: "Lisbon trip", at: 1, unread: false }], now });

  it("leads to a person's chat, your Sylo, a side chat and a new message", () => {
    draw(page(new ExampleChats({ of: [talking] })));
    (parts("ListedRow")[0] as { onOpen: (account: string) => void }).onOpen(talking.account);
    (parts("SyloListRow")[0] as { onOpen: () => void }).onOpen();
    (parts("SideChatRow")[0] as { onOpen: (id: string) => void }).onOpen("s1");
    labelled("New message").onPress?.();
    expect(at.went).toEqual([`push /chats/${refOf.get(talking.account)}`, "sylo null", "sylo s1", "push /chats/new"]);
  });

  it("opens the chat a tapped alert names only for a contact or someone with a chat here, and stays for anyone else", async () => {
    const stranger = "Z".repeat(43);
    holdChatTap(talking.account);
    draw(page(new ExampleChats({ of: [talking, muted] }), peopleOf(talking)));
    await settle();
    // not a contact, but there is a chat with them
    again(() => holdChatTap(muted.account));
    await settle();
    // a link any app can make: nobody here
    again(() => holdChatTap(stranger));
    await settle();
    expect(at.went).toEqual([`push /chats/${refOf.get(talking.account)}`, "push /chats/chat-1"]);
  });

  it("offers Mute and Hide chat on a held chat, and Unmute on a muted one", () => {
    const chats = new ExampleChats({ of: [talking, muted] });
    const [setMuted, setHidden] = [vi.spyOn(chats, "setMuted"), vi.spyOn(chats, "setHidden")];
    draw(page(chats));
    const holdOf = (each: Example) => {
      const row = parts("ListedRow").find((props) => (props["chat"] as { account: string }).account === each.account);
      again(() => (row as { onHold: (account: string, frame: object) => void }).onHold(each.account, { x: 0, y: 0, width: 1, height: 1 }));
      return parts("ChatMenu")[0]?.["items"] as ChatMenuItem[];
    };
    const items = holdOf(talking);
    expect(items.map((item) => item.label)).toEqual(["Mute", "Hide chat"]);
    items[0]?.run();
    items[1]?.run();
    expect(setMuted).toHaveBeenCalledExactlyOnceWith(talking.account, true);
    expect(setHidden).toHaveBeenCalledExactlyOnceWith(talking.account, true);
    draw(page(chats));
    expect(holdOf(muted)[0]?.label).toBe("Unmute");
  });

  it("shows the hidden chats when asked, each to be put back, and the others again when the last one is", async () => {
    const chats = new ExampleChats({ of: [talking, hidden] });
    draw(page(chats));
    again(() => labelled("Hidden chats").onPress?.());
    expect(words()).toContain("Hidden chats");
    const [row] = parts("ListedRow") as { onHold: (account: string, frame: object) => void }[];
    again(() => row?.onHold(hidden.account, { x: 0, y: 0, width: 1, height: 1 }));
    const back = ((parts("ChatMenu")[0]?.["items"] ?? []) as ChatMenuItem[]).find((item) => item.label === "Put back");
    back?.run();
    await settle();
    expect(words()).toContain("People");
    expect(new Set(parts("ListedRow").map((props) => (props["chat"] as { account: string }).account)).size).toBe(2);
  });

  it("says when a change didn't go through, and leaves the chat as it was", async () => {
    const chats = new ExampleChats({ of: [talking], isUnanswered: true });
    draw(page(chats));
    again(() => (parts("ListedRow")[0] as { onHold: (account: string, frame: object) => void }).onHold(talking.account, { x: 0, y: 0, width: 1, height: 1 }));
    ((parts("ChatMenu")[0]?.["items"] ?? []) as ChatMenuItem[])[1]?.run();
    await settle();
    expect(parts("Toast").at(-1)?.["message"]).toBe("That didn’t go through. Try again in a moment.");
    expect(chats.view.shown).toHaveLength(1);
  });

  it("finds a contact to begin with, and one who can't get messages yet takes no press", () => {
    draw(page(new ExampleChats({ of: [talking, empty, notYet] })));
    const look = (search: string) => again(() => (parts("ChatSearch").at(-1) as { onChange: (search: string) => void }).onChange(search));
    look(empty.name);
    const [found] = parts("ContactRow") as { onOpen?: (account: string) => void; line?: string }[];
    found?.onOpen?.(empty.account);
    expect(at.went).toEqual([`push /chats/${refOf.get(empty.account)}`]);
    draw(page(new ExampleChats({ of: [talking, empty, notYet] })));
    look(notYet.name);
    expect(parts("ContactRow")[0]).toMatchObject({ onOpen: undefined, line: expect.stringMatching(/can’t get messages yet$/u) as string });
  });

  it("asks for the list while it shows, and stops when it goes", () => {
    const chats = new ExampleChats({ of: [talking] });
    draw(page(chats));
    expect(chats.watchers).toBe(1);
    root.unmount();
    expect(chats.watchers).toBe(0);
    root = hookRoot();
  });

  it("offers no new message where the chats can't be opened", () => {
    draw(page(new ExampleChats({ stand: "shut" })));
    expect(parts("GlassIconButton")).toEqual([]);
    expect(words()).toContain("Your chats can’t be opened right now.\nSylo keeps trying.");
  });

  it("in a browser offers no new message, and says where new chats are started, over the chats and in an empty list (rule 55.4)", () => {
    draw(page(new ExampleChats({ of: [talking], isBrowser: true })));
    expect(parts("GlassIconButton")).toEqual([]);
    expect(words()).toContain("Start chats and join groups in the Sylo app on your phone or computer.");
    draw(page(new ExampleChats({ of: [empty], isBrowser: true })));
    expect(words()).toContain("Start chats and join groups in the Sylo app on your phone or computer.");
    expect(words()).not.toContain("Write to someone and it shows up here.");
    // a key page that gives this browser no chats just now: no update of the app's mends that
    draw(page(new ExampleChats({ stand: "update", isBrowser: true })));
    expect(words()).toContain("Your chats aren’t available in this browser right now.");
    // a phone's page as before
    draw(page(new ExampleChats({ of: [talking] })));
    expect(parts("GlassIconButton").map((each) => each["label"])).toContain("New message");
    expect(words()).not.toContain("Start chats and join groups in the Sylo app on your phone or computer.");
  });
});

describe("a new message", () => {
  it("goes to the chat with the contact pressed, in the sheet's place", () => {
    draw(createElement(NewMessage, { chats: new ExampleChats({ of: [talking, notYet, reachUnknown] }), people: peopleOf(talking, notYet, reachUnknown) }));
    const rows = parts("ContactRow") as { person: PersonFace; onOpen?: (account: string) => void }[];
    expect(rows).toHaveLength(3);
    const row = (each: Example) => rows.find(({ person }) => person.account === each.account);
    row(talking)?.onOpen?.(talking.account);
    expect(at.went).toEqual([`dismissTo /chats/${refOf.get(talking.account)}`]);
    expect(row(notYet)?.onOpen).toBeUndefined();
    // not known is not "can't"
    expect(row(reachUnknown)?.onOpen).toBeDefined();
  });

  it("offers to invite someone where there are no contacts, once they were read", () => {
    const chats = new ExampleChats({ of: [] });
    draw(createElement(NewMessage, { chats, people: chatPeople([], false) }));
    expect(parts("Button")).toEqual([]);
    draw(createElement(NewMessage, { chats, people: chatPeople([], true) }));
    labelled("Invite someone").onPress?.();
    expect(at.went).toEqual(["push /settings/people"]);
  });
});

describe("People in the sidebar", () => {
  const section = (chats: ExampleChats, isOpen: boolean, people = peopleOf(...Object.values(EXAMPLES)), more: { shown?: string; hasMenu?: boolean } = {}) =>
    createElement(LatestChats, { chats, people, isOpen, now, ...more });

  it("is the five newest chats, and shuts the sidebar as it leads to one or to all of them", () => {
    draw(section(new ExampleChats(), true));
    expect(parts("ListedRow")).toHaveLength(5);
    (parts("ListedRow")[0] as { onOpen: (account: string) => void }).onOpen(talking.account);
    labelled("All chats").onPress?.();
    expect(at.went).toEqual([`navigate /chats/${refOf.get(talking.account)}`, "navigate /chats"]);
    expect(at.drawer).toEqual([false, false]);
  });

  it("asks for the list only while the sidebar is open", () => {
    const chats = new ExampleChats();
    draw(section(chats, false));
    expect(chats.watchers).toBe(0);
    draw(section(chats, true));
    expect(chats.watchers).toBe(1);
    draw(section(chats, false));
    expect(chats.watchers).toBe(0);
  });

  it("lights the row of the chat open in the desktop window's main column, and no other", () => {
    draw(section(new ExampleChats(), true, undefined, { shown: refOf.get(talking.account) as string }));
    const lit = parts("ListedRow").filter((row) => row["isSelected"] === true);
    expect(lit.map((row) => (row["chat"] as { account: string }).account)).toEqual([talking.account]);
    draw(section(new ExampleChats(), true));
    expect(parts("ListedRow").filter((row) => row["isSelected"] === true)).toEqual([]);
  });

  it("opens a row's menu in the desktop window's sidebar alone, with the Chats page's own items", async () => {
    draw(section(new ExampleChats(), true));
    expect(parts("ListedRow").every((row) => row["onHold"] === undefined)).toBe(true);
    const chats = new ExampleChats();
    draw(section(chats, true, undefined, { hasMenu: true }));
    const hold = parts("ListedRow")[0]?.["onHold"] as (account: string, at: object) => void;
    again(() => hold(talking.account, { x: 0, y: 0, width: 200, height: 52 }));
    const menu = parts("ChatMenu")[0] as { items: ChatMenuItem[] } | undefined;
    expect(menu?.items.map((item) => item.key)).toEqual(["page", "mute", "list"]);
    menu?.items.find((item) => item.key === "mute")?.run();
    await settle();
    expect(chats.view.shown.find((chat) => chat.account === talking.account)?.muted).toBe(true);
  });

  it("in a browser says where new chats are started, where a phone's says to write to someone", () => {
    draw(section(new ExampleChats({ of: [empty], isBrowser: true }), true));
    expect(words()).toContain("Start chats and join groups in the Sylo app on your phone or computer.");
    draw(section(new ExampleChats({ stand: "update", isBrowser: true }), true));
    expect(words()).toContain("Your chats aren’t available in this browser right now.");
    draw(section(new ExampleChats({ of: [empty] }), true));
    expect(words()).toContain("Write to someone and it shows up here.");
  });

  it("isn't there with nobody to write to, or before the chats were read", () => {
    draw(section(new ExampleChats({ of: [] }), true, chatPeople([], true)));
    expect(at.drawn).toEqual([]);
    draw(section(new ExampleChats({ stand: "starting" }), true));
    expect(at.drawn).toEqual([]);
  });
});

describe("a contact's page", () => {
  const chatsOf = (...of: Example[]) => new ExampleChats({ of });

  it("has Message, which goes to the chat", () => {
    draw(createElement(ContactMessage, { chats: chatsOf(empty), contact: faceOf(empty) }));
    labelled("Message").onPress?.();
    expect(at.went).toEqual([`dismissTo /chats/${refOf.get(empty.account)}`]);
  });

  it("says when they can't get messages yet, and has Message while that isn't known", () => {
    draw(createElement(ContactMessage, { chats: chatsOf(notYet), contact: faceOf(notYet) }));
    expect(words()).toEqual([`${notYet.name.split(" ")[0]} can’t get messages yet`]);
    expect(parts("Button")).toEqual([]);
    draw(createElement(ContactMessage, { chats: chatsOf(reachUnknown), contact: faceOf(reachUnknown) }));
    expect(words()).toEqual([]);
    expect(labelled("Message")).toBeDefined();
  });

  it("in a browser has Message only for a chat there is, and otherwise says where chats are started, as its search does (rule 55.4)", () => {
    draw(createElement(ContactMessage, { chats: new ExampleChats({ of: [empty], isBrowser: true }), contact: faceOf(empty) }));
    expect(parts("Button")).toEqual([]);
    expect(words()).toEqual(["Start chats and join groups in the Sylo app on your phone or computer."]);
    draw(createElement(ContactMessage, { chats: new ExampleChats({ of: [talking], isBrowser: true }), contact: faceOf(talking) }));
    labelled("Message").onPress?.();
    expect(at.went).toEqual([`dismissTo /chats/${refOf.get(talking.account)}`]);
  });

  it("has Mute once there is a chat, and says when it didn't go through", async () => {
    draw(createElement(ContactMute, { chats: chatsOf(empty), contact: faceOf(empty) }));
    expect(at.drawn).toEqual([]);
    const chats = chatsOf(talking);
    const setMuted = vi.spyOn(chats, "setMuted");
    draw(createElement(ContactMute, { chats, contact: faceOf(talking) }));
    expect(parts("ToggleRow")[0]).toMatchObject({ title: "Mute", value: false });
    // a contact's page reads how the chat stands, and keeps no list up to the second for it
    expect(chats.watchers).toBe(0);
    (parts("ToggleRow")[0] as { onChange: (on: boolean) => void }).onChange(true);
    expect(setMuted).toHaveBeenCalledExactlyOnceWith(talking.account, true);
    await settle();
    expect(parts("ToggleRow").at(-1)).toMatchObject({ value: true });
    draw(createElement(ContactMute, { chats: new ExampleChats({ of: [talking], isUnanswered: true }), contact: faceOf(talking) }));
    (parts("ToggleRow")[0] as { onChange: (on: boolean) => void }).onChange(true);
    await settle();
    expect(parts("ErrorLine")[0]?.["text"]).toBe("That didn’t go through. Try again in a moment.");
  });
});
