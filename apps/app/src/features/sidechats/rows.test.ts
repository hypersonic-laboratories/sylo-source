import { describe, expect, test } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { chatListRows } from "./rows";
import type { SideChat } from "./store";

const chat = (id: string, over: Partial<SideChat> = {}): SideChat => ({
  id,
  title: id,
  named: true,
  createdAt: 1,
  updatedAt: 10,
  pinned: false,
  archived: false,
  unread: false,
  parked: { items: [], conversationId: null, draft: "" },
  ...over,
});

const base = { mainUnread: false, showArchived: false, tab: "chat" as const };

describe("the chats list, one model for every platform", () => {
  test("the main chat is the first row, whatever else is in the list", () => {
    const threads = [chat("old", { updatedAt: 1 }), chat("pinned", { pinned: true, updatedAt: 0 }), chat("gone", { archived: true })];
    for (const current of [null, "old", "pinned"]) {
      for (const showArchived of [false, true]) {
        const rows = chatListRows({ ...base, threads, current, showArchived });
        expect(rows[0]).toMatchObject({ kind: "main", id: null });
        expect(rows.filter((r) => r.kind === "main")).toHaveLength(1);
      }
    }
    expect(chatListRows({ ...base, threads: [], current: null })).toHaveLength(1);
    expect(chatListRows({ ...base, threads, current: null }).map((r) => r.id)).toEqual([null, "pinned", "old"]);
    expect(chatListRows({ ...base, threads, current: null, showArchived: true }).map((r) => r.id)).toEqual([null, "gone"]);
  });

  test("it is the selected row when it is the chat on screen, and a side chat is not", () => {
    const threads = [chat("a")];
    const onMain = chatListRows({ ...base, threads, current: null });
    expect(onMain.map((r) => r.selected)).toEqual([true, false]);
    const onSide = chatListRows({ ...base, threads, current: "a" });
    expect(onSide.map((r) => r.selected)).toEqual([false, true]);
    // in another app, no chat is the one on screen
    expect(chatListRows({ ...base, threads, current: null, tab: "things" }).some((r) => r.selected)).toBe(false);
  });

  test("the main chat is exactly one row and the side chats exactly the rest, with none and with thirty", () => {
    for (const n of [0, 3, 30]) {
      const threads = Array.from({ length: n }, (_, i) => chat(`c${i}`, { updatedAt: i }));
      const rows = chatListRows({ ...base, threads, current: null });
      expect(rows).toHaveLength(n + 1);
      expect(rows.filter((r) => r.kind === "main")).toHaveLength(1);
      expect(rows[0]).toMatchObject({ kind: "main" });
      expect(rows.filter((r) => r.kind === "side")).toHaveLength(n);
    }
  });

  test("it carries the main chat's unread dot", () => {
    expect(chatListRows({ ...base, threads: [], current: "a", mainUnread: true })[0]).toMatchObject({ kind: "main", unread: true });
  });

  test("a temporary chat on a new side chat leaves that chat out of the list: it is no thread, and no row is selected", () => {
    const fresh = chat("new", { title: "New Side Chat", named: false, updatedAt: 20 });
    const threads = [chat("older"), fresh];
    // without a temporary chat, the new side chat on screen is its own row
    expect(chatListRows({ ...base, threads, current: "new" }).map((r) => r.id)).toEqual([null, "new", "older"]);
    const rows = chatListRows({ ...base, threads, current: "new", ghost: true });
    expect(rows.map((r) => r.id)).toEqual([null, "older"]);
    expect(rows.some((r) => r.selected)).toBe(false);
    // a side chat that is a chat of its own (named, or kept by your Sylo) stays listed, and so does every chat not on screen
    expect(chatListRows({ ...base, threads: [chat("older"), { ...fresh, kept: true }], current: "new", ghost: true }).map((r) => r.id)).toEqual([
      null,
      "new",
      "older",
    ]);
    expect(chatListRows({ ...base, threads: [chat("older"), fresh], current: "older", ghost: true }).map((r) => r.id)).toEqual([null, "new", "older"]);
  });
});

describe("the sidebar hears whether a temporary chat is open", () => {
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
  test("SidebarBody gives the list model the open temporary chat", () => {
    const body = fs.readFileSync(filePathOf(new URL("./SidebarBody.tsx", import.meta.url)), "utf8");
    expect(body).toContain("const ghost = useGhostOpen();");
    expect(body).toMatch(/chatListRows\(\{[^}]*\bghost\b[^}]*\}\)/);
  });
});

// The three platforms share one body, so none can drift: the phone's sidebar, the desktop window's and the web's chats panel all draw SidebarBody,
// and SidebarBody draws the main chat's row first, pressing it opens the main chat.
describe("every sidebar draws the same body", () => {
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
  const read = (f: string) => fs.readFileSync(filePathOf(new URL(f, import.meta.url)), "utf8");
  const body = read("./SidebarBody.tsx");

  test("the phone's sidebar, the desktop window's and the chats panel are all SidebarBody", () => {
    expect(read("./Sidebar.tsx")).toContain("<SidebarBody");
    const web = read("./SideDrawer.web.tsx");
    expect(web.match(/<SidebarBody/g)).toHaveLength(2);
  });

  test("its main chat row is opened with one press, and sits before the side chats", () => {
    expect(body).toContain('testID="sidebar-main-chat"');
    expect(body).toMatch(/onPress=\{\(\) => openChat\(null\)\}/);
    // drawn once, above the scroller, whatever app the sidebar is in
    expect(body.match(/mainChat\(mainRow\)/g)).toHaveLength(1);
    expect(body.indexOf("mainChat(mainRow)")).toBeLessThan(body.indexOf("<ScrollView"));
    // its dots: a new reply from the model, and a question waiting on the person
    expect(body).toMatch(/const mainChat = [\s\S]*?unread=\{r\.unread\}\s*needsYou=\{asks\(null\)\}/);
    // on a phone the apps list draws it instead, as the first of the apps, with the same marks and the same press; never both
    const apps = read("./AppsList.tsx");
    expect(apps).toContain('testID="sidebar-main-chat"');
    expect(apps).toMatch(/id === LOCKED \? \(\s*<ChatRow[\s\S]*?unread=\{mainUnread\}\s*needsYou=\{mainNeedsYou\}[\s\S]*?onPress=\{\(\) => openChat\(null\)\}/);
    expect(body).toMatch(/mainRow\?\.kind === "main" && !mainInApps \?/);
  });
});
