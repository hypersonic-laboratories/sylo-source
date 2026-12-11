/**
 * KeyFrameHost (web twin): the key page's frame, one iframe for the app's life. The key page runs on its own origin (./origins.ts) and keeps this
 * computer's sealed device; the app asks it for a state and a few ops (./key-frame.ts, the only code that talks to it).
 *
 * - Mounted once in the root layout. The iframe is made when this browser has a login that is kept (a stored device is then known to the key page's
 *   `status`), and is never re-parented, re-keyed or reloaded: a state change only toggles the container around it, so an unlock in progress is
 *   never dropped. It is shown, as a centered panel over a scrim, exactly while a join, an unlock, a sign-in or one of Locked's ceremonies is pending (the key page's own sheet for
 *   the open request of a run, opened by the card's "Sign in": the app only names the run, it never sees the request or the login), and `display: none` otherwise.
 * - While it is shown nothing in the app lies over it, tilts, fades or filters it, or any element above it: no `transform`, no `opacity` under 1,
 *   no `filter` and no animation on the panel, the scrim or the root (the key page's own check of that is what makes a tap on its button count; if
 *   it sees the frame obscured it uses a window of its own instead, which only fails safe). The scrim is a plain background colour.
 * - "Cancel" is the app's one control and sits outside the frame, under the panel.
 * - The person's pointer and keys in the app are told to the key page (at most one in 30 s: ./key-frame.ts) so an unlocked computer stays unlocked
 *   while it is used.
 * - The sample-data build has no frame: the stand-in key page (./fake-key-page.ts) answers, and the panel shows a note where the sheet would be.
 */
import { createElement, type ReactNode, useCallback, useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";

import { MOCK } from "@/api/config";
import { radius, useTheme } from "@/design";
import { useSession } from "@/session/session";
import { Button } from "@/ui";
import { containerStyle, frameAttributes, panelStyle } from "./frame-layout.ts";
import { keyPage, useKeyPageView } from "./use-key-page.ts";
import { WEB_KEY_WORDS } from "./words.ts";

/**
 * react-dom's one call here, typed where it is used (as ui/side-panel/SidePanel.web.tsx does): the app takes no @types/react-dom. The frame is drawn on the
 * body, not in the app's tree: the settings overlay and every other modal are drawn there (z-index 9999), and a frame inside the app would sit under them.
 */
const { createPortal } = require("react-dom") as { createPortal: (children: ReactNode, container: Element) => ReactNode };

const SAMPLE_LOGIN_MS = 30 * 24 * 60 * 60 * 1000;

export function KeyFrameHost() {
  const page = keyPage();
  const companion = useSession((s) => s.companion);
  const chat = useSession((s) => s.chat);
  const kept = companion?.state === "kept" ? companion.exp : undefined;
  // the sample build has no login to keep: it is a computer that has one for a month
  const exp = MOCK ? Date.now() + SAMPLE_LOGIN_MS : kept;
  // once made, the frame stays for the page's life: a login ended elsewhere flips `kept` before endSession's retire reaches the page, and a frame
  // dropped then would discard that retire with it
  const framed = useRef(false);
  if (page !== undefined && exp !== undefined) framed.current = true;
  const mounted = page !== undefined && framed.current;
  const view = useKeyPageView();
  const frame = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    page?.controller.setCompanion(exp);
  }, [page, exp]);
  useEffect(() => {
    page?.holds((run) => chat?.placeOf(run) !== undefined);
  }, [page, chat]);
  useEffect(() => {
    if (mounted) void page.controller.start();
  }, [mounted, page]);
  // the person's input keeps an unlocked computer unlocked
  useEffect(() => {
    if (!mounted) return;
    const touch = () => page.controller.touch();
    document.addEventListener("pointerdown", touch, { passive: true });
    document.addEventListener("keydown", touch, { passive: true });
    return () => {
      document.removeEventListener("pointerdown", touch);
      document.removeEventListener("keydown", touch);
    };
  }, [mounted, page]);
  const loaded = useCallback(() => {
    const target = frame.current?.contentWindow;
    if (target) page?.client.attach(target);
  }, [page]);

  const { colors } = useTheme();
  if (!mounted) return null;
  const shown = view.panel !== undefined;
  return createPortal(
    createElement(
      "div",
      { "data-testid": "key-frame", style: containerStyle(shown) },
      createElement(
        "div",
        { style: panelStyle(colors.bg.surface, radius.card) },
        MOCK
          ? createElement("div", { style: { padding: 24, color: colors.text.secondary, font: "15px system-ui" } }, "The key page's sheet draws here.")
          : createElement("iframe", { ...frameAttributes(page.origin, WEB_KEY_WORDS.frameTitle), ref: frame, onLoad: loaded }),
      ),
      <View style={styles.cancel}>
        <Button variant="secondary" label={WEB_KEY_WORDS.cancel} onPress={() => void page.controller.cancel()} />
      </View>,
    ),
    document.body,
  );
}

const styles = StyleSheet.create({
  cancel: { alignItems: "center" },
});
