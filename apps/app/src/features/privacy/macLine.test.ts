// Who is told what Computer use on a Mac adds to what a recipient gets: the person at the Mac's own window, where they decide, and anywhere
// else only someone whose account has a Mac linked. Nobody else reads a line about something that can't be happening for them.
import { beforeEach, describe, expect, it, vi } from "vitest";

type Host = { hostId: string; platform: "macos" };

const here = vi.hoisted(() => ({
  hands: false,
  state: undefined as object | null | undefined,
  chat: undefined as { getSnapshot: () => { hosts: readonly Host[] } } | undefined,
}));

vi.mock("@/features/hands/store", () => ({
  get HANDS_HERE() {
    return here.hands;
  },
  useHands: (select: (s: { state: object | null | undefined }) => unknown) => select({ state: here.state }),
}));
vi.mock("@/session/session", () => ({ useSession: (select: (s: { chat: typeof here.chat }) => unknown) => select({ chat: here.chat }) }));
// The chat's hook without React: the list as the store holds it now.
vi.mock("@/core/chat/use-chat", () => ({ useLinkedHosts: (store: typeof here.chat) => store?.getSnapshot().hosts ?? [] }));

const { showsMacLine, useMacLine } = await import("./macLine");

const MAC: Host = { hostId: "host-1", platform: "macos" };
const signedIn = (hosts: readonly Host[]) => ({ getSnapshot: () => ({ hosts }) });

beforeEach(() => {
  here.hands = false;
  here.state = undefined;
  here.chat = undefined;
});

describe("the Mac line of who receives what", () => {
  it("isn't shown on a phone or in a browser tab with no Mac linked", () => {
    expect(showsMacLine({ hasHands: false, hosts: [] })).toBe(false);
    here.chat = signedIn([]);
    expect(useMacLine()).toBe(false);
    // a status this window can't have had: without the desktop app's window it counts for nothing
    here.state = {};
    expect(useMacLine()).toBe(false);
  });

  it("is shown on a phone too once the account has a Mac linked", () => {
    expect(showsMacLine({ hasHands: false, hosts: [MAC] })).toBe(true);
    here.chat = signedIn([MAC]);
    expect(useMacLine()).toBe(true);
  });

  it("is shown in the desktop window as soon as the Mac says it has hands, before any link", () => {
    here.hands = true;
    here.chat = signedIn([]);
    // not answered yet, and a system without hands: no line
    expect(useMacLine()).toBe(false);
    here.state = null;
    expect(useMacLine()).toBe(false);
    here.state = {};
    expect(useMacLine()).toBe(true);
    expect(showsMacLine({ hasHands: true, hosts: [] })).toBe(true);
  });

  it("goes when the person signs out, and with the last Mac unlinked", () => {
    here.chat = signedIn([MAC]);
    expect(useMacLine()).toBe(true);
    here.chat = undefined;
    expect(useMacLine()).toBe(false);
    here.chat = signedIn([]);
    expect(useMacLine()).toBe(false);
  });
});

describe("the Mac line on a PC", () => {
  // breaks if a window with hands always says what Computer use on a Mac adds: a PC's window then tells of Mac apps it has none of
  it("isn't shown in a PC's window, whose hands are no Mac's", () => {
    expect(showsMacLine({ hasHands: true, here: "PC", hosts: [] })).toBe(false);
    expect(showsMacLine({ hasHands: true, here: "Mac", hosts: [] })).toBe(true);
  });
});
