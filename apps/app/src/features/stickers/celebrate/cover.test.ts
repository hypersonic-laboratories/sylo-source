// The app under a celebration (./cover): hidden from screen readers and the keyboard while a card shows, and the focus back where it was
// once it has gone, in that order (a hidden app can't take focus, and hiding it drops the focus it had).
import { describe, expect, it } from "vitest";

import { type CoverPage, coverer, type Focusable } from "./cover";

/** A page as the cover sees it, logging what happens to it. */
function page(start: Focusable | null) {
  const log: string[] = [];
  let active = start;
  let hidden = false;
  const field = (name: string, connected = true): Focusable => ({
    isConnected: connected,
    focus: () => {
      log.push(hidden ? `focus ${name} (hidden: refused)` : `focus ${name}`);
      if (!hidden) active = field(name, connected);
    },
  });
  const dom: CoverPage = {
    active: () => active,
    hide: (on) => {
      hidden = on;
      log.push(on ? "hide" : "show");
      // hiding the app drops the focus it held, as a browser does under `inert`
      if (on) active = null;
    },
  };
  return { dom, log, field };
}

describe("the cover", () => {
  it("remembers the focus before hiding the app, and shows the app before giving the focus back", () => {
    const p = page(null);
    const composer = p.field("composer");
    p.log.length = 0;
    const cover = coverer({ ...p.dom, active: () => composer });
    cover.cover();
    cover.uncover();
    expect(p.log).toEqual(["hide", "show", "focus composer"]);
  });

  it("gives nothing back where nothing had focus, or what had it has left the page", () => {
    const none = page(null);
    const a = coverer(none.dom);
    a.cover();
    a.uncover();
    expect(none.log).toEqual(["hide", "show"]);

    const gone = page(null);
    const removed = gone.field("row", false);
    const b = coverer({ ...gone.dom, active: () => removed });
    b.cover();
    b.uncover();
    expect(gone.log).toEqual(["hide", "show"]);
  });

  it("uncovers once, and only after covering", () => {
    const p = page(null);
    const cover = coverer(p.dom);
    cover.uncover();
    cover.cover();
    cover.cover();
    cover.uncover();
    cover.uncover();
    expect(p.log).toEqual(["hide", "show"]);
  });
});
