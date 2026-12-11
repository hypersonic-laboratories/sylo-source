// Back and Forward between sessions are walked by the screen, never read by the router as a link (which rebuilds the app from its start page).
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ Platform: { OS: "web" } }));

type Listener = (event: { stopImmediatePropagation(): void }) => void;
const entries: { id: string | undefined; href: string }[] = [];
let cursor = 0;
const listeners: { fn: Listener; capture: boolean }[] = [];
const router = vi.fn();

function pop(to: number): void {
  cursor = to;
  let stopped = false;
  const event = { stopImmediatePropagation: () => void (stopped = true) };
  // in the order they were added, whatever their capture flag: that is how a browser calls the listeners of the window itself
  for (const l of [...listeners]) {
    if (stopped) break;
    l.fn(event);
  }
}

const here = () => entries[cursor];
vi.stubGlobal("document", {});
vi.stubGlobal("window", {
  get location() {
    const [pathname = "", search = ""] = (here()?.href ?? "/").split("?");
    return { href: here()?.href ?? "/", pathname, search: search === "" ? "" : `?${search}` };
  },
  history: {
    get state() {
      return { id: here()?.id };
    },
    pushState: (state: { id: string }, _t: string, href: string) => {
      entries.splice(cursor + 1);
      entries.push({ id: state.id, href });
      cursor = entries.length - 1;
    },
    back: () => queueMicrotask(() => pop(cursor - 1)),
  },
  dispatchEvent: () => true,
  addEventListener: (_: string, fn: Listener, capture?: boolean) => listeners.push({ fn, capture: capture === true }),
  removeEventListener: (_: string, fn: Listener) =>
    void listeners.splice(
      listeners.findIndex((l) => l.fn === fn),
      1,
    ),
});

// the app loads this module before anything mounts, and the router adds its listener when it mounts, after it
const { addressOf, noteEntry, pushEntry, sessionOfAddress, walkHistory } = await import("./historyEntry");
const loaded = listeners.length;

beforeEach(() => {
  entries.length = 0;
  entries.push({ id: "router-1", href: "/code/a" });
  cursor = 0;
  listeners.length = loaded;
  listeners.push({ fn: () => router(entries[cursor]?.href), capture: false });
  router.mockClear();
  noteEntry("a");
});

describe("addresses", () => {
  it("reads the session out of both shapes of address, and out of no other page", () => {
    expect(sessionOfAddress("/code/abc", "")).toBe("abc");
    expect(sessionOfAddress("/code", "?id=abc")).toBe("abc");
    expect(sessionOfAddress("/code/new", "")).toBeUndefined();
    expect(sessionOfAddress("/chat", "")).toBeUndefined();
    expect(addressOf("x", "/code/a")).toBe("/code/x");
    expect(addressOf("x", "/code")).toBe("/code?id=x");
  });
});

describe("Back and Forward between sessions", () => {
  it("shows the session before on Back, the one after on Forward, and never hands those moves to the router", () => {
    const shown: string[] = [];
    walkHistory((key) => shown.push(key));
    pushEntry("b");
    pushEntry("c");
    pop(1);
    pop(0);
    pop(1);
    pop(2);
    expect(shown).toEqual(["b", "a", "b", "c"]);
    expect(router).not.toHaveBeenCalled();
  });

  it("leaves a page that is not a session to the router, from the first session", () => {
    entries.unshift({ id: "router-0", href: "/chat" });
    cursor = 1;
    const shown: string[] = [];
    walkHistory((key) => shown.push(key));
    pop(0);
    expect(shown).toEqual([]);
    expect(router).toHaveBeenCalledWith("/chat");
  });

  it("goes on past an entry a panel held and the app closed, out to the page before the first session", async () => {
    entries.unshift({ id: "router-0", href: "/chat" });
    cursor = 1;
    const shown: string[] = [];
    walkHistory((key) => shown.push(key));
    pushEntry();
    pop(1);
    await vi.waitFor(() => expect(router).toHaveBeenCalledWith("/chat"));
    expect(shown).toEqual([]);
  });
});
