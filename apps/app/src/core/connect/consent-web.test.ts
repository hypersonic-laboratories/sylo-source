// The provider's consent page on the web (./consent-web.ts): a window in a browser tab, the person's own browser in the desktop app.
import { describe, expect, it } from "vitest";

import { type ConsentIo, consentBrowser } from "./consent-web.ts";

const URL_TO_OPEN = "https://slack.com/oauth/v2/authorize?client_id=1";

function io(parts: Partial<ConsentIo> = {}): ConsentIo & { windows: string[]; assigned: string[] } {
  const windows: string[] = [];
  const assigned: string[] = [];
  return {
    windows,
    assigned,
    desktop: () => undefined,
    openWindow: (url) => {
      windows.push(url);
      return null;
    },
    assign: (url) => void assigned.push(url),
    ...parts,
  };
}

describe("in the desktop app", () => {
  it("opens no window: begin() opens nothing, and show() hands the address to the person's browser once", async () => {
    const sent: string[] = [];
    const fake = io({
      desktop: () => async (url) => {
        sent.push(url);
        return { ok: true };
      },
    });
    const tab = consentBrowser(fake).begin();
    expect(sent).toEqual([]);
    expect(fake.windows).toEqual([]);
    const shown = tab.show(URL_TO_OPEN);
    let settled = false;
    void shown.then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sent).toEqual([URL_TO_OPEN]);
    // the page can't tell when the person is back: it never settles by itself (the result, the patience and Cancel end the wait)
    expect(settled).toBe(false);
    expect(fake.windows).toEqual([]);
    expect(fake.assigned).toEqual([]);
    expect(() => tab.close()).not.toThrow();
  });

  it("settles unopened when the system could not open a browser, and never navigates the app's own window", async () => {
    const fake = io({ desktop: () => async () => ({ ok: false, code: "ERR_UNOPENED" }) });
    expect(await consentBrowser(fake).begin().show(URL_TO_OPEN)).toBe("unopened");
    expect(fake.assigned).toEqual([]);
    const thrown = io({
      desktop: () => async () => {
        throw new Error("no command");
      },
    });
    expect(await consentBrowser(thrown).begin().show(URL_TO_OPEN)).toBe("unopened");
  });
});

describe("in a browser tab", () => {
  it("readies a popup inside the tap and points it at the address", () => {
    const page = { closed: false, location: { href: "" }, close() {} };
    const opened: string[][] = [];
    const fake = io({
      openWindow: (...args) => {
        opened.push([...args]);
        return page as unknown as Window;
      },
    });
    const tab = consentBrowser(fake).begin();
    expect(opened).toEqual([["", "sylo-connect", "popup,width=520,height=720"]]);
    void tab.show(URL_TO_OPEN);
    expect(page.location.href).toBe(URL_TO_OPEN);
  });

  it("never settles from the window reading closed: a provider with cross-origin-opener-policy makes it read closed while the person signs in", async () => {
    // slack.com answers `cross-origin-opener-policy: same-origin`; the opener's handle on it then reads closed from the first look.
    const page = { closed: true, location: { href: "" }, close() {} };
    const tab = consentBrowser(io({ openWindow: () => page as unknown as Window })).begin();
    let settled = false;
    void tab.show(URL_TO_OPEN).then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(settled).toBe(false);
  });

  it("closes the window it opened when the attempt ends", () => {
    let closes = 0;
    const page = {
      closed: false,
      location: { href: "" },
      close: () => {
        closes += 1;
      },
    };
    const tab = consentBrowser(io({ openWindow: () => page as unknown as Window })).begin();
    tab.close();
    expect(closes).toBe(1);
  });

  it("falls back to the tab's own page when no window opened", () => {
    const fake = io();
    void consentBrowser(fake).begin().show(URL_TO_OPEN);
    expect(fake.assigned).toEqual([URL_TO_OPEN]);
  });
});
