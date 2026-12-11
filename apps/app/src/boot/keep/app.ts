/**
 * The app's side of the paint stage for the web's companion login: the keeper that writes the paint slot, and the handoff that carries the person's words from the
 * painted composer to the real one. Started once where the companion's cache opens (session/SessionBridge.tsx), never for a device's login.
 */

import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { Asset } from "expo-asset";
import { isCacheOpen, onCacheWipe, writeCached } from "../../core/cache/cache.ts";
import { PAINT_SLOT } from "../../core/cache/paint-slot.ts";
import { firstFrame } from "../../core/chat/first-frame.ts";
import { INTER_FILES } from "../../core/theme/fonts.ts";
import { INTER_FACES, INTER_FAMILY } from "../../core/theme/inter-faces.ts";
import { setDraft } from "../../features/chat/draft.ts";
import * as link from "../paint/link.ts";
import { isChatAddress } from "../paint/stage.ts";
import { leaveFor, startHandoff } from "./handoff.ts";
import { startKeeper } from "./keeper.ts";
import { overlayOpen, sheetsText, takeSnapshot } from "./snapshot.ts";

/** The `@font-face` of the web's Inter, which the app registers with the `FontFace` API (core/theme/web-fonts.ts) and so is in no style sheet: the painted chat is drawn in it all the same. */
function fontFaces(): string {
  return INTER_FACES.map(({ key, weight }) => {
    const uri = Asset.fromModule(INTER_FILES[key]).uri;
    const path = uri.startsWith(globalThis.location.origin) ? uri.slice(globalThis.location.origin.length) : uri;
    return `@font-face{font-family:${INTER_FAMILY};src:url(${JSON.stringify(path)});font-weight:${weight};font-style:normal;font-display:block}`;
  }).join("\n");
}

/** Starts the keeper and the handoff for this page; returns the way to stop both. The keeper writes only on the chat's own address. */
export function startPaint(): () => void {
  const stopHandoff = startHandoff({ setDraft, now: () => Date.now() });
  // the app will not show this chat (sign-in, onboarding, a link elsewhere), or has no cache to draw from: the painted one leaves at once
  const stopReveal = firstFrame.onReveal((by) => {
    const reason = leaveFor(by);
    if (reason !== undefined) link.leave(reason);
  });
  const observed = (listener: () => void): (() => void) => {
    const root = document.getElementById("root");
    if (root === null || typeof MutationObserver === "undefined") {
      return () => {};
    }
    const observer = new MutationObserver(listener);
    observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
    return () => observer.disconnect();
  };
  const stopKeeper = startKeeper({
    take: () =>
      isChatAddress(globalThis.location)
        ? takeSnapshot({
            root: document.getElementById("root"),
            hasOverlay: () => overlayOpen(document),
            sheets: () => sheetsText(document),
            fonts: fontFaces,
            origin: globalThis.location.origin,
            width: globalThis.innerWidth,
            scheme: document.documentElement.style.colorScheme === "dark" ? "dark" : "light",
            now: () => Date.now(),
            minor: CAPS_MINOR,
          })
        : undefined,
    write: (slot) => writeCached(PAINT_SLOT, slot),
    isOpen: isCacheOpen,
    isChatAtEnd: link.isChatAtEnd,
    onChatAtEnd: link.onChatAtEnd,
    onChange: observed,
    onHidden: (listener) => {
      const hear = () => {
        if (document.visibilityState === "hidden") listener();
      };
      document.addEventListener("visibilitychange", hear);
      return () => document.removeEventListener("visibilitychange", hear);
    },
    onWipe: onCacheWipe,
    idle: (run) => {
      if (typeof requestIdleCallback === "function") {
        const handle = requestIdleCallback(run, { timeout: 5000 });
        return () => cancelIdleCallback(handle);
      }
      const timer = setTimeout(run, 50);
      return () => clearTimeout(timer);
    },
    later: (run, ms) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  });
  // the login ends or changes: the painted chat (its) leaves, and what was typed in it is not kept for a later login (link.ts lapses it)
  return () => {
    stopKeeper();
    stopReveal();
    stopHandoff();
    link.leave("away");
  };
}
