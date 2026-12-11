// The key page's own view (backend API rule 147): the pairing code, the join's progress and the button that starts each passkey ceremony, in
// words the page chooses and the app's origin can't change. Built with createElement and textContent alone (the page's content policy
// allows no HTML sink); its styles are the built page.css.

import type { ClickLike, Words } from "./ceremony.ts";
import { drawSigninCard, type SigninPick, type SigninView } from "./signin-sheet.ts";
import type { VisibilityGate } from "./visible.ts";

/** What the sheet shows while the join waits on the person's phone. */
export type Status = "pairing" | "approve" | "finishing";

/** The buttons: each names its action in words that can't be mistaken for another. */
export type Button = "create" | "confirm" | "unlock" | "lock_keep" | "lock_open" | "lock_put" | "lock_allow";

export interface Sheet {
  /** Shows the pairing code the person types on their phone. */
  showCode(display: string): void;
  showStatus(status: Status): void;
  /** Shows `button` (and `detail`, a line of what it is for: how many items a Locked statement names) and resolves with the trusted click on it; rejects with `cancelled` when the sheet is cleared first. */
  askClick(button: Button, detail?: string): Promise<ClickLike>;
  /** Shows the sign-in card for a request (signin-sheet.ts) and resolves with the person's trusted click on a login or on "Not now"; rejects with
   * `cancelled` when the sheet is cleared first. Absent where a sheet draws no card. */
  askSignin?(view: SigninView): Promise<SigninPick>;
  /** Empties the sheet; a button waiting is cancelled. */
  clear(): void;
}

export const cancelledByClear = (): Error => Object.assign(new Error("cancelled"), { name: "NotAllowedError" });

/** The person's name for the platform's passkey, from the platform alone (cosmetic). */
export function passkeyName(platform: string): string {
  if (/mac|iphone|ipad/i.test(platform)) {
    return "Touch ID";
  }
  return /win/i.test(platform) ? "Windows Hello" : "this computer's passkey";
}

export function words(button: Button, platform: string, inWindow: boolean): { readonly label: string; readonly note?: string } {
  const note = inWindow ? "This opens in a new window." : undefined;
  const base = {
    create: `Turn on ${passkeyName(platform)} for Sylo on this computer`,
    confirm: `Confirm with ${passkeyName(platform)}`,
    unlock: "Unlock Sylo on this computer",
    // The Locked words say what the check is for, so a click can't be taken for the unlock.
    lock_keep: `Keep Locked on this computer with ${passkeyName(platform)}`,
    lock_open: `Open Locked with ${passkeyName(platform)}`,
    lock_put: `Move into Locked with ${passkeyName(platform)}`,
    lock_allow: `Let your Sylo look in Locked with ${passkeyName(platform)}`,
  }[button];
  return note === undefined ? { label: base } : { label: base, note };
}

const STATUS: Readonly<Record<Status, string>> = {
  pairing: "Type this code in Sylo on your phone.",
  approve: "Approve this computer on your phone.",
  finishing: "Almost done. Keep this window open.",
};

export class DomSheet implements Sheet {
  readonly #document: Document;
  readonly #gate: VisibilityGate;
  readonly #platform: string;
  #root: HTMLElement | undefined;
  #reject: ((error: Error) => void) | undefined;

  constructor(document: Document, gate: VisibilityGate, platform: string) {
    this.#document = document;
    this.#gate = gate;
    this.#platform = platform;
  }

  #fresh(): HTMLElement {
    this.#cancelWaiting();
    this.#root?.remove();
    const root = this.#document.createElement("main");
    root.className = "sheet";
    this.#document.body.append(root);
    this.#root = root;
    return root;
  }

  #line(parent: HTMLElement, className: string, text: string): HTMLElement {
    const line = this.#document.createElement("p");
    line.className = className;
    line.textContent = text;
    parent.append(line);
    return line;
  }

  showCode(display: string): void {
    const root = this.#fresh();
    this.#line(root, "status", STATUS.pairing);
    this.#line(root, "code", display);
  }

  showStatus(status: Status): void {
    const root = this.#fresh();
    this.#line(root, "status", STATUS[status]);
  }

  askClick(button: Button, detail?: string): Promise<ClickLike> {
    const root = this.#fresh();
    const said = words(button, this.#platform, !this.#gate.supported);
    if (said.note !== undefined) {
      this.#line(root, "note", said.note);
    }
    if (detail !== undefined) {
      this.#line(root, "status", detail);
    }
    const element = this.#document.createElement("button");
    element.type = "button";
    element.className = "action";
    element.textContent = said.label;
    root.append(element);
    return new Promise<ClickLike>((resolve, reject) => {
      this.#reject = reject;
      this.#gate.watch(element);
      element.addEventListener("click", (event) => {
        this.#reject = undefined;
        resolve({ timeStamp: event.timeStamp, isTrusted: event.isTrusted });
      });
    });
  }

  askSignin(view: SigninView): Promise<SigninPick> {
    const root = this.#fresh();
    return new Promise<SigninPick>((resolve, reject) => {
      this.#reject = reject;
      drawSigninCard(this.#document, root, view, this.#gate, (pick) => {
        this.#reject = undefined;
        resolve(pick);
      });
    });
  }

  #cancelWaiting(): void {
    const reject = this.#reject;
    this.#reject = undefined;
    this.#gate.unwatch();
    reject?.(cancelledByClear());
  }

  clear(): void {
    this.#cancelWaiting();
    this.#root?.remove();
    this.#root = undefined;
  }
}

const WINDOW_TITLE: Readonly<Record<Words, string>> = {
  unlock: "Unlock Sylo on this computer",
  join: "Approve this computer for Sylo",
  fill: "Confirm signing in with Sylo on this computer",
  lock_keep: "Keep Locked on this computer",
  lock_open: "Open Locked on this computer",
  lock_put: "Move files into Locked",
  lock_allow: "Let your Sylo look in Locked for one request",
};

/** What the ceremony window reads of its document. */
export interface WindowDocument {
  readonly document: Document;
  hasFocus(): boolean;
  addEventListener(type: "focus" | "blur", listener: () => void): void;
  readonly timers: { setTimeout(run: () => void, ms: number): unknown };
  readonly now: () => number;
}

function windowButton(action: { readonly words: Words; readonly kind: "create" | "get" }, platform: string): string {
  if (action.words === "unlock") {
    return "Unlock";
  }
  if (action.words.startsWith("lock_")) {
    return `Confirm with ${passkeyName(platform)}`;
  }
  return action.kind === "create" ? `Turn on ${passkeyName(platform)}` : `Confirm with ${passkeyName(platform)}`;
}

/** The top-level ceremony window's sheet (DESIGN-3 section 2.7): the action named in words that can't be mistaken for another, a button that
 * works only after 500 ms of the window being visible and focused, and a trusted click. Resolves on that click; the caller then runs the ceremony. */
export function ceremonyButton(
  win: WindowDocument,
  action: { readonly words: Words; readonly kind: "create" | "get"; readonly detail?: string },
  platform: string,
): Promise<void> {
  const { document } = win;
  const root = document.createElement("main");
  root.className = "sheet";
  const title = document.createElement("p");
  title.className = "status";
  title.textContent = action.detail === undefined ? WINDOW_TITLE[action.words] : `${WINDOW_TITLE[action.words]}: ${action.detail}`;
  const element = document.createElement("button");
  element.type = "button";
  element.className = "action";
  element.disabled = true;
  element.textContent = windowButton(action, platform);
  root.append(title, element);
  document.body.append(root);
  let since: number | undefined;
  const seen = (): boolean => document.visibilityState === "visible" && win.hasFocus();
  const refresh = (): void => {
    if (seen()) {
      since ??= win.now();
      win.timers.setTimeout(() => {
        element.disabled = !(since !== undefined && win.now() - since >= 500 && seen());
      }, 500);
    } else {
      since = undefined;
      element.disabled = true;
    }
  };
  document.addEventListener("visibilitychange", refresh);
  win.addEventListener("focus", refresh);
  win.addEventListener("blur", refresh);
  refresh();
  return new Promise<void>((resolve) => {
    element.addEventListener("click", (event) => {
      if (event.isTrusted && since !== undefined && win.now() - since >= 500 && seen()) {
        resolve();
      }
    });
  });
}
