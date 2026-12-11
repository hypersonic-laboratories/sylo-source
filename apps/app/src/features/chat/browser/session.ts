/**
 * The live browser's session, across turns: the errand's own browser, never "the newest one"
 * (KyKu's flaw), and a hand-back that always answers what was waiting on it (KyKu left the agent
 * waiting when the sheet closed in control).
 *
 *   openBrowser(turn.id)                       // /browser?turn=…  (watch)
 *   openBrowser(turn.id, { control: true })    // arrive holding the wheel
 *   const turn = useSessionTurn(turnId)         // (./use-session-turn) the newest turn that holds that turn's session
 *   handBackWheel(turn.id, note, { signedIn, verified })
 *
 * - A session opened again in a later turn (Sylo going on after you answered) moves there; the view
 *   follows it, so it always shows where the browser is now.
 * - Handing back: the store's handBack (with your note), then, a beat later (so a card has measured
 *   its receipt with your note in it), the turn's open "Your turn" is answered `done` (`picked`
 *   carries "verified" when you passed the page's check), and an open sign-in is answered
 *   `yourself` when you signed in on the page. Never the note's text or anything you typed into the
 *   page: those stay on this phone.
 */
import { plural, t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";
import { taskHref } from "../../background/task";
import type { ReceiptMark } from "../cards/Receipt";
import { type AssistantItem, type ChatItem, useChat } from "../store";
import { rowOf, runOfRow } from "./live/items";
import { normalizeUrl, parseAction } from "./pages";

/** The newest turn holding the session `turnId` opened (or held), else that turn itself. */
export function sessionTurn(items: readonly ChatItem[], turnId: string | undefined): AssistantItem | undefined {
  const own = items.find((it): it is AssistantItem => it.kind === "assistant" && it.id === turnId);
  const id = own?.browser?.session.id;
  if (!id) return own;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === "assistant" && it.browser?.session.id === id) return it;
  }
  return own;
}

/** Was this session used by an earlier turn too (Sylo going on in it, not opening it)? */
export function sessionSeenBefore(items: readonly ChatItem[], turn: AssistantItem): boolean {
  const id = turn.browser?.session.id;
  for (const it of items) {
    if (it.id === turn.id) return false;
    if (it.kind === "assistant" && it.browser?.session.id === id) return true;
  }
  return false;
}

/** The asks on a turn the wheel answers: its open "Your turn", or an open sign-in. */
export function wheelAsks(turn: AssistantItem | undefined) {
  const open = (turn?.requests ?? []).filter((r) => !r.answer);
  return { handoff: open.find((r) => r.request.kind === "handoff")?.request, signin: open.find((r) => r.request.kind === "signin")?.request };
}

/** The pages a turn used: each action that brought a new address, plus the page it started on unless it opened it. */
export function pagesUsed(log: readonly { action: string; url?: string }[]): number {
  const urls = new Set(log.filter((e) => e.url).map((e) => normalizeUrl(e.url!)));
  const opened = log.length > 0 && !!log[0].url && parseAction(log[0].action).verb === "open";
  return Math.max(1, urls.size + (opened ? 0 : 1));
}

/** Whether a task has reached no page: no site named and nothing in its log. Its card is not "live" on a site, and its record is not a use. */
export function noPageYet(domain: string, log: readonly unknown[]): boolean {
  return domain === "" && log.length === 0;
}

/** What a browser left in the record: "Used the browser on aircanada.com · 4 pages", or where it stopped; with no page ever opened, that it did not. */
export function browserRecord(domain: string, log: readonly { action: string; url?: string }[], stopped: boolean): string {
  // a task that ended before any page opened (a No to opening the site, say) used nothing: it never says it did
  if (noPageYet(domain, log)) return stopped ? t`Stopped before a page opened` : t`Didn’t open a page`;
  if (stopped) return domain ? t`Stopped on ${domain}` : t`Stopped`;
  const pages = pagesUsed(log);
  return domain
    ? plural(pages, { one: `Used the browser on ${domain} · # page`, other: `Used the browser on ${domain} · # pages` })
    : plural(pages, { one: "Used the browser · # page", other: "Used the browser · # pages" });
}

/** How a browser task ended, as the record's marks and words read it: `unseen` is a run this device only knows closed. */
export type BrowserEnding = "done" | "failed" | "stopped" | "unseen";

/** What a task that failed left in the record: it never reached a page, or didn't finish on the one it did. Never "Used the browser". */
export function browserFailure(domain: string): string {
  return domain === "" ? t`Couldn’t open the browser` : t`Couldn’t finish on ${domain}`;
}

/**
 * The mark and the words a closed browser leaves, the two read together: done is a check beside "Used the browser", stopped (called off) a dash, and a
 * failure the red mark beside what failed; a run that reached no page used nothing, so it is a dash, not a check.
 */
export function browserEndReceipt(
  domain: string,
  log: readonly { action: string; url?: string }[],
  ending: BrowserEnding,
): { mark: ReceiptMark; text: string } {
  if (ending === "failed") return { mark: "failed", text: browserFailure(domain) };
  if (ending === "stopped") return { mark: "neutral", text: browserRecord(domain, log, true) };
  return { mark: noPageYet(domain, log) ? "neutral" : "done", text: browserRecord(domain, log, false) };
}

/**
 * How a closed browser reads in the dock when no chat row holds its log (a reload forgets the rows): the card's record, but for the page count, which
 * only the log knows. `ending` is how the run ended, when the run book holds it.
 */
export function closedRecord(domain: string, ending: BrowserEnding | undefined): string {
  if (ending === "stopped") return browserRecord(domain, [], true);
  // After a reload no row says whether a page was ever reached, so a failure with no domain claims nothing of the cause.
  if (ending === "failed") return domain === "" ? t`Couldn’t finish in the browser` : browserFailure(domain);
  return domain === "" ? t`The browser has closed.` : t`Used the browser on ${domain}`;
}

/**
 * The live view's address for a turn's session. `control: "switch"` arrives taking the browser after handing back the other task in the person's hands. `back` names the task whose sheet the person opened it from, to Watch or to take control:
 * leaving the view (the ×, Hand back, Stop) returns them to that sheet (`taskToReturnTo`), not to the list under it.
 */
export function browserHref(turnId: string, { control = false, back }: { control?: boolean | "switch"; back?: string } = {}): Href {
  return `/browser?turn=${encodeURIComponent(turnId)}${control === "switch" ? "&control=switch" : control ? "&control=1" : ""}${back ? `&back=${encodeURIComponent(back)}` : ""}` as Href;
}

/**
 * The full view's address for a finished task by its run alone, for one that is no row of the open chat (it began elsewhere, or the chat has not
 * reached it): its last page, as the task's detail opens it.
 */
export function browserRunHref(runId: string, { back }: { back?: string } = {}): Href {
  return `/browser?run=${encodeURIComponent(runId)}${back ? `&back=${encodeURIComponent(back)}` : ""}` as Href;
}

/** Open the full view on a finished task's last page, by its run. */
export function openRunBrowser(runId: string, options: { back?: string } = {}) {
  router.push(browserRunHref(runId, options));
}

/** Open the live view on a turn's session. */
export function openBrowser(turnId: string, options: { control?: boolean | "switch"; back?: string } = {}) {
  router.push(browserHref(turnId, options));
}

/**
 * Where leaving the view goes: the task sheet the person opened it from (`back`, as `browserHref` writes it), else the screen under it: a
 * view opened from the chat or a link has no sheet to return to.
 */
export function taskToReturnTo(params: {
  turn?: string | undefined;
  run?: string | undefined;
  control?: string | undefined;
  back?: string | undefined;
}): string | undefined {
  // only the view's own task: a crafted `back` names no other sheet
  return params.back && (rowOf(params.back) === params.turn || (params.run !== undefined && params.back === params.run)) ? params.back : undefined;
}

/** Leave the live view for the task sheet it was opened from: the view goes, then the sheet opens over the page the person was on. */
export function returnToTask(taskId: string) {
  closeBrowser();
  // after the view has gone: a navigation in the same tick reads the stack from before it
  requestAnimationFrame(() => router.push(taskHref(taskId)));
}

/** Hand the wheel back and answer what waited on it (see the file's note). Safe to call twice. */
export function handBackWheel(
  turnId: string,
  note: string | undefined,
  { signedIn = false, verified = false, asked = false }: { signedIn?: boolean; verified?: boolean; asked?: boolean } = {},
) {
  const chat = useChat.getState();
  const turn = chat.items.find((it): it is AssistantItem => it.kind === "assistant" && it.id === turnId);
  // a task that is no row of the open chat holds its own hold: handing back is the run's, there is no "Your turn" row to answer
  if (!turn && runOfRow(turnId) !== undefined) {
    chat.handBack(turnId, note?.trim().slice(0, 500), asked);
    return;
  }
  if (!turn?.browser?.control) return;
  chat.handBack(turnId, note?.trim().slice(0, 500), asked);
  // a beat later: the card under the view measures its receipt with your note before it morphs
  setTimeout(() => {
    const now = useChat.getState().items.find((it): it is AssistantItem => it.kind === "assistant" && it.id === turnId);
    const { handoff, signin } = wheelAsks(now);
    if (handoff) useChat.getState().answer(turnId, handoff.id, "done", verified ? ["verified"] : undefined);
    if (signin && signedIn) useChat.getState().answer(turnId, signin.id, "yourself");
  }, 120);
}

/** Close the live view (or, opened on its own by a link, go to Chat). */
export function closeBrowser() {
  if (router.canDismiss()) router.dismiss();
  else router.replace("/chat" as Href);
}
