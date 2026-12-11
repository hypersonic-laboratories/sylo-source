// Where your Sylo lives: the page a launch opens is decided by the person's answers, so a killed app comes back to the wait, never the start;
// and every word is short and plain.
import { describe, expect, it } from "vitest";

import { resumeRoute, signedInPath } from "../path.ts";
import {
  AFTER_CHROME,
  afterAllow,
  COMPUTER_PAGES,
  computer,
  hiddenWherePages,
  PERMISSION_PAGES,
  PICKED_UP_MS,
  pickedUp,
  shortName,
  THIS_COMPUTER_PAGES,
  type WhereRecord,
  whereMode,
  whereRoute,
} from "./route.ts";
import { ALLOW, allWords, HOLDS, SETUP, SOON, soonWords, WHERE, WHICH } from "./words.ts";

/** A phone or a browser: never holds your Sylo itself. */
const PHONE = { holdsHere: false, computer: true, permissions: false };
/** The desktop app on a Mac that can hold your Sylo: it asks for macOS's permissions first. */
const APP = { holdsHere: true, computer: true, permissions: true };
/** The desktop app on a PC that can hold your Sylo: it asks for no permissions. */
const PC = { holdsHere: true, computer: true, permissions: false };
/** The desktop app on Linux (or a Mac or PC that can't hold it): a desktop window, but it sets up another computer, as a phone does. */
const WINDOW = { holdsHere: false, computer: true, permissions: false };
/** The computer as Coming soon, on a phone and in the desktop app. */
const SOON_PHONE = { holdsHere: false, computer: false, permissions: false };
const SOON_APP = { holdsHere: true, computer: false, permissions: true };

describe("whereMode", () => {
  it("asks with the computer's setup only where the build has it on and its environment offers computers, and as Coming soon otherwise", () => {
    expect(whereMode("on", true)).toBe("on");
    expect(whereMode("on", false)).toBe("soon");
    expect(whereMode("soon", true)).toBe("soon");
    expect(whereMode("soon", false)).toBe("soon");
    expect(whereMode("off", true)).toBe("off");
    expect(whereMode("off", false)).toBe("off");
  });
});

describe("while the computer is Coming soon", () => {
  // every record a device could hold, from a build that had the computer's setup or from the sample-data build
  const KEPT: WhereRecord[] = [
    computer(),
    computer("this"),
    computer("other"),
    { ...computer(), setUpAt: 1 },
    { ...computer(), setUpAt: 1, joined: "MacBook Air on macOS 27" },
    { ...computer("this"), allowed: true },
    { ...computer("this"), allowed: true, keptOn: true },
  ];

  it("never opens a page of the computer's setup, whatever was kept: a kept computer reopens the choice", () => {
    for (const ctx of [SOON_PHONE, SOON_APP]) {
      for (const record of KEPT) {
        const route = whereRoute(record, false, ctx);
        expect(route, JSON.stringify(record)).toBe("/where");
        expect(COMPUTER_PAGES).not.toContain(route?.split("/")[2]);
      }
    }
  });

  it("still opens the choice first, and goes on to the egg once the cloud is chosen", () => {
    expect(whereRoute(null, false, SOON_PHONE)).toBe("/where");
    expect(whereRoute({ where: "cloud" }, false, SOON_PHONE)).toBeNull();
    expect(whereRoute({ ...computer(), setUpAt: 1 }, true, SOON_PHONE)).toBeNull();
  });

  it("names every page of the computer's setup as hidden, and never the choice itself", () => {
    const pages = new Set<string>();
    for (const record of KEPT) for (const ctx of [PHONE, APP, PC]) pages.add(whereRoute(record, false, ctx)?.split("/")[2] ?? "");
    pages.add(afterAllow(true).split("/")[2] ?? "");
    for (const page of pages) expect(COMPUTER_PAGES, page).toContain(page);
    expect(COMPUTER_PAGES).not.toContain("");
    expect(COMPUTER_PAGES).not.toContain("index");
  });
});

describe("whereRoute", () => {
  it("opens the choice before anything is chosen, and nothing once the cloud is", () => {
    expect(whereRoute(null, false, PHONE)).toBe("/where");
    expect(whereRoute({ where: "cloud" }, false, PHONE)).toBeNull();
  });

  it("walks a phone through setting up another computer, waiting for it, and its joining", () => {
    expect(whereRoute(computer(), false, PHONE)).toBe("/where/setup");
    expect(whereRoute({ ...computer(), setUpAt: 1 }, false, PHONE)).toBe("/where/waiting");
    expect(whereRoute({ ...computer(), setUpAt: 1, joined: "MacBook Air on macOS 27" }, false, PHONE)).toBe("/where/connected");
  });

  it("asks the desktop app which computer, then walks this one through permissions, keeping it on and moving in", () => {
    expect(whereRoute(computer(), false, APP)).toBe("/where/which");
    expect(whereRoute(computer("this"), false, APP)).toBe("/where/allow");
    expect(whereRoute({ ...computer("this"), allowed: true }, false, APP)).toBe("/where/keep-on");
    expect(whereRoute({ ...computer("this"), allowed: true, keptOn: true }, false, APP)).toBe("/where/moving");
    expect(whereRoute(computer("other"), false, APP)).toBe("/where/setup");
  });

  it("asks a PC's desktop app which computer too, then walks this one straight to keeping it on: a PC asks for no permissions", () => {
    expect(whereRoute(computer(), false, PC)).toBe("/where/which");
    expect(whereRoute(computer("this"), false, PC)).toBe("/where/keep-on");
    expect(whereRoute({ ...computer("this"), keptOn: true }, false, PC)).toBe("/where/moving");
    // a record a Mac's walk kept says the same on a PC
    expect(whereRoute({ ...computer("this"), allowed: true }, false, PC)).toBe("/where/keep-on");
    expect(whereRoute(computer("other"), false, PC)).toBe("/where/setup");
  });

  it("never asks a phone or a browser which computer: theirs is always another one, whatever a record says", () => {
    expect(whereRoute(computer("this"), false, PHONE)).toBe("/where/setup");
  });

  it("walks a Linux window (or a Mac or PC that can't hold it) straight to setting up another computer, never This computer", () => {
    expect(whereRoute(computer(), false, WINDOW)).toBe("/where/setup");
    expect(whereRoute(computer("this"), false, WINDOW)).toBe("/where/setup");
    expect(whereRoute({ ...computer("this"), allowed: true, keptOn: true }, false, WINDOW)).toBe("/where/setup");
    expect(whereRoute({ ...computer(), setUpAt: 1 }, false, WINDOW)).toBe("/where/waiting");
    expect(whereRoute({ ...computer(), setUpAt: 1, joined: "Mac mini" }, false, WINDOW)).toBe("/where/connected");
  });

  it("is settled once the person went on from the computer's last page", () => {
    const joined: WhereRecord = { ...computer(), setUpAt: 1, joined: "Mac mini" };
    expect(whereRoute(joined, true, PHONE)).toBeNull();
    expect(whereRoute(null, true, PHONE)).toBeNull();
  });
});

describe("the pages each window has", () => {
  it("hides every page of the computer's setup while it is Coming soon or off, wherever this window is", () => {
    for (const ctx of [PHONE, APP, PC, WINDOW]) {
      expect(hiddenWherePages("soon", ctx)).toEqual(COMPUTER_PAGES);
      expect(hiddenWherePages("off", ctx)).toEqual(COMPUTER_PAGES);
    }
  });

  it("with the setup on, gives a capable Mac every page, a capable PC all but the permissions', and anywhere else another computer's pages only", () => {
    expect(hiddenWherePages("on", APP)).toEqual([]);
    expect(hiddenWherePages("on", PC)).toEqual(PERMISSION_PAGES);
    expect(PERMISSION_PAGES).toEqual(["allow", "chrome"]);
    expect(hiddenWherePages("on", PHONE)).toEqual(THIS_COMPUTER_PAGES);
    expect(hiddenWherePages("on", WINDOW)).toEqual(THIS_COMPUTER_PAGES);
    for (const page of ["setup", "waiting", "approve", "connected"]) expect(hiddenWherePages("on", PHONE), page).not.toContain(page);
    for (const page of ["which", "keep-on", "moving"]) expect(hiddenWherePages("on", PC), page).not.toContain(page);
  });

  it("never sends a window to a page it hides, whatever was kept", () => {
    const KEPT: WhereRecord[] = [
      computer(),
      computer("this"),
      computer("other"),
      { ...computer("this"), allowed: true },
      { ...computer("this"), allowed: true, keptOn: true },
      { ...computer(), setUpAt: 1 },
      { ...computer(), setUpAt: 1, joined: "Mac mini" },
    ];
    for (const [ctx, mode] of [
      [PHONE, "on"],
      [WINDOW, "on"],
      [APP, "on"],
      [PC, "on"],
      [SOON_PHONE, "soon"],
      [SOON_APP, "soon"],
    ] as const) {
      const hidden = hiddenWherePages(mode, ctx);
      for (const record of KEPT)
        expect(hidden, `${JSON.stringify(ctx)} ${JSON.stringify(record)}`).not.toContain(whereRoute(record, false, ctx)?.split("/")[2]);
    }
  });

  it("only lists pages that are under /where", () => {
    for (const page of THIS_COMPUTER_PAGES) expect(COMPUTER_PAGES).toContain(page);
    expect(THIS_COMPUTER_PAGES).not.toContain("setup");
  });
});

describe("a killed app", () => {
  // the signed-in walk with the step on: a new person (the egg due), on the account
  const path = signedInPath({ keys: false, autonomy: false, recoveryWords: false, where: true });
  const facts = (where: string | null) =>
    ({
      phase: "meet",
      keysDue: false,
      wordsAnswered: true,
      consented: true,
      eggDue: true,
      guideDue: false,
      autonomyDue: false,
      introSeen: true,
      where,
    }) as const;

  it("reopens on the wait for the computer, not on the start or the egg", () => {
    expect(resumeRoute(path, facts(whereRoute({ ...computer(), setUpAt: 1 }, false, PHONE)))).toBe("/where/waiting");
    expect(resumeRoute(path, facts(whereRoute(null, false, PHONE)))).toBe("/where");
  });

  it("goes on to the egg once it is settled, and never asks a device whose Sylo was made already", () => {
    expect(resumeRoute(path, facts(null))).toBe("/egg");
    expect(resumeRoute(path, { ...facts("/where"), eggDue: false, phase: "ready" })).toBe("/chat");
  });

  it("asks nothing in a build without the step", () => {
    const off = signedInPath({ keys: false, autonomy: false, recoveryWords: false });
    expect(resumeRoute(off, facts("/where"))).toBe("/egg");
  });

  it("says it picked up where it left off when the app opened on the wait, or came back to it a while later", () => {
    expect(pickedUp(1_000, 1_500, true)).toBe(true);
    expect(pickedUp(1_000, 1_000 + PICKED_UP_MS, false)).toBe(true);
    expect(pickedUp(1_000, 1_500, false)).toBe(false);
    expect(pickedUp(null, 1_500, true)).toBe(false);
  });
});

describe("the computer's name", () => {
  it("is the pairing's label up to what it runs on", () => {
    expect(shortName("MacBook Air on macOS 27")).toBe("MacBook Air");
    expect(shortName("Jack's Mac mini")).toBe("Jack's Mac mini");
    expect(shortName("")).toBe("");
  });
});

describe("Sylo in Chrome, between the permissions and Keep it on", () => {
  it("is the page after the permissions where the build has it, and Keep it on is the page after that", () => {
    expect(afterAllow(true)).toBe("/where/chrome");
    expect(AFTER_CHROME).toBe("/where/keep-on");
  });

  it("is skipped where the build has no extension, and a relaunch after it still opens Keep it on", () => {
    expect(afterAllow(false)).toBe("/where/keep-on");
    expect(whereRoute({ ...computer("this"), allowed: true }, false, APP)).toBe("/where/keep-on");
  });
});

describe("the words", () => {
  const words = [...allWords(), ...soonWords()];

  it("never call the place a home, a host, a server or a pod", () => {
    for (const line of words) expect(line, line).not.toMatch(/\b(home|host|hosting|server|servers|pod|self-host)\b/i);
  });

  it("say Coming soon only on the badge and the sheet it opens", () => {
    for (const line of allWords()) expect(line, line).not.toMatch(/\bcoming soon\b/i);
    expect(SOON.badge).toBe("Coming soon");
  });

  it("never promise that a Sylo started in the cloud moves to a computer later (that move isn't built)", () => {
    const asked = [WHERE.title, WHERE.lede, WHERE.computer.line, WHERE.computer.detail, WHERE.cloud.line, WHERE.cloud.detail, ...soonWords()];
    for (const line of asked) expect(line, line).not.toMatch(/\b(move|moves|moving|moved|switch|change|later|transfer)\b/i);
  });

  it("never call your Sylo an agent, an assistant or a bot", () => {
    for (const line of words) expect(line, line).not.toMatch(/\b(agent|assistant|bot|machine)\b/i);
  });

  it("say the other computer must be a Mac or a PC, from the one place that names them", () => {
    expect(SETUP.needs).toBe(HOLDS.needs);
    expect(HOLDS.kind).toBe("Mac or PC");
    expect(HOLDS.needs).toMatch(/\ba Mac\b.*\ba PC\b/);
    expect(WHICH.other.line).toContain(HOLDS.kind);
    // nothing names a system Sylo can't live on (Linux), and only the setup's one line and the Mac's own permissions page name a system
    for (const line of allWords()) expect(line, line).not.toMatch(/\bLinux\b/);
    const mine: readonly string[] = [HOLDS.needs, ...Object.values(ALLOW)];
    for (const line of allWords()) if (!mine.includes(line)) expect(line, line).not.toMatch(/\b(macOS|Windows)\b/);
  });

  it("keep each line short: one line on a phone where it can be, two at most", () => {
    for (const line of words) expect(line.length, line).toBeLessThanOrEqual(90);
  });
});
