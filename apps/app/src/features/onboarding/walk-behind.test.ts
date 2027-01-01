import { describe, expect, test } from "vitest";

import { eggIsBehind, joinIsDue, pagesInView, walkIsBehind, whereIsBehind } from "./walk-behind.ts";

const PAGES = [
  "arrival",
  "phone",
  "code",
  "country",
  "sign-in",
  "verify",
  "keys",
  "kit",
  "join",
  "recovery-words",
  "consent",
  "data",
  "egg",
  "name",
  "connect",
  "connect-sheet",
  "autonomy",
  "guide",
  "guide-connect",
  "guide-import",
];

describe("an onboarding page once the app opens on Chat", () => {
  test("is never shown: every step of the walk is behind the person", () => {
    for (const page of PAGES) expect(walkIsBehind(page, "/chat", false)).toBe(true);
  });

  test("stays while the walk is still going, wherever it is", () => {
    for (const page of PAGES)
      for (const opens of ["/arrival", "/phone", "/phone-code", "/keys", "/kit", "/consent", "/egg", "/name", "/autonomy"])
        expect(walkIsBehind(page, opens, false)).toBe(false);
  });

  test("leaves a dev state, and no page at all, alone", () => {
    expect(walkIsBehind("egg", "/chat", true)).toBe(false);
    expect(walkIsBehind(undefined, "/chat", false)).toBe(false);
  });
});

describe("a page past joining, once this device turns out not to be on the account", () => {
  test("gives way to joining: consent, where, the egg, Make it yours and every other step", () => {
    for (const page of ["arrival", "keys", "recovery-words", "computer-words", "where", "consent", "egg", "name", "autonomy"])
      expect(joinIsDue(page, true, false), page).toBe(true);
  });

  test("is never the ways to join themselves, nor signing in, which goes on by itself", () => {
    for (const page of ["new-device", "join", "sign-in", "verify"]) expect(joinIsDue(page, true, false), page).toBe(false);
  });

  test("leaves a device on the account, a dev state, and no page at all, alone", () => {
    expect(joinIsDue("consent", false, false)).toBe(false);
    expect(joinIsDue("consent", true, true)).toBe(false);
    expect(joinIsDue(undefined, true, false)).toBe(false);
  });
});

describe("a move to a computer begun from Pod once the walk is over", () => {
  test("opens the pages of where your Sylo lives", () => {
    expect(walkIsBehind("where", "/chat", false, "move")).toBe(false);
    expect(walkIsBehind("where", "/chat", false)).toBe(true);
  });

  test("opens no other step of the walk, so Back from its first page lands on the app", () => {
    for (const page of PAGES) expect(walkIsBehind(page, "/chat", false, "move")).toBe(true);
  });
});

/**
 * The onboarding layout's choice on each render, as screens/(onboarding)/_layout.tsx makes it: leave for where the app opens, or draw the stack.
 * Drawing no stack leaves no page focused; drawing the stack with no page opens its first screen (Arrival). `hidden` stands for the pages a
 * build doesn't have.
 */
function walkTheLayout(start: readonly string[], opens: string, hidden: ReadonlySet<string> = new Set(), renders = 12): string[] {
  let shown: readonly string[] = start;
  let last: readonly string[] = start;
  const drawn: string[] = [];
  for (let i = 0; i < renders; i++) {
    if (shown.length > 0) last = shown;
    const [page] = pagesInView(shown, last);
    const leaves = (page !== undefined && hidden.has(page)) || walkIsBehind(page, opens, false);
    drawn.push(leaves ? "leave" : `stack:${page ?? "-"}`);
    // the redirect draws the stack away (no page for a moment); the stack, drawn with no page, opens on its first screen
    shown = leaves ? [] : shown.length > 0 ? shown : ["arrival"];
  }
  return drawn;
}

describe("an onboarding link opened once the walk is over", () => {
  test("leaves for Chat and holds that while the stack is gone, never drawing it again (the update loop)", () => {
    for (const start of [["egg"], ["name"], ["arrival"], ["sign-in"]]) {
      const drawn = walkTheLayout(start, "/chat");
      expect(
        drawn.every((d) => d === "leave"),
        `${start} ${drawn.join(" ")}`,
      ).toBe(true);
    }
  });

  test("a hidden page left mid-walk holds its redirect until the walk's own page is up, then draws the stack", () => {
    let shown: readonly string[] = ["keys"];
    let last = shown;
    const hidden = new Set(["keys"]);
    const decide = () => {
      if (shown.length > 0) last = shown;
      const [page] = pagesInView(shown, last);
      return page !== undefined && hidden.has(page) ? "leave" : `stack:${page}`;
    };
    expect(decide()).toBe("leave");
    shown = [];
    expect(decide()).toBe("leave");
    // the redirect lands where the walk is
    shown = ["egg"];
    expect(decide()).toBe("stack:egg");
  });

  test("reads the pages on screen, and the last ones only while none are", () => {
    expect(pagesInView(["where", "setup"], ["egg"])).toEqual(["where", "setup"]);
    expect(pagesInView([], ["where", "setup"])).toEqual(["where", "setup"]);
    expect(pagesInView([], [])).toEqual([]);
  });
});

describe("the egg, reached again once the person went on from it", () => {
  test("is behind them when the egg was no longer due or hatched as the page came into view (the web's Back from Make it yours)", () => {
    expect(eggIsBehind("egg", null, false)).toBe(true);
  });

  test("stays while it is due or hatched there, so the hand-off as Next is pressed is never cut short", () => {
    expect(eggIsBehind("egg", "due", false)).toBe(false);
    expect(eggIsBehind("egg", "hatched", false)).toBe(false);
  });

  test("leaves every other page, and a dev state, alone", () => {
    expect(eggIsBehind("name", null, false)).toBe(false);
    expect(eggIsBehind(undefined, null, false)).toBe(false);
    expect(eggIsBehind("egg", null, true)).toBe(false);
  });
});

describe("a setup page reached by Back after where your Sylo lives was settled", () => {
  test("goes on to where the walk is, decided by what was true as the page came into view", () => {
    expect(whereIsBehind("where", true, "walk", false)).toBe(true);
    // settled while on the page: the move to the egg is under way, nothing to send on
    expect(whereIsBehind("where", false, "walk", false)).toBe(false);
  });

  test("leaves a move begun from Pod, a dev state and every other page alone", () => {
    expect(whereIsBehind("where", true, "move", false)).toBe(false);
    expect(whereIsBehind("where", true, "walk", true)).toBe(false);
    expect(whereIsBehind("egg", true, "walk", false)).toBe(false);
  });
});
