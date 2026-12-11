// Which anchors the desktop app's window hands to the system (nav/desktop.web.ts), and which stay the page's own.
import { describe, expect, test } from "vitest";

import { externalAddress } from "./desktop-anchor.ts";

const PAGE = "tauri://localhost";
const anchor = (href: string, origin: string) => ({ href, origin });

describe("an anchor in the desktop app's window", () => {
  test("to a web, mail, phone or text address goes to the system", () => {
    expect(externalAddress(anchor("https://sylo.im/app/terms", "https://sylo.im"), PAGE)).toBe("https://sylo.im/app/terms");
    expect(externalAddress(anchor("http://example.com/a", "http://example.com"), PAGE)).toBe("http://example.com/a");
    expect(externalAddress(anchor("mailto:hello@sylo.im", "null"), PAGE)).toBe("mailto:hello@sylo.im");
    expect(externalAddress(anchor("tel:+15551234567", "null"), PAGE)).toBe("tel:+15551234567");
    expect(externalAddress(anchor("sms:+15551234567", "null"), PAGE)).toBe("sms:+15551234567");
  });

  test("inside the app, or to an address the system may not be handed, stays the page's", () => {
    expect(externalAddress(anchor("tauri://localhost/settings", "tauri://localhost"), PAGE)).toBeUndefined();
    expect(externalAddress(anchor("https://tauri.localhost/settings", "https://tauri.localhost"), "https://tauri.localhost")).toBeUndefined();
    for (const href of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "sylo://x", "smsto://x"]) {
      expect(externalAddress(anchor(href, "null"), PAGE), href).toBeUndefined();
    }
    expect(externalAddress(null, PAGE)).toBeUndefined();
  });
});
