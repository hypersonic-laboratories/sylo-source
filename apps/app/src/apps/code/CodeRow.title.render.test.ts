/**
 * A long session name is cut short in the wide sidebar (an ellipsis), so the row says the whole name when a pointer rests on it: its title carries the name, whether
 * the session is in the list or put away, and not only how it stands.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.stubGlobal("__DEV__", false);
vi.mock("@/fx/injectCSS.web", () => ({ injectCSS: () => () => {} }));
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => {} }));
vi.mock("./CodeSidebarParts", () => ({ CS_ICON: { more: null }, MenuTool: () => null }));
vi.mock("@/design", async () => {
  const { colors } = await import("@/design/tokens");
  return {
    face: () => ({ fontFamily: "x" }),
    typeScale: new Proxy({}, { get: () => ({ fontSize: 15, lineHeight: 20 }) }),
    useTheme: () => ({ colors: colors.dark }),
  };
});

import type { Session } from "./model";

const LONG = "Tidy the notes and list what is left to file under the kumquat recipes";

const session: Session = {
  key: "s1",
  hostId: "h1",
  run: undefined,
  session: "s1",
  folder: "~/work/sylo",
  title: LONG,
  state: "ended",
  at: Date.now() - 3600_000,
  harness: "claude",
};

describe("a session's row in the wide sidebar", () => {
  it("carries its whole name in its title, so a name cut short by the width can be read on hover", async () => {
    const { CodeRow } = await import("./CodeRow.web");
    const markup = renderToStaticMarkup(
      createElement(CodeRow, {
        session,
        host: { id: "h1", label: "Bison", online: true, harnesses: [{ id: "claude" }] },
        off: false,
        away: false,
        selected: false,
        now: Date.now(),
        seenAt: undefined,
        name: LONG,
        menu: [],
        menuOpen: false,
        onMenuOpen: () => {},
        onOpen: () => {},
      }),
    );
    expect(markup).toMatch(new RegExp(`title="${LONG} · [^"]+"`));
  });
});
