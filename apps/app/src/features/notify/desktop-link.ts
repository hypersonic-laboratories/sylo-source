/**
 * The desktop window's notifications, linked to the chat's connection for as long as it is open (session/SessionBridge.tsx, in the desktop app
 * alone): what the connection brings while the person isn't looking at the window (it shows behind other windows, or doesn't have the focus) is
 * told to the system once a burst is over (./desktop-notices). The app checks again that the window isn't looked at before it shows one, and
 * decides the words by the previews setting itself (apps/desktop/src-tauri/src/notify).
 */
import type { ChatStore } from "../../core/chat/store";
import { showDesktopNotice } from "../../core/desktop/app";
import type { DesktopNotice } from "../../core/desktop/hands-commands";
import type { SigninCard } from "../../core/vault/signin-core";
import { BURST_MS, burstNotice, NoticeWatch, type Pending, SigninWatch } from "./desktop-notices";

export interface DesktopNoticeOptions {
  /** Hands a notification to the app (tests give their own). */
  readonly show?: (notice: DesktopNotice) => void;
  /** Whether the person is looking at the window now. */
  readonly looking?: () => boolean;
  /** The sign-in cards of this device (SigninCore): one that waits on the person is told too. */
  readonly signins?: { getSnapshot(): readonly SigninCard[]; subscribe(listener: () => void): () => void };
}

/** How long a sign-in card that this device may still answer by itself stays untold, as the web's quiet window (features/chat/cards/browser/vault-step.ts). */
export const SIGNIN_QUIET_MS = 90_000;

function lookingAtWindow(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus();
}

/** Watches `chat` and tells the system what arrives while the window isn't looked at; returns the way to stop. */
export function linkDesktopNotices(chat: Pick<ChatStore, "subscribe" | "getSnapshot">, options: DesktopNoticeOptions = {}): () => void {
  const show = options.show ?? ((notice: DesktopNotice) => void showDesktopNotice(notice));
  const looking = options.looking ?? lookingAtWindow;
  const watch = new NoticeWatch();
  let waiting: Pending[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    timer = undefined;
    // a sign-in answered meanwhile (by this device, another or the end of its attempt) no longer waits on anyone; keyed by the card, which a newer request of its attempt keeps
    const open = new Set((options.signins?.getSnapshot() ?? []).filter((card) => card.phase === "open").map((card) => card.cardId));
    const notice = burstNotice(
      waiting.filter((one) => one.signin === undefined || open.has(one.signin)),
      chat.getSnapshot().profile?.name,
    );
    waiting = [];
    if (notice !== undefined && !looking()) show(notice);
  };
  const tell = (fresh: Pending[]) => {
    if (fresh.length === 0) return;
    waiting.push(...fresh);
    timer ??= setTimeout(flush, BURST_MS);
  };
  const heard = () => tell(watch.take(chat.getSnapshot()));
  const signinWatch = new SigninWatch();
  const quiet = new Set<ReturnType<typeof setTimeout>>();
  const signed = () => {
    const fresh = signinWatch.take(options.signins?.getSnapshot() ?? [], (runId) => chat.getSnapshot().runs.find((run) => run.runId === runId)?.thread);
    if (fresh.length === 0) {
      return;
    }
    // A card waits on the person only once it stayed open for SIGNIN_QUIET_MS (a woken app reads its vault before it can answer), as the web draws it:
    // told after the quiet window only if still open then: flush drops one answered meanwhile
    const held = setTimeout(() => {
      quiet.delete(held);
      tell(fresh);
    }, SIGNIN_QUIET_MS);
    quiet.add(held);
  };
  heard();
  signed();
  const unsubscribe = chat.subscribe(heard);
  const unsubscribeSignins = options.signins?.subscribe(signed);
  return () => {
    unsubscribe();
    unsubscribeSignins?.();
    if (timer !== undefined) clearTimeout(timer);
    for (const held of quiet) clearTimeout(held);
  };
}
