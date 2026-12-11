// The key page's own sign-in card (client protocol rule 593; backend API rule 147): what the page says of a request it holds, in words it chooses from the
// request and its own vault alone, and the person's trusted click on a login or on "Not now". Built with createElement and textContent alone (the page's
// content policy, `require-trusted-types-for 'script'`, allows no HTML sink); its styles are the built page.css.
//
// What must never happen, one boundary each:
// - A word of the app's in the card: `SigninView` is built by the fill engine from the request and the vault, and nothing in it comes from a message.
// - A click that is not the person's: a click event that is not `isTrusted` is ignored here, and the visibility gate (visible.ts) is told which element the
//   offers are, so the engine knows whether the frame was seen unobscured for 500 ms before the click (`seen`).
// - A login, a username or a site leaving the page: this module draws into the page's own document and resolves in-page; nothing here posts or logs.

import type { ClickLike } from "./ceremony.ts";
import type { VisibilityGate } from "./visible.ts";

/** Why a card has no login to offer. */
export type Empty = "saved" | "never" | "frame";

/** One login or seed to tap: its id (only ever resolved back in this page), and what the person named it. */
export interface SigninOffer {
  readonly id: string;
  readonly kind: "login" | "seed";
  readonly username: string | null;
  readonly title: string | null;
  /** For one kept for another page of the same site (crypto objects rule 181's `site`), the host it was saved for; none for the request's own origin. */
  readonly site?: string;
  /** Kept for another page of the site other than its `www.` twin, so the rule asks the person once before it is used here (change `signin-site-asks-once`). */
  readonly asks?: true;
}

/** What the card says: the site, the page it is in (when that is another host), where the sign-in goes, and the logins to tap. */
export interface SigninView {
  readonly host: string;
  readonly top?: string;
  readonly where: { readonly kind: "cloud" } | { readonly kind: "chrome"; readonly label: string | null };
  readonly field: "password" | "code" | "username";
  readonly offers: readonly SigninOffer[];
  readonly empty: Empty;
}

/** The person's choice: a login (with the click that chose it, and whether the frame was seen unobscured for 500 ms before it), or "Not now". */
export type SigninPick = { readonly kind: "item"; readonly id: string; readonly click: ClickLike; readonly seen: boolean } | { readonly kind: "decline" };

/** What the engine asks of the page for one card: draw it and wait for the choice, make the passkey check, close the card. */
export interface SigninHost {
  ask(view: SigninView): Promise<SigninPick>;
  /** The user-verified assertion of this device's own passkey, run for `click`; true only when it verified the person with this device's credential. */
  present(click: ClickLike): Promise<boolean>;
  /** Closes the card now; the choice being waited for ends as cancelled. */
  close(): void;
}

const LABEL_MOST = 64;

function clipped(text: string): string {
  const letters = [...text];
  return letters.length <= LABEL_MOST ? text : `${letters.slice(0, LABEL_MOST - 1).join("")}…`;
}

/**
 * The words of a card, as plain lines: what the person reads, apart from the offers and "Not now". When every offer is kept for another page of the site (not
 * its `www.` twin), the title asks it as the app's devices do (change `signin-site-asks-once`): "Use your example.com login on login.example.com?". This page writes no vault
 * record, so it asks again next time.
 */
export function signinLines(view: SigninView): { readonly title: string; readonly where: string; readonly empty?: string } {
  const where =
    view.where.kind === "cloud" ? "In Sylo's browser in the cloud" : `In your Chrome${view.where.label === null ? "" : ` on ${clipped(view.where.label)}`}`;
  const [first] = view.offers;
  if (first?.site !== undefined && view.offers.every((offer) => offer.asks === true && offer.site !== undefined)) {
    const what = first.kind === "seed" ? "code" : "login";
    return { title: `Use your ${clipped(first.site)} ${what} on ${view.host}?`, where };
  }
  const title = `Sign in to ${view.host}${view.top === undefined ? "" : ` on ${view.top}`}`;
  if (view.offers.length > 0) {
    return { title, where };
  }
  const empty = {
    saved: view.field === "code" ? `Your Vault has no authenticator code for exactly ${view.host}.` : `Your Vault has no saved login for exactly ${view.host}.`,
    never: `Sylo doesn't sign in on ${view.host}.`,
    frame: "Sylo can't sign in here: this page is part of another site.",
  }[view.empty];
  return { title, where, empty };
}

/** What an offer says: the login's username or title, or the seed's account, and for one saved for another page of the site, that page's host. */
export function offerText(offer: SigninOffer): string {
  const name = [offer.username, offer.title].find((each) => each !== null && each !== "") ?? undefined;
  let said: string;
  if (offer.kind === "seed") {
    said = name === undefined ? "Authenticator code" : `Code for ${clipped(name)}`;
  } else {
    said = name === undefined ? "Saved login" : clipped(name);
  }
  return offer.site === undefined ? said : `${said} (saved for ${clipped(offer.site)})`;
}

/**
 * Draws the card into `root` and calls `choose` once with the person's choice. The offers sit in one container the visibility gate watches; a click that is
 * not a trusted event is ignored. After a choice every button is disabled, and the caller clears the sheet when it is done with the card.
 */
export function drawSigninCard(document: Document, root: HTMLElement, view: SigninView, gate: VisibilityGate, choose: (pick: SigninPick) => void): void {
  const said = signinLines(view);
  const line = (className: string, text: string): void => {
    const element = document.createElement("p");
    element.className = className;
    element.textContent = text;
    root.append(element);
  };
  line("status", said.title);
  line("note", said.where);
  if (said.empty !== undefined) {
    line("note", said.empty);
  }
  const buttons: HTMLButtonElement[] = [];
  let chosen = false;
  const button = (className: string, text: string, pick: (click: ClickLike) => SigninPick): HTMLButtonElement => {
    const element = document.createElement("button");
    element.type = "button";
    element.className = className;
    element.textContent = text;
    element.addEventListener("click", (event) => {
      if (chosen || !event.isTrusted) {
        return;
      }
      chosen = true;
      const decided = pick({ timeStamp: event.timeStamp, isTrusted: true });
      for (const each of buttons) {
        each.disabled = true;
      }
      choose(decided);
    });
    buttons.push(element);
    return element;
  };
  if (view.offers.length > 0) {
    const list = document.createElement("div");
    list.className = "offers";
    for (const offer of view.offers) {
      list.append(button("offer", offerText(offer), (click) => ({ kind: "item", id: offer.id, click, seen: gate.clickAllowed(click) })));
    }
    root.append(list);
    gate.watch(list);
  }
  root.append(button("later", "Not now", () => ({ kind: "decline" })));
}
