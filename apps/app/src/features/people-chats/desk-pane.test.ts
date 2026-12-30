// The chats with people in the desktop app's window stand in Chat's main column (./desk-pane.ts), and a phone's over the app: the addresses each build
// leads to, the routes that serve both, and the sidebar that shows them beside the page.
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";

import { filePathOf } from "../../../test-support/file-path";

vi.mock("expo-router", () => ({ router: {}, Redirect: () => null, useFocusEffect: () => undefined, useLocalSearchParams: () => ({}) }));
vi.mock("@/ui/pointer", () => ({ FINE_POINTER: false }));

const read = (relative: string) => ts.sys.readFile(filePathOf(new URL(relative, import.meta.url))) ?? "";

/** The address modules as one build has them: the desktop window's, or a phone's. */
async function addressesIn(desktop: boolean) {
  vi.resetModules();
  vi.doMock("@/nav/desktop", () => ({ DESKTOP: desktop }));
  const chat = await import("./chat-address");
  const group = await import("./group-address");
  return { ...chat, ...group };
}

afterEach(() => {
  vi.doUnmock("@/nav/desktop");
  vi.resetModules();
});

const PEOPLE = { of: (account: string) => (account === "acct-sam" ? { id: "c-sam" } : undefined) } as never;
const CHAT = "g.CCCCCCCCCCCCCCCCCCCCCC";

describe("where a chat with people opens", () => {
  it("is over the app on a phone, as before", async () => {
    const at = await addressesIn(false);
    expect(at.CHATS_HREF).toBe("/chats");
    expect(at.chatHref({} as never, "acct-sam", PEOPLE)).toBe("/chats/c-sam");
    expect(at.groupHref(CHAT)).toBe("/chats/groups/CCCCCCCCCCCCCCCCCCCCCC");
  });

  it("is inside Chat in the desktop window, the list and both kinds of chat; the sheets stay over the app", async () => {
    const at = await addressesIn(true);
    expect(at.CHATS_HREF).toBe("/chat/people");
    expect(at.chatHref({} as never, "acct-sam", PEOPLE)).toBe("/chat/people/c-sam");
    expect(at.groupHref(CHAT)).toBe("/chat/people/groups/CCCCCCCCCCCCCCCCCCCCCC");
    // a new message, a new group, an invite and a group's page are sheets over the window
    expect(at.NEW_MESSAGE_HREF).toBe("/chats/new");
    expect(at.NEW_GROUP_HREF).toBe("/chats/groups/new");
    expect(at.groupPageHref(CHAT)).toBe("/chats/groups/page/CCCCCCCCCCCCCCCCCCCCCC");
    expect(at.inviteHref(CHAT)).toBe("/chats/groups/invite/CCCCCCCCCCCCCCCCCCCCCC");
  });

  it("is the same page under both addresses", async () => {
    const { paneAddress } = await import("./desk-pane");
    expect(paneAddress("/chats", "list", "")).toBe("/chats");
    expect(paneAddress("/chat/people", "person", "a b")).toBe("/chat/people/a%20b");
    expect(paneAddress("/chat/people", "group", "CCC")).toBe("/chat/people/groups/CCC");
    expect(paneAddress("/chats", "group", "CCC")).toBe("/chats/groups/CCC");
  });
});

describe("the routes", () => {
  // each page's route over the app and its twin in Chat, and the screen each serves
  const PAGES = [
    { page: "list", over: "chats/index", inChat: "(app)/chat/people/index", screen: "ChatsScreen" },
    { page: "person", over: "chats/[id]", inChat: "(app)/chat/people/[id]", screen: "PersonChatScreen" },
    { page: "group", over: "chats/groups/[id]", inChat: "(app)/chat/people/groups/[id]", screen: "GroupChatScreen" },
  ];

  it("serve each page over the app on a phone and in Chat in the window, from the same screen", () => {
    for (const { page, over, inChat, screen } of PAGES) {
      expect(read(`../../app/${over}.tsx`), over).toContain(`lateScreen("${over}")`);
      expect(read(`../../app/${inChat}.tsx`), inChat).toContain(`lateScreen("${inChat}")`);
      expect(read(`../../screens/${over}.tsx`), over).toContain(`overTheApp("${page}", ${screen})`);
      expect(read(`../../screens/${inChat}.tsx`), inChat).toContain(`inChat("${page}", ${screen})`);
    }
  });

  it("take a phone to its own page, and the window to Chat's", async () => {
    const { overTheApp, inChat } = await import("./desk-pane");
    const Screen = () => null;
    // tests are a phone's build: the route over the app is the screen itself, and the one in Chat is a way to it
    expect(overTheApp("person", Screen)).toBe(Screen);
    expect(inChat("person", Screen)).not.toBe(Screen);
  });
});

describe("the desktop window's sidebar", () => {
  it("shows People beside the page as a phone's does, and nothing where there are no chats", () => {
    const body = read("../sidechats/SidebarBody.tsx");
    expect(body).toContain("<SidebarPeople open={open} docked={docked} />");
    expect(body).not.toMatch(/docked \? null : <SidebarPeople/u);
  });

  it("lights no chat of your Sylo's while a chat with people is open in the main column", () => {
    expect(read("../sidechats/SidebarBody.tsx")).toMatch(/chatListRows\(\{ threads, current, tab: isPaneUp \? null : tab,/u);
  });
});
