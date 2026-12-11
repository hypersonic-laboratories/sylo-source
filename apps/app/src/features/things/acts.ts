/**
 * What a thing's page does around its acts (./shape.ts `ThingAct`): whether a press on one counts, and what a screen reader is told when
 * the page changes by itself. Pure, so the page's rules are tested without a page.
 *
 *   if (takesAct(act, movedAt, Date.now())) act.run();
 *   announce(pageNews(was, now));
 *
 * - An act on its way (`busy`) takes no press: asked once is asked.
 * - An act that can't be taken back (`final`) counts only once its button has stood still for the rest every docked card's answers take
 *   (features/chat/cards/rest.ts, 500 ms): since the page showed it, since its words changed, and since the page last moved it. A page
 *   that hasn't said when its acts last moved hasn't shown them yet, so it takes no final press at all.
 * - Every other act (opening a chat, filling the composer) answers at once: nothing it does can't be walked back.
 * - A page tells what changed on it while it was being read (its state, an act now on its way, what became of what was asked), never
 *   what it already said when it showed.
 */
import { takesPress } from "../chat/cards/rest";
import type { ThingAct } from "./shape";
import type { ThingState } from "./types";

/**
 * An act that takes the person to Chat: Answer or Open in Chat (`chat`), Open chat (`open-chat`), Reply to it (`reply`). From a task's sheet the sheet closes
 * first (./ThingPage.tsx `leave`): run under it, the sheet stayed over Chat, and its own close then left its route up over the whole app.
 */
export function leadsAway(act: Pick<ThingAct, "id">): boolean {
  return act.id === "chat" || act.id === "open-chat" || act.id === "reply";
}

export function takesAct(act: Pick<ThingAct, "busy" | "final">, movedAt: number | undefined, now: number): boolean {
  if (act.busy) return false;
  if (!act.final) return true;
  return movedAt !== undefined && takesPress(movedAt, now);
}

/**
 * What a thing's acts read as, and whose they are: when it changes, the buttons under a finger are not the ones it aimed at. Another
 * thing's acts are other buttons even when they read the same (the wide web's pane shows the picked thing's page in one place).
 */
export function actsKey(thingId: string, acts: readonly Pick<ThingAct, "id" | "label">[]): string {
  return [thingId, ...acts.map((act) => `${act.id}:${act.label}`)].join("|");
}

/** What a thing's page says beside its title: whose page it is, its state, an act on its way, and what became of the last thing asked. */
export type PageWords = {
  readonly id: string;
  readonly state: ThingState;
  /** The state as the page words it ("Stopped, 9:41 PM"). */
  readonly stateWords: string;
  /** The words of an act on its way ("Stopping…"); null with none. */
  readonly busy: string | null;
  /** What became of the last thing asked of it; null with nothing to say. */
  readonly said: string | null;
};

/**
 * What a screen reader is told when a thing's page changes by itself, each part a sentence: the state it moved to, an act now on its way,
 * what became of what was asked. iOS speaks no live region (design `announce`), so without this a person who pressed Stop there hears
 * nothing of how it came out. Null when nothing changed, on the page's first showing (it is read as it is explored), and when another
 * thing took the page's place.
 */
export function pageNews(was: PageWords | undefined, now: PageWords): string | null {
  if (was === undefined || was.id !== now.id) return null;
  const closes = (words: string) => (/[.!?…]$/.test(words) ? words : `${words}.`);
  const news = [
    now.state !== was.state ? now.stateWords : null,
    now.busy !== null && now.busy !== was.busy ? now.busy : null,
    now.said !== null && now.said !== was.said ? now.said : null,
  ].filter((each): each is string => each !== null);
  return news.length ? news.map(closes).join(" ") : null;
}
