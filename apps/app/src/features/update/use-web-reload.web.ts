/**
 * The page's side of ./web-reload.ts: a deployed web build asks now and then which bundle the site serves, and reloads onto a newer one when
 * nothing would be lost and nobody is looking. Only a build served over http(s) by the site itself does this: the dev server has no
 * deployed bundle to compare with, and the desktop app's window loads the build it ships with.
 *
 * `window.__syloWebReload.state()` says what the page knows (content-free: the two bundle names and the first reason it waits), for checks.
 */

import { useEffect } from "react";
import { useCall } from "@/features/call/store";
import { staging } from "@/features/chat/attachments/state";
import { getDraft } from "@/features/chat/draft";
import { sendLine } from "@/features/chat/live-chat";
import { useChat } from "@/features/chat/store";
import { isLive, useVoiceUi } from "@/features/voice/ui-state";
import { ALL_TABS } from "@/nav/tab-table";
import { type Busy, busyReason, CHECK_EVERY_MS, entryOf, isStale, isTabRoot, lostSightOfTurn, mayAsk, pillShows, reconnected, reloadNow } from "./web-reload";
import { setUpdateWaiting } from "./web-reload-state";

/** How often the page looks again whether it may reload, once it knows a newer build is out (local reads only, no request). */
const CONSIDER_EVERY_MS = 5_000;
/** The build a reload was made for: a page that comes back still running the old one does not reload for it again (no loop). */
const TRIED = "sylo.web-reload.tried";
const TABS = ALL_TABS.map((tab) => tab.segment);
/** A react-native-web Modal (Settings, a dialog, a message's or a chat's menu), a sheet, the chats drawer, a native dialog. */
const LAYER = '[aria-modal="true"], [role="dialog"], dialog[open]';

function runningEntry(): string | undefined {
  for (const script of Array.from(document.scripts)) {
    const entry = entryOf(script.getAttribute("src"));
    if (entry) return entry;
  }
  return undefined;
}

/** Words in any field on the page: the composer, a search, an email being edited. */
function anythingTyped(): boolean {
  if (getDraft().trim() !== "") return true;
  for (const field of Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("textarea, input"))) {
    if (field instanceof HTMLInputElement && ["checkbox", "radio", "hidden", "button", "submit", "range", "file"].includes(field.type)) continue;
    if (field.value.trim() !== "") return true;
  }
  return false;
}

/** A reply being written, a message on its way to your Sylo or refused (its words would go with the page), or messages queued behind a turn. */
function turnNow(): boolean {
  const chat = useChat.getState();
  if (chat.activeTurnId !== null || chat.queue.length > 0) return true;
  return chat.items.some((item) => item.kind === "user" && item.delivery !== undefined);
}

/** When the page last saw a turn running or a message on its way (kept as the chat changes), and when it was hidden (undefined: on screen). */
let turnSeenAt = 0;
let hiddenAt: number | undefined;

function busyNow(): Busy {
  const staged = staging.getSnapshot();
  return {
    typed: anythingTyped(),
    turn: turnNow() || lostSightOfTurn(turnSeenAt, hiddenAt),
    // chips on the composer, chips that left with a message and are still going up, and a message still waiting to go: a reload would lose them
    upload: staged.chips.length > 0 || staged.leaving > 0 || sendLine.busy,
    voice: isLive(useVoiceUi.getState().phase),
    call: useCall.getState().status !== "idle",
    layer: !isTabRoot(location.pathname, TABS) || document.querySelector(LAYER) !== null,
  };
}

function tried(): string | null {
  try {
    return sessionStorage.getItem(TRIED);
  } catch {
    return null;
  }
}

export function useWebReload(): void {
  useEffect(() => {
    if (__DEV__ || !/^https?:$/.test(location.protocol)) return;
    const running = runningEntry();
    if (running === undefined) return;
    let served: string | undefined;
    const sawTurn = () => {
      if (turnNow()) turnSeenAt = Date.now();
    };
    sawTurn();
    hiddenAt = document.visibilityState === "hidden" ? Date.now() : undefined;
    let reach: string | undefined = useChat.getState().reach;
    const unwatch = useChat.subscribe(() => {
      sawTurn();
      const now = useChat.getState().reach;
      if (reconnected(reach, now)) void check();
      reach = now;
    });
    let lastTouch = Date.now();
    let asking = false;
    const touched = () => {
      lastTouch = Date.now();
    };
    const consider = () => {
      const stale = isStale(running, served) && tried() !== served;
      const busy = busyNow();
      setUpdateWaiting(pillShows({ stale, busy }));
      if (!reloadNow({ stale, busy, hidden: document.visibilityState === "hidden", idleMs: Date.now() - lastTouch })) return;
      try {
        if (served) sessionStorage.setItem(TRIED, served);
      } catch {
        // storage refused: the reload still happens; a page still on the old build would only reload once more
      }
      location.reload();
    };
    let askedAt = 0;
    const check = async () => {
      if (asking || !mayAsk(askedAt, Date.now())) return;
      asking = true;
      askedAt = Date.now();
      try {
        const page = await fetch("/", { cache: "no-store", credentials: "same-origin" });
        if (page.ok) served = entryOf(await page.text()) ?? served;
      } catch {
        // offline or refused: ask again later
      } finally {
        asking = false;
      }
      consider();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        hiddenAt = undefined;
        void check();
        return;
      }
      hiddenAt ??= Date.now();
      consider();
    };
    const events = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
    for (const name of events) window.addEventListener(name, touched, { capture: true, passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", check);
    const asks = setInterval(check, CHECK_EVERY_MS);
    const looks = setInterval(() => {
      if (isStale(running, served)) consider();
    }, CONSIDER_EVERY_MS);
    Reflect.set(window, "__syloWebReload", {
      state: () => ({
        running,
        served,
        stale: isStale(running, served),
        waitsFor: busyReason(busyNow()),
        hidden: document.visibilityState === "hidden",
        idleMs: Date.now() - lastTouch,
      }),
      check,
    });
    return () => {
      unwatch();
      for (const name of events) window.removeEventListener(name, touched, { capture: true });
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", check);
      clearInterval(asks);
      clearInterval(looks);
      Reflect.deleteProperty(window, "__syloWebReload");
      setUpdateWaiting(false);
    };
  }, []);
}
