// A starter's button (./starter-press.ts): a page in another tab is pushed with that tab's home beneath it and Back returns to where the button
// was pressed; the settings pages and Your Sylo are pushed as they are; Connect email hands the sheet that it is for the person's email (the
// sheet asks which mailbox where more than one is offered), in memory as Settings → Connectors' rows hand over theirs. The router, the chat and
// the connect sheet's intent are stood in for.
import { beforeEach, describe, expect, test, vi } from "vitest";

const nav = vi.hoisted(() => ({ calls: [] as unknown[][], canGoBack: true }));

vi.mock("expo-router", () => ({
  router: {
    push: (...args: unknown[]) => nav.calls.push(args),
    back: () => nav.calls.push(["back"]),
    canGoBack: () => nav.canGoBack,
    replace: (href: string) => nav.calls.push(["replace", href]),
  },
}));
vi.mock("./handoff", () => ({ openInChat: (text: string) => nav.calls.push(["chat", text]) }));
vi.mock("./prefill", () => ({ armPrefill: (id: string) => nav.calls.push(["arm", id]) }));
vi.mock("@/features/onboarding/connect/use-connectors", () => ({
  connectIntent: { set: (intent: { provider: string } | { email: true }) => nav.calls.push(["intend", intent]) },
}));

const { pressStarter } = await import("./starter-press");
const { opensConnect } = await import("./starter-targets");
const { dropOrigin, takeOrigin } = await import("../../nav/origin");

import type { Thing } from "./types";

const todo = (starter: string): Thing => ({
  id: `t-${starter}`,
  title: starter,
  state: "watching",
  todo: { starter, addedAt: 0, description: "", cta: { label: "Go" } },
});

beforeEach(() => {
  nav.calls = [];
  nav.canGoBack = true;
  dropOrigin();
});

describe("pressing a starter's button", () => {
  test("Import is pushed with Mepedia's home beneath it, and Back is kept for the page the button was on", () => {
    pressStarter(todo("import"), { path: "/things/t-abcdefghij", dialog: false });
    expect(nav.calls).toEqual([["/mepedia/import", { withAnchor: true }]]);
    expect(takeOrigin(Date.now())).toBe("/things/t-abcdefghij");
  });

  test("from nowhere it knows, Back goes to the Tasks list", () => {
    pressStarter(todo("import"));
    expect(takeOrigin(Date.now())).toBe("/things");
  });

  test("a settings page, the connect sheet and Your Sylo are pushed as they are, with nothing kept", () => {
    for (const [starter, href] of [
      ["autonomy", "/settings/autonomy"],
      ["kept-words", "/settings/emergency-kit"],
      ["named", "/sylo?section=customize"],
    ] as const) {
      nav.calls = [];
      pressStarter(todo(starter), { path: "/things", dialog: false });
      expect(nav.calls, starter).toEqual([[href]]);
    }
    expect(takeOrigin(Date.now())).toBeUndefined();
  });

  test("Connect email opens the connect sheet Settings → Connectors opens, for the person's email and no one mailbox, handed over in memory before the sheet opens", () => {
    pressStarter(todo("connect-email"), { path: "/things", dialog: false });
    // never Gmail by name: the sheet opens on the one mailbox offered, or asks which where there are more
    expect(nav.calls).toEqual([["intend", { email: true }], ["/settings/connect-sheet"]]);
    expect(takeOrigin(Date.now())).toBeUndefined();
    // the rows and pages that draw its button keep the connection watched (use-connectors `ConnectWatch`), and only theirs
    expect(opensConnect(todo("connect-email"))).toBe(true);
    expect(opensConnect({ ...todo("connect-email"), state: "done" })).toBe(false);
    expect(opensConnect(todo("import"))).toBe(false);
  });

  test("a chat starter hands its words to Chat and arms its to-do", () => {
    pressStarter(todo("brief"), { path: "/things", dialog: false });
    expect(nav.calls.map((call) => call[0])).toEqual(["chat", "arm"]);
  });

  test("opened as a dialog over the list, a button that goes to another tab, Chat or Your Sylo closes it first, and Back comes to the list", () => {
    const dialog = { path: "/things/t-abcdefghij", dialog: true };
    pressStarter(todo("import"), dialog);
    expect(nav.calls).toEqual([["back"], ["/mepedia/import", { withAnchor: true }]]);
    expect(takeOrigin(Date.now())).toBe("/things");
    nav.calls = [];
    pressStarter(todo("brief"), dialog);
    expect(nav.calls.map((call) => call[0])).toEqual(["back", "chat", "arm"]);
    nav.calls = [];
    pressStarter(todo("named"), dialog);
    expect(nav.calls).toEqual([["back"], ["/sylo?section=customize"]]);
  });

  test("a settings page and the connect sheet stay layered over the dialog, and with nothing to go back to the dialog's close lands on the list", () => {
    const dialog = { path: "/things/t-abcdefghij", dialog: true };
    pressStarter(todo("autonomy"), dialog);
    pressStarter(todo("connect-email"), dialog);
    expect(nav.calls).toEqual([["/settings/autonomy"], ["intend", { email: true }], ["/settings/connect-sheet"]]);
    nav.calls = [];
    nav.canGoBack = false;
    pressStarter(todo("import"), dialog);
    expect(nav.calls[0]).toEqual(["replace", "/things"]);
  });

  test("a row pressed beside a docked detail replaces it: the detail closes first, so the Settings page is not opened over it", () => {
    const beside = { path: "/things/t-abcdefghij", dialog: true, docked: true, row: true };
    pressStarter(todo("kept-words"), beside);
    expect(nav.calls).toEqual([["back"], ["/settings/emergency-kit"]]);
  });

  test("the detail's own button, even docked, keeps the layering, and a row with no detail open has nothing to close", () => {
    pressStarter(todo("kept-words"), { path: "/things/t-abcdefghij", dialog: true, docked: true });
    expect(nav.calls).toEqual([["/settings/emergency-kit"]]);
    nav.calls = [];
    pressStarter(todo("kept-words"), { path: "/things", dialog: false, docked: false, row: true });
    expect(nav.calls).toEqual([["/settings/emergency-kit"]]);
  });
});
