import ts from "typescript";
import { describe, expect, test } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { crowdsPanel, desk, deskStart, isSidebarChord } from "../../nav/sylonav/desk";
import {
  canCarry,
  carriedUp,
  cleanTitle,
  forAccount,
  type Kept,
  launchList,
  ofAccount,
  parse,
  readChanges,
  readKept,
  renamedTo,
  type ThreadKeeping,
  withEntry,
  withKeeping,
} from "./kept";
import { mergeSummary } from "./merge";
import { listed as listedRows } from "./rows";
import type { SideChat } from "./store";
import { NEW_TITLE, titleFrom } from "./title";

describe("titleFrom", () => {
  test("a few words of the first message, sentence case, no trailing punctuation", () => {
    expect(titleFrom("hello!")).toBe("Hello");
    expect(titleFrom("  plan a   weekend in Lisbon for two.  ")).toBe("Plan a weekend in Lisbon for two");
    expect(titleFrom("find me a flight to Lisbon on October twelfth with an aisle seat please")).toBe("Find me a flight to Lisbon on October");
    expect(titleFrom("   ")).toBe(NEW_TITLE);
  });

  // A first message with no space late enough is cut at the length itself, which fell inside a character: half of an emoji's surrogate pair
  // (drawn as a box), a letter without its accent, or a family emoji, a flag or a thumb's skin tone split into parts.
  test("is cut between characters, never through one", () => {
    const run = "a".repeat(37);
    const cut = (text: string) => titleFrom(`${run}${text}zz`);
    expect(cut("😀")).toBe(`A${"a".repeat(36)}😀`);
    expect(cut("e\u0301")).toBe(`A${"a".repeat(36)}`);
    expect(cut("👍🏽")).toBe(`A${"a".repeat(36)}`);
    expect(cut("👨‍👩‍👧")).toBe(`A${"a".repeat(36)}`);
    expect(cut("🇨🇦")).toBe(`A${"a".repeat(36)}`);
    // the length counts characters, so an emoji takes one place, not two
    expect(titleFrom(`${"a".repeat(36)}😀🇨🇦zz`)).toBe(`A${"a".repeat(35)}😀`);
    for (const text of ["😀", "e\u0301", "👍🏽", "👨‍👩‍👧", "🇨🇦"]) expect(cut(text).isWellFormed()).toBe(true);
  });
});

describe("mergeSummary", () => {
  const chat = (over: Partial<SideChat> = {}): SideChat => ({
    id: "a",
    title: "Lisbon weekend",
    named: true,
    createdAt: 1,
    updatedAt: 10,
    pinned: false,
    archived: false,
    unread: false,
    parked: { items: [], conversationId: null, draft: "" },
    ...over,
  });

  test("nothing the list shows changed: the same object, so the list and what's kept stay as they are", () => {
    const base = chat();
    expect(mergeSummary(base, { id: "a", firstText: "plan a weekend", firstAt: 1, lastAt: 10, lastReplySeq: 3 }, false)).toBe(base);
    expect(mergeSummary(base, { id: "a", firstText: "plan a weekend", firstAt: 1, lastAt: 5, lastReplySeq: 3 }, false)).toBe(base);
    const unread = chat({ unread: true });
    expect(mergeSummary(unread, { id: "a", firstText: null, firstAt: 1, lastAt: 10, lastReplySeq: 4 }, true)).toBe(unread);
  });

  test("a later message moves it up, and a fresh reply marks it unread", () => {
    const base = chat();
    const next = mergeSummary(base, { id: "a", firstText: "plan a weekend", firstAt: 1, lastAt: 20, lastReplySeq: 4 }, true);
    expect(next).not.toBe(base);
    expect(next).toMatchObject({ updatedAt: 20, unread: true, title: "Lisbon weekend" });
    expect(base).toMatchObject({ updatedAt: 10, unread: false });
  });

  test("an unnamed one takes its name from its first words", () => {
    const next = mergeSummary(
      chat({ named: false, title: NEW_TITLE }),
      { id: "a", firstText: "plan a weekend in Lisbon.", firstAt: 1, lastAt: 10, lastReplySeq: 0 },
      false,
    );
    expect(next).toMatchObject({ title: titleFrom("plan a weekend in Lisbon."), named: true, updatedAt: 10 });
  });
});

describe("when a side chat began", () => {
  const chat = (over: Partial<SideChat> = {}): SideChat => ({
    id: "a",
    title: "Lisbon weekend",
    named: true,
    createdAt: 0,
    updatedAt: 0,
    pinned: false,
    archived: false,
    unread: false,
    parked: { items: [], conversationId: null, draft: "" },
    ...over,
  });
  const summary = { id: "a", firstText: "plan a weekend", firstAt: 1_700_000_000_000, lastAt: 1_700_000_900_000, lastReplySeq: 0 };

  test("a chat that joined the list from its kept name holds no time until its messages show up, then it began at its first message", () => {
    // withKeeping lists a renamed or pinned thread before any of its messages are read, with no time (your Sylo keeps none of a thread)
    const kept = new Map([["a", { title: "Demonstrating computer control abilities", pinned: false, archived: false }]]);
    const listed = withKeeping([], { kept, changes: new Map() }, new Set(), (id) => chat({ id, title: NEW_TITLE, named: false }));
    expect(listed[0]?.createdAt).toBe(0);
    const next = mergeSummary(listed[0] as SideChat, summary, false);
    expect(next.createdAt).toBe(1_700_000_000_000);
    expect(next.title).toBe("Demonstrating computer control abilities");
  });

  test("it began at the earliest time known: older messages read in move it back, later ones never move it", () => {
    const began = chat({ createdAt: 1_700_000_000_000, updatedAt: summary.lastAt });
    expect(mergeSummary(began, { ...summary, firstAt: 1_700_000_500_000 }, false)).toBe(began);
    expect(mergeSummary(began, { ...summary, firstAt: 1_699_999_000_000 }, false).createdAt).toBe(1_699_999_000_000);
  });
});

describe("names, pins and archives your Sylo keeps", () => {
  const chat = (id: string, over: Partial<SideChat> = {}): SideChat => ({
    id,
    title: "Plan a weekend in Lisbon",
    named: true,
    createdAt: 1,
    updatedAt: 10,
    pinned: false,
    archived: false,
    unread: false,
    parked: { items: [], conversationId: null, draft: "" },
    ...over,
  });
  const blank = (id: string) => chat(id, { title: NEW_TITLE, named: false, createdAt: 0, updatedAt: 0 });
  const keeping = (kept: ThreadKeeping["kept"] = new Map(), changes: ThreadKeeping["changes"] = new Map()): ThreadKeeping => ({ kept, changes });
  const none = new Set<string>();

  test("a rename on another device renames it here", () => {
    const threads = [chat("a"), chat("b")];
    const next = withKeeping(threads, keeping(new Map([["a", { title: "Lisbon in May", pinned: false, archived: false }]])), none, blank);
    expect(next[0]).toMatchObject({ id: "a", title: "Lisbon in May", named: true });
    expect(next[1]).toBe(threads[1]);
  });

  test("a pin shows at once, stays through your Sylo's echo, and one from another device shows too", () => {
    const threads = [chat("a")];
    const mine = withKeeping(threads, keeping(new Map(), new Map([["a", { pinned: true }]])), none, blank);
    expect(mine[0]).toMatchObject({ pinned: true, title: "Plan a weekend in Lisbon" });
    const echoed = withKeeping(mine, keeping(new Map([["a", { pinned: true, archived: false }]])), none, blank);
    expect(echoed).toBe(mine);
    const elsewhere = withKeeping(echoed, keeping(new Map([["a", { pinned: false, archived: false }]])), none, blank);
    expect(elsewhere[0]).toMatchObject({ pinned: false });
  });

  test("this device's change shows over your Sylo's until it's shown back", () => {
    const kept = new Map([["a", { title: "Lisbon", pinned: false, archived: false }]]);
    const next = withKeeping([chat("a")], keeping(kept, new Map([["a", { title: "Lisbon in May", archived: true }]])), none, blank);
    expect(next[0]).toMatchObject({ title: "Lisbon in May", archived: true, pinned: false });
  });

  test("an archive survives a relaunch: kept on the device before your Sylo shows it, and in the list as it last showed", () => {
    const changes = new Map([["a", { archived: true }]]);
    const relaunched = new Map(readChanges(ofAccount(forAccount("user-1", [...changes]), "user-1")));
    expect(relaunched).toEqual(changes);
    expect(withKeeping([chat("a")], keeping(new Map(), relaunched), none, blank)[0]).toMatchObject({ archived: true });
    const list: Kept[] = [{ id: "a", title: "Lisbon", named: true, createdAt: 1, updatedAt: 10, pinned: false, archived: true }];
    expect(readKept(ofAccount(forAccount("user-1", list), "user-1"))).toEqual(list);
    expect(readKept(parse(JSON.stringify(list)))).toEqual(list);
    expect(readKept(parse("not json"))).toEqual([]);
    expect(readKept(parse(undefined))).toEqual([]);
    // what can't be a listed chat is left out, and what's missing is the default
    expect(readKept(parse('[{"id": "a"}, {"title": "No id"}, null, {"id": "b", "title": "Lisbon", "pinned": "yes"}]'))).toEqual([
      { id: "b", title: "Lisbon", named: false, createdAt: 0, updatedAt: 0, pinned: false, archived: false },
    ]);
    expect(readChanges(parse('[["a", {"archived": "yes"}], ["b"], 7]'))).toEqual([]);
  });

  test("what the device keeps is one account's: the next person to sign in here reads none of it, nor sends its changes", () => {
    const list: Kept[] = [{ id: "a", title: "Lisbon", named: true, createdAt: 1, updatedAt: 10, pinned: true, archived: false }];
    const theirs = forAccount("user-1", list);
    expect(ofAccount(theirs, "user-2")).toBeUndefined();
    expect(readKept(ofAccount(theirs, "user-2"))).toEqual([]);
    expect(readChanges(ofAccount(forAccount("user-1", [["a", { pinned: true }]]), "user-2"))).toEqual([]);
    // nothing kept, something unreadable, or a list no account is named on: nobody's
    expect(ofAccount(undefined, "user-1")).toBeUndefined();
    expect(ofAccount("not json", "user-1")).toBeUndefined();
    expect(ofAccount(JSON.stringify(list), "user-1")).toBeUndefined();
  });

  test("a chat deleted since the update doesn't come back from what the earlier build kept", () => {
    const legacy: Kept[] = [
      { id: "deleted", title: "Old plans", named: true, createdAt: 1, updatedAt: 2, pinned: true, archived: false },
      { id: "kept", title: "Lisbon", named: true, createdAt: 1, updatedAt: 3, pinned: false, archived: false },
    ];
    // the first launch after the update: no list remembered yet, so the earlier build's is the list
    expect(launchList(undefined, legacy)).toEqual(legacy);
    // every launch after: the list as it last showed, whatever the earlier build's copy still holds until it has gone to your Sylo
    const listed: Kept[] = [{ id: "kept", title: "Lisbon in May", named: true, createdAt: 1, updatedAt: 9, pinned: false, archived: false }];
    expect(launchList(listed, legacy)).toEqual(listed);
    expect(launchList([], legacy)).toEqual([]);
  });

  test("what an earlier build kept waits for a sync that says what your Sylo keeps: never one a sealed Sylo without keys held back", () => {
    const read = { isSynced: true, keepsThreads: true, isSyncHeld: false };
    expect(canCarry(read)).toBe(true);
    expect(canCarry({ ...read, isSyncHeld: true })).toBe(false);
    expect(canCarry({ ...read, keepsThreads: false })).toBe(false);
    expect(canCarry({ ...read, isSynced: false })).toBe(false);
  });

  test("a thread this device hasn't seen joins the list once it has a title; one being erased never does", () => {
    const kept = new Map([
      ["new", { title: "Gift ideas", pinned: true, archived: false }],
      ["untitled", { pinned: true, archived: false }],
      ["gone", { title: "Old plans", pinned: false, archived: false }],
    ]);
    const next = withKeeping([chat("a")], keeping(kept), new Set(["gone"]), blank);
    expect(next.map((t) => t.id)).toEqual(["a", "new"]);
    expect(next[1]).toMatchObject({ title: "Gift ideas", named: true, pinned: true, updatedAt: 0 });
  });

  test("what an earlier build kept here goes up once, unless your Sylo has it or it's only the first words", () => {
    const legacy: Kept[] = [
      { id: "renamed", title: "Lisbon in May", named: true, createdAt: 1, updatedAt: 2, pinned: true, archived: false },
      { id: "first-words", title: titleFrom("plan a weekend in Lisbon"), named: true, createdAt: 1, updatedAt: 2, pinned: false, archived: true },
      { id: "has-title", title: "Mine", named: true, createdAt: 1, updatedAt: 2, pinned: true, archived: false },
      { id: "changed-since", title: "Older name", named: true, createdAt: 1, updatedAt: 2, pinned: false, archived: false },
      { id: "plain", title: "Gone quiet", named: true, createdAt: 1, updatedAt: 2, pinned: false, archived: false },
    ];
    const kept = new Map([["has-title", { title: "Theirs", pinned: false, archived: false }]]);
    const changes = new Map([["changed-since", { title: "Newer name" }]]);
    const firstWords = new Map([
      ["first-words", "plan a weekend in Lisbon"],
      ["plain", "something else entirely"],
    ]);
    expect(carriedUp(legacy, keeping(kept, changes), firstWords)).toEqual([
      ["renamed", { title: "Lisbon in May", pinned: true }],
      ["first-words", { archived: true }],
      ["plain", { title: "Gone quiet" }],
    ]);
  });

  test("what an earlier build kept of a chat being erased, or erased, stays down: your Sylo would drop it, and it would go again every sync", () => {
    const legacy: Kept[] = [
      { id: "erasing", title: "Old plans", named: true, createdAt: 1, updatedAt: 2, pinned: true, archived: false },
      { id: "kept", title: "Lisbon in May", named: true, createdAt: 1, updatedAt: 2, pinned: false, archived: false },
    ];
    expect(carriedUp(legacy, keeping(), new Map(), new Set(["erasing"]))).toEqual([["kept", { title: "Lisbon in May" }]]);
  });

  test("an earlier build's long name goes up as the part your Sylo takes", () => {
    const long = `Plan ${"the long weekend ".repeat(8)}`;
    const legacy: Kept[] = [{ id: "a", title: long, named: true, createdAt: 1, updatedAt: 2, pinned: false, archived: false }];
    const [[, change]] = carriedUp(legacy);
    expect(change.title).toBe(cleanTitle(long));
    expect([...(change.title ?? "")].length).toBeLessThanOrEqual(80);
  });

  test("a new name is one line of at most 80 characters", () => {
    expect(cleanTitle("  Lisbon\n\tin\u0007 May  ")).toBe("Lisbon in May");
    expect(cleanTitle("   ")).toBe("");
    expect([...cleanTitle("🙂".repeat(90))]).toHaveLength(80);
  });
});

describe("the chats list your Sylo keeps (capability chats)", () => {
  const blank = (id: string): SideChat => ({
    id,
    title: NEW_TITLE,
    named: false,
    createdAt: 0,
    updatedAt: 0,
    pinned: false,
    archived: false,
    unread: false,
    parked: { items: [], conversationId: null, draft: "" },
  });
  const none = new Set<string>();

  test("600 side chats on a fresh device, none of their messages held, are all listed in order with their start times", () => {
    const kept = new Map(
      Array.from({ length: 600 }, (_, index) => {
        const n = index + 1;
        return [`side-${n}`, { ...(n % 50 === 0 ? { title: `Chat ${n}`, pinned: true } : { pinned: false }), archived: false, made: n * 10, last: n * 10 + 5 }];
      }),
    );
    const list = withKeeping([], { kept, changes: new Map() }, none, blank);
    expect(list).toHaveLength(600);
    for (const chat of list) {
      const n = Number(chat.id.slice("side-".length));
      expect([chat.createdAt, chat.updatedAt, chat.kept]).toEqual([n * 10, n * 10 + 5, true]);
    }
    // pinned first, then newest
    const shown = listedRows(list, false);
    expect(shown.slice(0, 3).map((chat) => chat.id)).toEqual(["side-600", "side-550", "side-500"]);
    expect(shown[12]?.id).toBe("side-599");
    expect(shown.at(-1)?.id).toBe("side-1");
  });

  test("an entry's start is the time your Sylo stored its first message, which messages read in later don't move", () => {
    const listed = withEntry(blank("a"), { pinned: false, archived: false, made: 1_000, last: 9_000 });
    expect(listed).toMatchObject({ createdAt: 1_000, updatedAt: 9_000, kept: true });
    expect(withEntry(listed, { pinned: false, archived: false, made: 1_000, last: 9_000 })).toBe(listed);
    const later = mergeSummary(listed, { id: "a", firstText: "later words", firstAt: 5_000, lastAt: 9_500, lastReplySeq: 0 }, false);
    expect([later.createdAt, later.updatedAt]).toEqual([1_000, 9_500]);
  });

  test("without an entry the list is built as before: an untitled thread with no messages doesn't join, and times are left alone", () => {
    const kept = new Map([["a", { pinned: false, archived: false }]]);
    expect(withKeeping([], { kept, changes: new Map() }, none, blank)).toEqual([]);
    const chat = { ...blank("b"), createdAt: 5, updatedAt: 6 };
    expect(withEntry(chat, { pinned: false, archived: false })).toBe(chat);
    expect(withEntry(chat, undefined)).toBe(chat);
  });
});

// Rename opens with the name as shown (New Side Chat in the person's language, or "Untitled" for an emoji-only title). Saving that untouched used
// to name the chat with it for good, so your Sylo and the first message never named it.
describe("Rename", () => {
  test("saving the name it opened with names nothing", () => {
    expect(renamedTo("New Side Chat", "New Side Chat")).toBeNull();
    expect(renamedTo("Nuevo chat lateral", " Nuevo chat lateral ")).toBeNull();
    expect(renamedTo("Untitled", "Untitled")).toBeNull();
    expect(renamedTo("Lisbon in May", "   ")).toBeNull();
  });

  test("a name typed over it is the chat's new name, as your Sylo takes one", () => {
    expect(renamedTo("New Side Chat", "Lisbon in May")).toBe("Lisbon in May");
    expect(renamedTo("Untitled", "  Lisbon\n in May ")).toBe("Lisbon in May");
  });

  test("the menu saves through it, against the name the dialog was opened with", () => {
    const menu = ts.sys.readFile(filePathOf(new URL("./ThreadMenu.tsx", import.meta.url))) ?? "";
    const opened = /<RenameDialog\s+title=\{([^}]+\))\}/.exec(menu)?.[1];
    expect(opened).toBeDefined();
    expect(menu).toContain(`renamedTo(${opened}, title)`);
    expect(menu).not.toMatch(/store\(\)\.rename\(shown\.id, title\)/);
  });
});

describe("the desktop window's sidebar", () => {
  test("sits beside the page, 280 wide while it's open, from a window that leaves the page a phone's column", () => {
    // the rail is always there while the window is wide; the sidebar sits beside it while it is open
    expect(deskStart(1280, true)).toBe(desk.rail + desk.width);
    expect(deskStart(1280, false)).toBe(desk.rail);
    expect(deskStart(desk.breakpoint, true)).toBe(desk.rail + 280);
    expect(deskStart(desk.breakpoint - 1, true)).toBeNull();
    expect(desk.breakpoint - desk.rail - desk.width).toBeGreaterThanOrEqual(400);
  });

  test("coming back, it takes Your Sylo's place beside the page where the window can't keep both", () => {
    // Your Sylo's panel is 400 and stays beside a page of at least 600
    const yourSylo = { width: 400, minMain: 600 };
    expect(crowdsPanel(1100, yourSylo)).toBe(true);
    expect(crowdsPanel(1000, yourSylo)).toBe(true);
    expect(crowdsPanel(1279, yourSylo)).toBe(true);
    // room for all three, or Your Sylo already lies over the page, or no sidebar at this width
    expect(crowdsPanel(1280, yourSylo)).toBe(false);
    expect(crowdsPanel(999, yourSylo)).toBe(false);
    expect(crowdsPanel(desk.breakpoint - 1, yourSylo)).toBe(false);
  });

  test("its shortcut is ⌘ or Ctrl with \\, by the character or by where the key sits, and never a character being typed", () => {
    const key = (over: Partial<Parameters<typeof isSidebarChord>[0]>) =>
      isSidebarChord({ key: "\\", code: "Backslash", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...over });
    expect(key({ metaKey: true })).toBe(true);
    expect(key({ ctrlKey: true })).toBe(true);
    // a German keyboard has # where a US one has \: the key in that place works, as \ itself needs Alt and Shift there
    expect(key({ metaKey: true, key: "#" })).toBe(true);
    // a layout that gives \ another key, unshifted
    expect(key({ ctrlKey: true, code: "IntlBackslash" })).toBe(true);
    expect(key({})).toBe(false);
    expect(key({ metaKey: true, key: "b", code: "KeyB" })).toBe(false);
    expect(key({ metaKey: true, shiftKey: true, key: "|" })).toBe(false);
    // AltGr is Ctrl+Alt on Windows: \ typed on a German keyboard, } on a Spanish one (the key in \'s place)
    expect(key({ ctrlKey: true, altKey: true, code: "Minus" })).toBe(false);
    expect(key({ ctrlKey: true, altKey: true, key: "}" })).toBe(false);
  });

  // TypeScript's own reader: the app's tests have no Node types.
  const source = (file: string) => {
    const text = ts.sys.readFile(filePathOf(new URL(file, import.meta.url)));
    if (text === undefined) throw new Error(`can't read ${file}`);
    return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  };
  /** The JSX elements a function in `file` renders, by tag, each with its attributes' names. */
  const rendered = (file: ts.SourceFile, fn: string) => {
    const found: { tag: string; props: string[] }[] = [];
    const visit = (node: ts.Node, inside: boolean): void => {
      const here = inside || (ts.isFunctionDeclaration(node) && node.name?.text === fn);
      const open = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : undefined;
      if (here && open) found.push({ tag: open.tagName.getText(), props: open.attributes.properties.map((p) => p.name?.getText() ?? "") });
      ts.forEachChild(node, (child) => visit(child, here));
    };
    visit(file, false);
    return found;
  };

  test("the desktop shell shows the phone's sidebar body in place of the chats panel", () => {
    const drawer = source("./SideDrawer.web.tsx");
    const shell = rendered(drawer, "SideDrawer");
    expect(shell.map((e) => e.tag)).toEqual(expect.arrayContaining(["DeskSidebar", "Panel"]));
    // one or the other: the window shows its sidebar, or the web's panel
    // the window's sidebar where it is wide; the panel over the page where it isn't, and on the website while the main chat stands beside a page (nav/chat-beside.ts)
    expect(drawer.text).toMatch(/\{docked \? <DeskSidebar key=\{locale\} \/> : null\}/);
    expect(drawer.text).toMatch(/\{open && \(!docked \|\| beside\) \? \([\s\S]*?<Panel key=\{locale\} start=\{docked \? desk\.rail : 0\} \/>/);
    expect(drawer.text).toMatch(/const docked = deskStart\(width, true\) !== null;/);
    // no ◧ of its own: the page's pill (the website) and the title row's ▯ (the Mac window) put it away
    expect(rendered(drawer, "DeskSidebar")).toContainEqual({ tag: "SidebarBody", props: ["open", "docked"] });
    expect(rendered(source("./Sidebar.tsx"), "Sidebar")).toContainEqual({ tag: "SidebarBody", props: ["key", "open"] });
  });
});
