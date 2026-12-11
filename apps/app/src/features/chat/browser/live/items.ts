/**
 * A real browser task as the store's rows hold one: a row of your Sylo's that carries the task's browser (for the task's detail, its full view and the
 * Tasks tab) and its hand-overs as "Your turn" cards. The chat draws no card for the browser itself (./list-items.ts `withoutBrowserCards`): only
 * what needs the person, a hand-over, a sign-in or a payment, which stands in the chat at the task's latest ask (its start while it has asked
 * nothing), so whenever the task needs you the card is at the bottom of the chat at that moment, never far up where the task began. Its words are
 * the task's own (its title, the site it's on, its latest label), never the page's. A browser your Sylo opened for the person reads as theirs, open
 * for them, and its record says when it closed for going unused.
 */
import { t } from "@lingui/core/macro";
import type { BrowserTask, HandoverAsk } from "@/core/browser/tasks";
import type { PayCard } from "@/core/vault/pay-core";
import type { SigninCard } from "@/core/vault/signin-core";
import type { CardRequest, RequestAnswer, SignInRequest } from "@/mock/cards/types";
// relative: the app's tests run these rows without the bundler's `@/` paths
import { type RunBookFacts, taskEnded, taskThread, waitingForBrowser, waitingForRoom } from "../../../../core/browser/tasks";
import { money } from "../../../../core/vault/pay-core";
import { taskTitle } from "../../../things/run-title";
import { vaultCardOf } from "../../../vault/card-view";
import type { AssistantItem, ChatItem } from "../../store";
import { NO_PAYS, type PlacedPay, type PlacedPays } from "./pays";
import { NO_SIGNINS, type PlacedSignin, type PlacedSignins } from "./signins";

/** The record of an opened browser that closed with nobody watching or driving it (the client protocol, rule 507). */
export const CLOSED_UNUSED = () => t`Your browser closed after going unused`;

/** The id a browser task's row has in the chat, which the full view's address names. */
const ROW_PREFIX = "browser-task:";

export function rowOf(runId: string): string {
  return `${ROW_PREFIX}${runId}`;
}

/**
 * The row of one task on its own, built from what this device saw of it: for a task that is no row of the open chat (it began in another chat
 * or thread, or the chat has not caught up), where its detail and its full view still need its browser. Never placed in a chat.
 */
export function standaloneRow(task: BrowserTask, book?: RunBookFacts): AssistantItem | undefined {
  return browserTaskRows([task], taskThread(task, book), NO_SIGNINS, NO_PAYS, book).find((row) => row.id === rowOf(task.runId));
}

/** The browser task a chat row shows, by the row's id; undefined for any other row. */
export function runOfRow(id: string | undefined): string | undefined {
  return id?.startsWith(ROW_PREFIX) ? id.slice(ROW_PREFIX.length) : undefined;
}

/**
 * The browser task a full view's address names: its row's run, else `run` in the address, else the one the task's row id says. A reload brings back
 * only the address, with no row for a task that ended meanwhile, and that last is the one that still names it.
 */
export function runOfAddress(
  row: { readonly browser?: { readonly run?: string } } | undefined,
  address: { readonly turn?: string; readonly run?: string },
): string | undefined {
  return row?.browser?.run ?? address.run ?? runOfRow(address.turn);
}

/**
 * The rows of the tasks started in `thread` (null: the main chat), each with its sign-in and payment cards in place of the hand-overs they
 * came with: one row for each, at its latest ask.
 */
export function browserTaskRows(
  tasks: readonly BrowserTask[],
  thread: string | null,
  signins: PlacedSignins = NO_SIGNINS,
  pays: PlacedPays = NO_PAYS,
  book?: RunBookFacts,
): AssistantItem[] {
  return tasks.filter((task) => taskThread(task, book) === thread).map((task) => taskRow(task, signins, pays, book));
}

type Ask = NonNullable<AssistantItem["requests"]>[number];

/** What a task asks of the person, in the order it asked: its hand-overs, with the sign-in and payment cards that stand in for some. */
function asksOf(task: BrowserTask, signins: PlacedSignins, pays: PlacedPays): Ask[] {
  const placed = signins.on(task.runId);
  const paying = pays.on(task.runId);
  return [
    ...task.asks
      .filter((ask) => !placed.replaced.has(ask.id) && !paying.replaced.has(ask.id))
      .map((ask) => ({
        request: {
          kind: "handoff" as const,
          id: ask.id,
          reason: reasonOf(ask),
          ...(ask.site === undefined ? {} : { site: { domain: ask.site } }),
          ...(ask.open === true ? { opened: true as const } : {}),
          ...(ask.vault === true ? { vault: true as const } : {}),
        },
        at: ask.since,
        ...(ask.answer === undefined ? {} : { answer: answerOf(ask.answer) }),
      })),
    ...placed.cards.map(signinRequest),
    ...paying.cards.flatMap(payRequests),
  ];
}

/**
 * Where a task's row stands in the chat: at its latest ask, so whenever the task needs the person the card comes up at the bottom of the chat then, and at its
 * start while it has asked nothing. (A browser opened for the person asks the moment it opens: that is where it began.)
 */
function placeOf(task: BrowserTask, asks: readonly Ask[]): number {
  return asks.reduce((latest, ask) => (ask.request.kind === "handoff" && ask.request.opened === true ? latest : Math.max(latest, ask.at)), task.startedAt);
}

/** How a task ended, or undefined while it goes on: a heard end, else the run book's own record of the end. */
function endOf(task: BrowserTask, book: RunBookFacts | undefined): BrowserTask["ended"] {
  if (!taskEnded(task, book)) return undefined;
  if (task.ended !== undefined) return task.ended;
  const listed = book?.ended.find((run) => run.runId === task.runId);
  return listed === undefined
    ? undefined
    : { outcome: listed.ending === "failed" ? "failed" : listed.ending === "stopped" ? "stopped" : "done", at: listed.endedAt ?? task.startedAt };
}

/** A task's row: at its latest place, carrying its browser and every ask (answered ones as their receipts). */
function taskRow(task: BrowserTask, signins: PlacedSignins, pays: PlacedPays, book: RunBookFacts | undefined): AssistantItem {
  const asks = asksOf(task, signins, pays);
  return liveRow(task, placeOf(task, asks), asks, endOf(task, book));
}

/**
 * The site an ended task's record names: the one it was sent to, which is the first its page reached (past a sign-in, consent or search page it started on), not where it happened to stand last (a task
 * that opened a news site and read its stories ended on a story's site, which is not what the person asked for).
 */
function mainSite(task: BrowserTask): string {
  const real = task.visits.find((visit) => !SIDE_PAGE.test(visit.site) && !SEARCH_SITES.has(visit.site));
  return (real ?? task.visits[0])?.site ?? task.site ?? "";
}

/** Sites a task passes through on its way, which are not where it was sent: a sign-in or consent page, and a search engine's results. */
const SIDE_PAGE = /^(accounts|login|signin|sso|auth|consent|id)\./;
const SEARCH_SITES = new Set(["google.com", "bing.com", "duckduckgo.com"]);

/** The row of the task itself: its card, live or settled into its record, at `at`. */
function liveRow(task: BrowserTask, at: number, asks: readonly Ask[], ended: BrowserTask["ended"]): AssistantItem {
  const site = ended === undefined ? (task.site ?? task.visits.at(-1)?.site ?? "") : mainSite(task);
  // An opened browser on a blank tab has no site to name in its line.
  const action = task.label ?? (task.open === true && site === "" ? t`Your browser is open` : undefined);
  return {
    kind: "assistant",
    id: rowOf(task.runId),
    trigger: "message",
    startedAt: at,
    firstEventAt: at,
    steps: [],
    text: "",
    textAt: at,
    textDone: true,
    phase: ended?.outcome === "stopped" ? "stopped" : "done",
    completedAt: ended?.at ?? null,
    workedMs: null,
    browser: {
      session: { id: task.runId, site: { domain: site }, title: taskTitle(task.title, site), url: site },
      at: task.startedAt,
      ...(action === undefined ? {} : { action }),
      log: task.visits.map((visit) => ({ action: `Opened ${visit.site}`, url: visit.site, at: visit.at })),
      ...(ended === undefined ? {} : { closedAt: ended.at }),
      ...(ended?.reason === "unused" ? { closedNote: CLOSED_UNUSED() } : {}),
      ...(ended?.outcome === "failed" ? { failed: true as const } : {}),
      control: task.control === undefined || ended !== undefined ? null : task.control,
      ...(task.handedBack === undefined ? {} : { handedBack: task.handedBack }),
      run: task.runId,
      // an offer (a browser opened for them, not held) waits on no one: the card reads it as at work, with "Open" in its corner
      ...(ended === undefined
        ? { runState: task.state === "waiting" && task.open === true && task.control === undefined ? ("running" as const) : task.state }
        : {}),
      ...(waitingForBrowser(task) || waitingForRoom(task) ? { queued: true as const } : {}),
      ...(task.hostId === undefined ? {} : { hostId: task.hostId }),
      ...(task.place === undefined ? {} : { place: task.place }),
    },
    ...(asks.length === 0 ? {} : { requests: [...asks] }),
  };
}

/** A sign-in card as the row's request: the site from the request alone, and once it is over, how it ended for the receipt. */
function signinRequest({ card, at }: PlacedSignin): { request: SignInRequest; at: number; answer?: RequestAnswer } {
  const request: SignInRequest = {
    kind: "signin",
    // the card's own id, kept while newer requests of the run replace it in place: the row never remounts, and a notification names it
    id: card.cardId,
    ...(card.requestId === card.cardId ? {} : { latest: card.requestId }),
    site: { domain: card.site },
    purpose: signinPurpose(card),
    field: card.field,
    ...(card.link === true ? { link: true as const } : {}),
    live: true,
  };
  const answer = signinAnswer(card, at);
  return { request, at, ...(answer === undefined ? {} : { answer }) };
}

/**
 * A payment as the row's request: one card, written from the request alone (the site, the amount as the box read it, the cards it offers). The
 * person decides on the pay sheet (cards/requests/PaySheet.tsx), where the card, the security code and Pay are together; this row is where the
 * payment stands in the chat: waiting, with the way back to the sheet, then its receipt as the payment ends.
 */
function payRequests({ card, at, picked, offered }: PlacedPay): { request: CardRequest; at: number; answer?: RequestAnswer }[] {
  const cards = offered.flatMap((each) => {
    const view = vaultCardOf(each);
    return view ? [view] : [];
  });
  const request: CardRequest = {
    kind: "card",
    id: card.requestId,
    site: { domain: card.site },
    purpose: t`pay for your order`,
    amount: { display: money(card) },
    cards,
    live: true,
  };
  const answer = payAnswer(card, at, picked);
  return [{ request, at, ...(answer === undefined ? {} : { answer }) }];
}

/**
 * How a payment ended, as its card's receipt reads it, or undefined while it waits on the person or is being made: `done` for paid (naming the
 * card that paid, when known), and `done` with how it ended for the rest (the receipt words each, cards/requests/pay-sheet.ts).
 */
export function payAnswer(card: PayCard, at: number, picked: string | undefined = card.picked): RequestAnswer | undefined {
  switch (card.phase) {
    case "open":
    case "checking":
    case "sent":
    case "approved":
    case "paying":
      return undefined;
    case "paid":
      return { outcome: "done", at, ...(picked === undefined ? {} : { picked: [picked] }) };
    case "declined":
      return { outcome: "declined", at };
    case "taken":
      return { outcome: "yourself", at };
    case "expired":
      return { outcome: "expired", at };
    case "gone":
      return { outcome: "done", at, picked: ["ended"] };
    default:
      // submitted (at a checkout that charges the card later), refused, handed, failed, stopped, ended, or another device's approval taken
      return { outcome: "done", at, picked: [card.phase] };
  }
}

/** What the card says the sign-in is for, completing "Sylo needs it to …": the page it's on when the field's frame is another site's. */
export function signinPurpose(card: Pick<SigninCard, "top">): string {
  return card.top === undefined ? "go on" : t`sign you in on ${{ top: card.top }}`;
}

/** What a filled card picks: a login or seed kept here (and, answered with no tap at Transcendence, said so), a login the person kept, or one typed. */
function pickedOf(card: SigninCard): string {
  if (card.answered === "saved" || card.answered === "seed") return card.byItself === true ? `${card.answered}Auto` : card.answered;
  return card.keep === "kept" ? "new" : "typed";
}

/**
 * How a sign-in ended, as the card's receipt reads it, or undefined while it waits on the person: still open, being sealed or filled, or
 * asking whether to keep a login typed here (after a fill, or a fill that failed).
 */
export function signinAnswer(card: SigninCard, at: number): RequestAnswer | undefined {
  switch (card.phase) {
    case "open":
    case "checking":
    case "filling":
    // not named by the last sync: hidden, and still waiting for all this device knows (rule 596)
    case "gone":
      return undefined;
    case "sent":
      // a "Not now" given and not yet settled is the person's word already: the card reads it, the connection or not, and your Sylo's `declined` confirms
      return card.answered === "declined" ? { outcome: "declined", at } : undefined;
    case "filled":
      // a link's request ends `filled` when the box opened the link: the receipt says it was opened, there being no login or code
      if (card.link === true) return { outcome: "done", at, picked: ["opened"] };
      if (card.keep === "ask" || card.keep === "keeping") return undefined;
      return { outcome: "done", at, picked: [pickedOf(card)] };
    case "taken":
      return { outcome: "yourself", at };
    case "declined":
      return { outcome: "declined", at };
    case "expired":
      return { outcome: "expired", at };
    case "failed":
      // a login typed here is offered to keep first, as after a fill (rule 597)
      if (card.keep === "ask" || card.keep === "keeping") return undefined;
      // the page went before the code went in: the box's `changed` or `not_found`, nothing to say but that
      return { outcome: "done", at, picked: [card.code === "changed" || card.code === "not_found" ? "moved" : "failed"] };
    default:
      // ended, or another device's answer taken
      return { outcome: "done", at, picked: [card.phase] };
  }
}

/**
 * What a hand-over's answer picks when a stop ended it, still waiting or with the browser still held: closed like any answered ask, its card
 * reads as stopped, never as handed back.
 */
export const ENDED_BY_STOP = "stopped";

/** What an opened browser's hand-over picks when the browser closed with it still open: its card reads as closed. */
export const ENDED_BY_CLOSE = "closed";

function answerOf(answer: NonNullable<HandoverAsk["answer"]>): RequestAnswer {
  if (answer.outcome === "closed") return { outcome: "done", at: answer.at, picked: [ENDED_BY_CLOSE] };
  return answer.outcome === "stopped" ? { outcome: "done", at: answer.at, picked: [ENDED_BY_STOP] } : { outcome: answer.outcome, at: answer.at };
}

/** What a hand-over asks: the person's own browser, open for them, or the next step, theirs to take over (the task's question says why). */
function reasonOf(ask: HandoverAsk): string {
  if (ask.open === true) return ask.site ? t`Your browser is open on ${{ site: ask.site }}.` : t`Your browser is open.`;
  return ask.site ? t`Take control for the next step on ${{ site: ask.site }}.` : t`Take control for the next step.`;
}

/** The time a row stands at in the chat, for placing a task's row among them. */
function timeOf(item: ChatItem): number | undefined {
  if (item.kind === "user") return item.at;
  if (item.kind === "assistant") return item.startedAt;
  return undefined;
}

/**
 * `items` with each task's row after the last row from before the task started, ahead of a reply still in waiting at the end; `items`
 * itself when there are none.
 */
export function withBrowserTasks(items: readonly ChatItem[], rows: readonly AssistantItem[]): ChatItem[] {
  if (rows.length === 0) return items as ChatItem[];
  const out = [...items];
  for (const row of rows) {
    let at = out.length;
    while (at > 0) {
      const before = out[at - 1];
      const time = before === undefined ? undefined : timeOf(before);
      const waiting = before?.kind === "assistant" && !before.textDone && !before.text;
      if (!waiting && time !== undefined && time <= row.startedAt) break;
      at -= 1;
    }
    out.splice(at, 0, row);
  }
  return out;
}
