/**
 * When a sticker may be celebrated: the gate. Plain data, so each condition is tested without a screen (./gate.test.ts); the host reads
 * the facts live (./use-gate-facts) and asks here before every card. A celebration never interrupts: it waits, and the queue keeps it.
 *
 *   celebrationGate({ foreground, route, keyboard, call, holds })   // "open", or the first reason it waits
 *
 * Every condition, and where it is known:
 * - foreground: the app is active (iOS and Android: AppState); the web: the page is visible and its window has focus.
 * - route: the focused route (expo-router's segments) is in a tab (Chat, Things, Mepedia, Today, Library): its own screen or a page pushed
 *   inside it (a Mepedia page, a thing), or the guide. A sheet or modal route (Settings, Your Sylo's sheet, a document, the browser, the
 *   call, history) is a route of its own at the root, so it closes the gate; so does a pushed page that is itself a confirmation (Forget
 *   everything, Remove an import). A card in progress on any page holds it (below).
 * - keyboard: no software keyboard is up (iOS and Android); on the web, no one is typing (`takesTyping`): on a touch screen a focused
 *   field (the browser's keyboard is up), with a mouse a field with a sentence half written in it (an empty composer kept focused for the
 *   next message doesn't count; the card gives the focus back to it).
 * - call: no call is dialing or live (features/call's store), even minimised to the mini call over the app.
 * - holds: flags the owning screens set while something must not be covered (`state/celebration-holds`): a slide to approve or a hold to
 *   confirm under a finger, a yes waiting out its Undo, the side chats' drawer, a menu, a task's sheet on the web, the globe being born. A screen that learns of a new
 *   moment like these sets a flag of its own; nothing here changes.
 * Once a card has begun it plays to the end: the gate is asked before a card, never during one.
 */

import { ASK_HOLD } from "../../../state/celebration-holds";

/** The tabs whose own screen may show a celebration (the app's tab routes, app/(app)/<tab>/index). */
export const CELEBRATION_TABS: readonly string[] = ["chat", "things", "mepedia", "today", "drive"];

export type GateFacts = {
  readonly foreground: boolean;
  /** The focused route's segments, as expo-router's `useSegments` gives them (["(app)", "chat"], ["(onboarding)", "guide"]). */
  readonly route: readonly string[];
  readonly keyboard: boolean;
  readonly call: boolean;
  /** The holds set right now (any one closes the gate). */
  readonly holds: readonly string[];
};

/** "open", or why it waits: the first condition not met, in the order above. */
export type GateAnswer = "open" | "background" | "route" | "keyboard" | "call" | "hold";

/** Pages pushed inside a tab that are themselves a confirmation in progress (`<tab>/<page>`): never covered. */
export const CONFIRMING_PAGES: readonly string[] = ["mepedia/forget", "mepedia/remove"];

/** Whether the focused route is one a celebration may cover: in a tab (its own screen or a page pushed in it), or the guide. */
export function isCelebrationRoute(route: readonly string[]): boolean {
  const [group, tab, page] = route;
  if (group === "(app)") return CELEBRATION_TABS.includes(tab ?? "") && !(page !== undefined && CONFIRMING_PAGES.includes(`${tab}/${page}`));
  return route.length === 2 && group === "(onboarding)" && tab === "guide";
}

/** The element with focus, as much of it as says whether it takes typing (a DOM element; null when nothing has focus). */
export type FocusedElement = {
  readonly tagName: string;
  readonly type?: string;
  readonly isContentEditable?: boolean;
  readonly readOnly?: boolean;
  readonly disabled?: boolean;
  /** A field's text. */
  readonly value?: string;
  /** An editable's text. */
  readonly textContent?: string | null;
} | null;

/** Input types that aren't typed in. */
const UNTYPED = new Set(["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"]);

/** Whether someone is typing in the focused element (the web's stand-in for a keyboard being up); `touch`: a touch screen's browser. */
export function takesTyping(el: FocusedElement, { touch }: { touch: boolean }): boolean {
  if (!el) return false;
  let typed: boolean;
  if (el.isContentEditable) typed = !!el.textContent;
  else if (el.readOnly || el.disabled) return false;
  else if (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !UNTYPED.has((el.type ?? "text").toLowerCase()))) typed = !!el.value;
  else return false;
  return touch || typed;
}

/**
 * Whether a card waiting on the person is up. A card on show plays to its end for every other hold, but never over this one: it steps aside
 * (the host draws nothing) until the ask is answered, then plays again from its start.
 */
export function coversAsk(holds: readonly string[]): boolean {
  return holds.includes(ASK_HOLD);
}

export function celebrationGate(facts: GateFacts): GateAnswer {
  if (!facts.foreground) return "background";
  if (!isCelebrationRoute(facts.route)) return "route";
  if (facts.keyboard) return "keyboard";
  if (facts.call) return "call";
  if (facts.holds.length > 0) return "hold";
  return "open";
}
