/**
 * A signed-in build's Today: the facts the day is made of, gathered from where the app already keeps them, then shaped by
 * ./live-day.ts. Nothing here is a sample, and nothing reaches past the sources each part comes from:
 *
 *   Needs you   the approval cards waiting on you, the confirm cards, the routine cards to sign (the chat's own), and the background
 *               runs waiting on you (Things' live source, with its one act: open its chat)
 *   Now         the conversation's turn while one runs (the chat's steps), and the runs still going (the run book)
 *   Later       each routine's next time today (the routines core)
 *   Earlier     runs that ended today, notes kept and pages written in a reply today (the receipts under replies), stickers earned today
 *
 *   const today = useLiveToday(now);   // null in the sample-data build, which draws its sample day (TodayScreen)
 *
 * Every press goes where its card or row already leads: an approval, a confirm or a routine card to the chat it waits in (the yes is
 * said there, never here), a run to its page in Things, a note to Mepedia, a routine to Tasks' Routines.
 */

import { t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";
import { useMemo, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import { MOCK } from "@/api";
import type { ChatSnapshot } from "@/core/chat/store";
import { useRoutines } from "@/core/routines/use-routines";
import { wordsFor } from "@/core/stickers/words";
import { useApprovalsChat } from "@/features/chat/approval/source";
import { confirmAsk } from "@/features/chat/confirm/words";
import { subjectHref } from "@/features/chat/noted/subjects";
import { type AssistantItem, useChat } from "@/features/chat/store";
import { livePageId } from "@/features/mepedia/noted/live-link";
import { askedRoutines, cardFace, routineHref } from "@/features/routines/model";
import { useRoutineCardsSource } from "@/features/routines/source";
import { openChat } from "@/features/sidechats/parts";
import { useSideChats } from "@/features/sidechats/store";
import { threadTitle } from "@/features/sidechats/title";
import { useStickers } from "@/features/stickers/source";
import { openYourSylo } from "@/features/sylo/open";
import { useApprovalsList } from "@/features/sylo/useApprovalsList";
import { useLiveThings } from "@/features/things/live";
import { chatOf } from "@/features/things/live-model";
import { useRuns } from "@/features/things/run-link";
import type { ThingAct } from "@/features/things/shape";
import type { Thing } from "@/features/things/types";
import { useSession } from "@/session/session";
import { useAgentName } from "@/state/onboarding";
import type { AgendaItem } from "./agenda";
import type { Day } from "./day";
import { type LiveFacts, liveComingUp, liveDay, type MomentOpen, needsOf } from "./live-day";

/** One card in Needs you: the thing it shows (Things' NeedsCard draws it) and its one act. */
export type NeedEntry = { readonly thing: Thing; readonly act: ThingAct | null; readonly open: () => void; readonly runId?: string };

/** What a signed-in Today draws. */
export type LiveToday = {
  readonly day: Day;
  readonly ahead: { day: number; items: AgendaItem[] }[];
  readonly needs: readonly NeedEntry[];
  /** The conversation's turn is running. */
  readonly answering: boolean;
  /** The first read is on its way: the day's bones show. */
  readonly loading: boolean;
  /** Why what's shown may not be how things stand now, in words; null while it is. */
  readonly unavailable: string | null;
};

/** Where a moment on the day leads. */
export function openMoment(open: MomentOpen): void {
  switch (open.to) {
    case "thing":
      router.navigate(`/things/${open.id}` as Href);
      return;
    case "chat":
      openChat(open.thread);
      return;
    case "page":
      if (open.address === "person/you") router.navigate("/mepedia/you" as Href);
      else if (open.title !== undefined) router.navigate(subjectHref(open.title, livePageId) as Href);
      else router.navigate("/mepedia" as Href);
      return;
    case "mepedia":
      router.navigate("/mepedia" as Href);
      return;
    case "routine":
      router.navigate(routineHref(open.id));
      return;
    case "sylo":
      openYourSylo({ section: open.section, ...(open.sticker ? { sticker: open.sticker } : null) });
  }
}

/** What a press on a moment does, for a screen reader. */
export function momentHint(open: MomentOpen): string {
  switch (open.to) {
    case "thing":
      return t`Opens it in Tasks`;
    case "chat":
      return t`Opens Chat`;
    case "page":
    case "mepedia":
      return t`Opens it in Mepedia`;
    case "routine":
      return t`Opens the routine`;
    case "sylo":
      return t`Opens your stickers`;
  }
}

/** The act every card that asks offers: the chat it waits in, where it is answered. */
function answerIn(run: () => void): ThingAct {
  return { id: "chat", label: t`Answer in Chat`, hint: t`Opens the chat it waits in. Nothing is done until you answer there.`, run };
}

/** A card that asks, as the Needs you card draws it. */
function askThing(id: string, title: string, line: string | undefined): Thing {
  return { id, title, state: "needs", ...(line ? { line } : null) };
}

const NO_STORE = (): (() => void) => () => undefined;

/** The conversation's turn, as one string the screen re-renders on: its chat, then what it's doing; "" while none runs. */
function turnKey(s: Pick<ChatSnapshot, "isReplying" | "steps" | "items">): string {
  if (!s.isReplying) return "";
  const running = [...s.steps].reverse().find((step) => step.state === "running");
  const writing = s.items.find((it) => it.kind === "sylo" && it.isStreaming);
  const label = writing ? t`Writing a reply` : (running?.label ?? t`Thinking it over`);
  const thread = (writing?.kind === "sylo" ? writing.thread : running?.thread) ?? "";
  return `${thread}\u0000${label}`;
}

/** The open confirm cards' ids, as one string the screen re-renders on. */
function confirmKey(cards: ReadonlyMap<string, { readonly state: string }> | undefined): string {
  return cards ? [...cards.values()].filter((c) => c.state === "open").length + [...cards.keys()].join(",") : "";
}

function keptOrWrote(it: { kind: string }): boolean {
  if (it.kind !== "assistant") return false;
  const turn = it as AssistantItem;
  return !!turn.noted?.length || !!turn.paged?.length;
}

/** The replies on this device that kept notes or wrote pages, with when they finished. */
function repliesOf(items: readonly { kind: string }[]): LiveFacts["replies"] {
  return items.flatMap((it) => {
    if (!keptOrWrote(it)) return [];
    const turn = it as AssistantItem;
    return [
      {
        id: turn.id,
        at: turn.completedAt ?? turn.startedAt,
        thread: null,
        notes: (turn.noted ?? []).map((n) => ({ what: n.what, standing: n.standing, ...(n.about?.[0] ? { about: n.about[0].name } : null) })),
        pages: (turn.paged ?? []).map((p) => ({ change: p.change, standing: p.standing, title: p.title, address: p.address })),
      },
    ];
  });
}

function useSignedInToday(now: number): LiveToday {
  const name = useAgentName();
  const chat = useApprovalsChat();
  const core = useSession((s) => s.routines);
  const things = useLiveThings();
  const book = useRuns((s) => s.book);
  const threads = useSideChats((s) => s.threads);
  const approvals = useApprovalsList(now);
  const routineCards = useRoutineCardsSource();
  const routines = useRoutines(chat, core);
  // the replies that kept notes or wrote pages, not every row: the screen behind the chat stays still while a reply streams (a row that
  // doesn't change keeps its object, ../chat/thread-map.ts shareItems)
  const replied = useChat(useShallow((s) => s.items.filter(keptOrWrote)));
  const stickers = useStickers();
  const turn = useSyncExternalStore(chat?.subscribe ?? NO_STORE, () => (chat ? turnKey(chat.getSnapshot()) : ""));
  const confirms = useSyncExternalStore(chat?.subscribe ?? NO_STORE, () => confirmKey(chat?.confirmCards));

  return useMemo((): LiveToday => {
    const chats = new Map(threads.map((t) => [t.id, threadTitle(t.title)]));
    const named = (run: { runId: string; title: string; thread: string | null; label?: string }) => ({
      runId: run.runId,
      title: run.title,
      thread: run.thread,
      chat: chatOf(run.thread, chats).name,
      ...(run.label === undefined ? null : { label: run.label }),
    });
    const [turnThread, turnLabel] = turn ? turn.split("\u0000") : [];
    const facts: LiveFacts = {
      now,
      running: book.going.filter((r) => r.state === "running").map(named),
      ended: book.ended.map((r) => ({ ...named(r), ending: r.ending, endedAt: r.endedAt })),
      turn: turnLabel ? { label: turnLabel, thread: turnThread || null } : null,
      // the email brief has its own place in Routines; Today lists the routines the person asked for
      routines: askedRoutines(routines.routines).map((r) => ({
        id: r.id,
        ...(r.title === undefined ? null : { title: r.title }),
        when: r.words.when,
        ...(r.next === undefined ? null : { next: r.next }),
        state: r.state,
        isRemoving: r.isRemoving,
      })),
      routinesHeld: routines.pausedSince !== undefined,
      replies: repliesOf(replied),
      stickers: stickers.earned.map((s) => ({ id: s.id, at: s.at, name: wordsFor(s.id, "earned").name })),
    };

    // the cards that ask, each answered in its chat (an approval's run, so the run waiting on it shows once)
    const runOf = new Map((chat?.getSnapshot().approvals ?? []).flatMap((a) => (a.runId ? [[a.cardId, a.runId] as const] : [])));
    const asks: NeedEntry[] = [
      ...approvals.waiting.map((row) => {
        const open = row.open ?? (() => router.navigate("/chat" as Href));
        const runId = runOf.get(row.id);
        return { thing: askThing(`approval-${row.id}`, row.title, row.line?.replace(/\n/g, " · ")), act: answerIn(open), open, ...(runId ? { runId } : null) };
      }),
      ...[...(chat?.confirmCards.values() ?? [])]
        .filter((card) => card.state === "open")
        .map((card) => {
          const open = () => openChat(card.thread ?? null);
          const title = confirmAsk({ card, changed: false, past: false, name, now, onAllow: () => {}, onNotNow: () => {} }).title;
          return { thing: askThing(`confirm-${card.cardId}`, title, undefined), act: answerIn(open), open, ...(card.runId ? { runId: card.runId } : null) };
        }),
      ...(routineCards.canAnswer ? routineCards.cards : []).map((card) => {
        const face = cardFace(card, name, true);
        const open = () => router.navigate("/chat" as Href);
        return { thing: askThing(`routine-${card.cardId}`, face.title, face.changed ?? face.when), act: answerIn(open), open };
      }),
    ];
    const waiting: NeedEntry[] = things.things
      .filter((t) => t.state === "needs")
      .map((t) => ({ thing: t, act: things.answer(t), open: () => router.navigate(`/things/${t.id}` as Href), runId: t.id }));
    // a run waiting on its own card is that card (`needsOf` reads the run's id off each)
    const needs = needsOf(
      asks,
      waiting.map((w) => ({ ...w, id: w.thing.id })),
    );

    return {
      day: liveDay(facts),
      ahead: liveComingUp(facts),
      needs,
      answering: facts.turn !== null,
      loading: things.loading,
      unavailable: things.unavailable,
    };
    // `confirms` stands for the chat's confirm cards, read off the chat when they change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now, name, chat, threads, book, turn, routines.routines, routines.pausedSince, replied, stickers, approvals, routineCards, things, confirms]);
}

/** A signed-in build's Today; null in the sample-data build, which draws its sample day. */
export const useLiveToday: (now: number) => LiveToday | null = MOCK ? () => null : useSignedInToday;
