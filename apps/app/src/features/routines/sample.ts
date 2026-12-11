/**
 * Routines for the sample-data build (EXPO_PUBLIC_SYLO_MOCK=1) and its dev states. Nothing here is reachable from a signed-in build
 * (./source.ts picks by `MOCK`, which is never true in a shipped app).
 *
 * - Tasks' Routines section lists the two that come with Sylo unless a dev state asks for others (below), through the same view the signed-in list draws.
 * - Dev states stand in for the routines core with the shapes its hooks give, so the designed card and list are seen in every state a
 *   signed-in person can meet, through the very functions that shape the real ones (./model.ts):
 *
 *   /chat?routine=first|again|change|resign|resign-budget|zone|two|watch|untitled|friday|allow|allowing|longest|unreadable|fails|refused|slow|expires|withdrawn|changed|stale|unavailable
 *       (&title=… names the routine, to see a title in another language)
 *       a routine card above the composer: the first one (who holds its keys), a later one, a change, one in another zone, a routine that only asks to be signed again (resign: its permission ends soon; resign-budget: it was not able to run), two waiting,
 *       a watch that reads nothing but what it looks up (its title heads it), one with no title, the longest a card can be (the first one,
 *       in another zone, two times, all five reads, both allowances, an 80-character title, the most the protocol carries),
 *       one this device can't sign, one your Sylo refuses, an answer that stays on its way, one that expires or is withdrawn after a few
 *       seconds, one that may send email and comment on GitHub without asking (and while those are read, and when they can't be),
 *       one your Sylo sends again changed after a few seconds (none of its words, "Not now" alone), one that reads otherwise by
 *       the time its Sign is pressed (nothing is signed, and it says so), and a device that can't sign routines
 *   /things?routines=listed|empty|unlisted|unavailable|held|slow
 *       Tasks' Routines section with signed routines in every state (on, paused, stopping, waiting on a renewal or a deposit, another zone,
 *       untitled), none yet, not listed on this connection, no routines core, the account-wide pause, and a connection where nothing lands
 *   /things?routines=defaults|paused|deleting|mine|moved
 *       the two that come with Sylo and nothing else (as a new person has), the same with Heads-up paused, or being deleted, or with the
 *       person's own among them, or (moved) with the Morning plan moved to nine o'clock from another device 25 s after the list is up; /routine/<id>?routines=… is the page each opens (sample-routine-plan, sample-routine-headsup, …)
 */

import { MAX_ROUTINE_TITLE, type Schedule } from "@sylo/protocol/client/frames";
import type { RoutineAllowance } from "@sylo/protocol/client/routine-allow";
import { useGlobalSearchParams } from "expo-router";
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import type { RoutineReceipt } from "@/core/chat/store";
import type { RunNowOutcome } from "@/core/routines/routines-core";
import type { EditOutcome, RoutineCardShown, RoutineEdit, RoutineShown, RoutinesState, RunNowView } from "@/core/routines/use-routines";

import { allowanceLines, deviceZone, routineWords } from "@/core/routines/words";

import { NO_FACTS, type RoutineFacts } from "./facts";
import { type RoutineCardsSource, type RoutinesSource, useRoutinesFrom } from "./live";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** How long a sample answer takes to land. */
const LANDS_MS = 900;
/** How long after the `moved` dev state is listed before "another device" moves the Morning plan (ms): time to open its page and type. */
const STALE_AFTER_MS = 25_000;

/** What a sample routine may do without asking: email Ana once a run, and comment on one GitHub repository's issues. */
const SAMPLE_ALLOWANCES: readonly RoutineAllowance[] = [
  { command: "mail send", kind: "send", connection: "sample-gmail", to: ["ana@example.com"], perRun: 1, perDay: 1 },
  { command: "app act", kind: "app", connection: "sample-github", tool: "github.comment", fields: [{ name: "repo", value: "garden" }], perRun: 2, perDay: 4 },
];

/** A zone that isn't this device's, for the card and the row that say so. */
function otherZone(here: string | undefined): string {
  return here === "America/New_York" ? "Asia/Tokyo" : "America/New_York";
}

function card(id: string, extra: Partial<RoutineCardShown> = {}, zone?: string): RoutineCardShown {
  const here = deviceZone();
  return {
    cardId: id,
    words: routineWords({ tz: zone ?? here ?? "UTC", at: [420], days: [1, 2, 3, 4, 5] }, ["core", "connectors"], here),
    title: "Weekday morning brief",
    isChange: false,
    expires: Date.now() + 20 * HOUR,
    answer: { kind: "none" },
    isSigning: false,
    isFirst: false,
    reading: `sample-reading-${id}`,
    isChanged: false,
    ...extra,
  };
}

function cardsFor(fixture: string, title?: string): RoutineCardShown[] {
  const cards = cardsOf(fixture, deviceZone());
  // what the protocol would carry: at most 80 code points
  const named = title === undefined || title === "" ? undefined : Array.from(title).slice(0, MAX_ROUTINE_TITLE).join("");
  return named === undefined ? cards : cards.map((each) => ({ ...each, title: named }));
}

function cardsOf(fixture: string, here: string | undefined): RoutineCardShown[] {
  switch (fixture) {
    case "first":
      return [card("sample-card-1", { isFirst: true })];
    case "change":
      return [card("sample-card-1", { isChange: true })];
    case "resign":
      return [card("sample-card-1", { isChange: true, title: "Daily heads-up", resign: { why: "ends", ends: Date.now() + 9 * 24 * HOUR } })];
    case "resign-budget":
      return [card("sample-card-1", { isChange: true, title: "Daily heads-up", resign: { why: "budget" } })];
    case "zone":
      return [card("sample-card-1", {}, otherZone(here))];
    case "allow":
      return [card("sample-card-1", { allow: allowanceLines(SAMPLE_ALLOWANCES, (connection) => (connection === "sample-gmail" ? "Work email" : undefined)) })];
    case "allowing":
      return [card("sample-card-1", { allow: "reading" })];
    case "unreadable":
      return [card("sample-card-1", { allow: "unreadable" })];
    case "watch":
      return [
        card("sample-card-1", {
          title: "iPhone below ¥100,000",
          words: routineWords({ tz: here ?? "UTC", at: [540, 1080] }, ["core"], here),
        }),
      ];
    case "untitled":
      return [card("sample-card-1", { title: undefined })];
    case "friday":
      // a weekly routine (owner-asks-8: the card read Every day for an every-Friday ask): its day is on the card
      return [
        card("sample-card-1", {
          title: "Friday round-up of your week",
          words: routineWords({ tz: here ?? "UTC", at: [1020], days: [5] }, ["core", "connectors"], here),
        }),
      ];
    case "longest":
      return [
        card(
          "sample-card-1",
          {
            isFirst: true,
            title: "Tell me when the Bose QuietComfort Ultra headphones drop below $250 at big stores",
            words: routineWords({ tz: otherZone(here), at: [540, 1080] }, ["core", "conversation", "connectors", "files", "profile"], here),
            allow: allowanceLines(SAMPLE_ALLOWANCES, (connection) => (connection === "sample-gmail" ? "Work email" : undefined)),
          },
          otherZone(here),
        ),
      ];
    case "two":
      return [
        card("sample-card-1"),
        card("sample-card-2", {
          words: routineWords({ tz: here ?? "UTC", at: [540, 1020] }, ["core", "conversation", "connectors", "files", "profile"], here),
        }),
      ];
    default:
      return [card("sample-card-1")];
  }
}

type SampleCards = {
  fixture: string | null;
  /** The fixture and title last loaded, so a change of either loads again. */
  key: string | null;
  cards: RoutineCardShown[];
  receipts: RoutineReceipt[];
  load: (fixture: string | undefined, title?: string) => void;
  sign: (cardId: string, reading: string | undefined) => void;
  decline: (cardId: string) => void;
};

const useSampleCardStore = create<SampleCards>()((set, get) => {
  const change = (cardId: string, to: Partial<RoutineCardShown>) =>
    set((s) => ({ cards: s.cards.map((each) => (each.cardId === cardId ? { ...each, ...to } : each)) }));
  const settle = (cardId: string, state: RoutineReceipt["state"]) =>
    set((s) =>
      s.cards.some((each) => each.cardId === cardId)
        ? { cards: s.cards.filter((each) => each.cardId !== cardId), receipts: [...s.receipts, { cardId, state }].slice(-3) }
        : s,
    );
  return {
    fixture: null,
    key: null,
    cards: [],
    receipts: [],
    load: (fixture, title) => {
      const key = fixture === undefined ? null : `${fixture}|${title ?? ""}`;
      if (key === get().key) return;
      set({ fixture: fixture ?? null, key, cards: fixture ? cardsFor(fixture, title) : [], receipts: [] });
      if (fixture === "expires") setTimeout(() => settle("sample-card-1", "expired"), 5000);
      if (fixture === "withdrawn") setTimeout(() => settle("sample-card-1", "closed"), 5000);
      // your Sylo sends the card again changed: the routines core keeps none of it to show, and names no reading for it
      if (fixture === "changed") setTimeout(() => change("sample-card-1", { isChanged: true, reading: undefined, failure: undefined }), 5000);
    },
    sign: (cardId, reading) => {
      const { fixture } = get();
      const shown = get().cards.find((each) => each.cardId === cardId);
      // as the routines core does: only the card the press was given to is signed
      const isStale = fixture === "stale" && shown?.failure !== "card_changed";
      if (isStale || shown === undefined || shown.isChanged || shown.reading !== reading) {
        return change(cardId, { failure: "card_changed" });
      }
      change(cardId, { isSigning: true, failure: undefined });
      setTimeout(() => {
        if (fixture === "fails") return change(cardId, { isSigning: false, failure: "no_current_epoch" });
        change(cardId, { isSigning: false, answer: { kind: "sending", decision: "sign" } });
        if (fixture === "slow") return;
        setTimeout(() => {
          if (fixture === "refused") return change(cardId, { answer: { kind: "refused", code: "expired" } });
          settle(cardId, "signed");
        }, LANDS_MS);
      }, LANDS_MS);
    },
    decline: (cardId) => {
      change(cardId, { answer: { kind: "sending", decision: "decline" }, failure: undefined });
      if (get().fixture !== "slow") setTimeout(() => settle(cardId, "declined"), LANDS_MS);
    },
  };
});

/** The sample build's routine cards: none, unless a dev state asks for one (`/chat?routine=`). */
export function useSampleCards(): RoutineCardsSource {
  const { routine, title } = useGlobalSearchParams<{ routine?: string; title?: string }>();
  const load = useSampleCardStore((s) => s.load);
  useEffect(() => load(routine, title), [load, routine, title]);
  const cards = useSampleCardStore((s) => s.cards);
  const receipts = useSampleCardStore((s) => s.receipts);
  const sign = useSampleCardStore((s) => s.sign);
  const decline = useSampleCardStore((s) => s.decline);
  return { cards, receipts, canAnswer: routine !== "unavailable", sign, decline };
}

function listed(id: string, title: string | undefined, schedule: Schedule, extra: Partial<RoutineShown> = {}): RoutineShown {
  return {
    id,
    ...(title === undefined ? {} : { title }),
    words: routineWords(schedule, ["core", "connectors"], deviceZone()),
    schedule,
    root: `sample-root-${id}`,
    canEdit: true,
    state: "active",
    isRemoving: false,
    ...extra,
  };
}

/** What the two that come with Sylo say they do (packages/loop/src/routine-defaults.ts has the words a real one is signed with). */
const PLAN_WORDS =
  "Each morning, lay out my day: my calendar, what's due, anything in my mail that needs me, and the weather where I am, in my units. On Mondays, the week too.";
const HEADS_UP_WORDS =
  "Look at what's new in my mail and calendar since you last told me something. Tell me only when something needs me, with what you'd suggest. Otherwise say nothing.";

function routinesFor(now: number, withDefaults = false): RoutineShown[] {
  const here = deviceZone() ?? "UTC";
  /** The next time, after `now`, that it is `minutes` past midnight on one of `days` (Monday 1 to Sunday 7; every day without them). */
  const at = (minutes: number, days?: readonly number[]) => {
    for (let ahead = 0; ahead < 8; ahead++) {
      const day = new Date(now + ahead * DAY);
      day.setHours(0, minutes, 0, 0);
      if (day.getTime() > now && (days === undefined || days.includes(day.getDay() === 0 ? 7 : day.getDay()))) return day.getTime();
    }
    return now + DAY;
  };
  return [
    listed(
      "sample-routine-brief",
      "Morning brief",
      { tz: here, at: [420], days: [1, 2, 3, 4, 5] },
      { next: at(420, [1, 2, 3, 4, 5]), instructions: "Tell me what's on my calendar today and anything due." },
    ),
    listed("sample-routine-inbox", "Inbox sweep", { tz: here, at: [540, 1020] }, { state: "paused" }),
    // its times are another zone's, so its next time here is no round hour
    listed("sample-routine-weekend", "Weekend plan", { tz: otherZone(here), at: [600], days: [6, 7] }, { next: at(970, [6, 7]) }),
    listed("sample-routine-untitled", undefined, { tz: here, at: [480] }, { next: at(480), needs: "renewal" }),
    listed("sample-routine-bills", "Bills check", { tz: here, at: [480], days: [1] }, { next: at(480, [1]), needs: "deposit" }),
    listed("sample-routine-digest", "Evening digest", { tz: here, at: [1140] }, { state: "stopping" }),
    // the two that come with Sylo are ordinary rows
    ...(withDefaults
      ? [
          listed("sample-routine-plan", "Morning plan", { tz: here, at: [450] }, { next: at(450), isDefault: true, instructions: PLAN_WORDS }),
          listed(
            "sample-routine-headsup",
            "Heads-up",
            { tz: here, at: [600, 720, 840, 960, 1080, 1200] },
            { next: at(600), isDefault: true, instructions: HEADS_UP_WORDS },
          ),
        ]
      : []),
  ];
}

type SampleList = {
  fixture: string | null;
  routines: RoutineShown[];
  load: (fixture: string | undefined, now: number) => void;
  pause: (id: string, paused: boolean) => void;
  remove: (id: string) => void;
  edit: (id: string, change: RoutineEdit) => Promise<EditOutcome>;
  /** Run now, as your Sylo would answer it: asked, then running, then ended with something said. */
  runNow: (id: string) => Promise<RunNowOutcome>;
  /** Another device moves the routine to nine o'clock, as your Sylo would list it: a new root and a new time. */
  moveElsewhere: (id: string) => void;
};

/**
 * Where Run now stands on Heads-up in each dev state (`/things?routines=run-asking`, and the rest): every line the page can say, held, so each can be looked at.
 * A press in any of them runs it again from the start.
 */
const RUN_FIXTURES: Readonly<Record<string, RunNowView>> = Object.freeze({
  "run-asking": { state: "asking" },
  "run-running": { state: "running" },
  "run-done": { state: "ended", ended: "done", said: true },
  "run-nothing": { state: "ended", ended: "done", said: false },
  "run-failed": { state: "ended", ended: "failed", said: false },
  "run-already": { state: "refused", code: "running" },
  "run-limit": { state: "refused", code: "unavailable" },
  "run-offline": { state: "offline" },
});

/** The routines a dev state lists: `defaults` the two that come with Sylo and nothing else (as a new person has), `paused` and `deleting` the same with Heads-up in that state, `mine` and `listed` with the person's own among them. */
function fixtureRoutines(fixture: string | undefined, now: number): RoutineShown[] {
  switch (fixture) {
    case "defaults":
    case "moved":
      return routinesFor(now, true).filter((each) => each.isDefault === true);
    case "paused":
      return routinesFor(now, true)
        .filter((each) => each.isDefault === true)
        .map((each) => (each.id === "sample-routine-headsup" ? { ...each, state: "paused" as const } : each));
    case "deleting":
      return routinesFor(now, true)
        .filter((each) => each.isDefault === true)
        .map((each) => (each.id === "sample-routine-headsup" ? { ...each, isRemoving: true } : each));
    case "mine":
      return routinesFor(now, true);
    case "run-asking":
    case "run-running":
    case "run-done":
    case "run-nothing":
    case "run-failed":
    case "run-already":
    case "run-limit":
    case "run-offline":
      return routinesFor(now, true)
        .filter((each) => each.isDefault === true)
        .map((each) => (each.id === "sample-routine-headsup" ? { ...each, run: RUN_FIXTURES[fixture ?? ""] as RunNowView } : each));
    case "listed":
    case "held":
    case "slow":
      return routinesFor(now);
    default:
      return [];
  }
}

const useSampleListStore = create<SampleList>()((set, get) => {
  const change = (id: string, to: (each: RoutineShown) => RoutineShown) =>
    set((s) => ({ routines: s.routines.map((each) => (each.id === id ? to(each) : each)) }));
  return {
    fixture: null,
    routines: [],
    load: (fixture, now) => {
      if ((fixture ?? null) === get().fixture) return;
      set({ fixture: fixture ?? null, routines: fixtureRoutines(fixture, now) });
    },
    pause: (id, paused) => {
      change(id, (each) => ({ ...each, pausing: paused }));
      if (get().fixture === "slow") return;
      setTimeout(() => change(id, ({ pausing: _landed, ...each }) => ({ ...each, state: paused ? "paused" : "active" })), LANDS_MS);
    },
    remove: (id) => {
      change(id, (each) => ({ ...each, isRemoving: true }));
      setTimeout(() => {
        if (get().fixture === "slow") return change(id, (each) => ({ ...each, isRemoving: false }));
        set((s) => ({ routines: s.routines.filter((each) => each.id !== id) }));
      }, LANDS_MS);
    },
    runNow: (id) =>
      new Promise((resolve) => {
        const run = (view: RunNowView | undefined) => change(id, ({ run: _was, ...each }) => ({ ...each, ...(view === undefined ? {} : { run: view }) }));
        run({ state: "asking" });
        setTimeout(() => {
          run({ state: "running" });
          resolve({ outcome: "started" });
          setTimeout(() => run({ state: "ended", ended: "done", said: true }), 3 * LANDS_MS);
        }, LANDS_MS);
      }),
    moveElsewhere: (id) =>
      change(id, (each) => ({
        ...each,
        root: `${each.root}-moved`,
        // 7:30 became 9:00
        ...(each.next === undefined ? {} : { next: each.next + 90 * 60_000 }),
        schedule: { ...each.schedule, at: [540] },
        words: routineWords({ ...each.schedule, at: [540] }, ["core", "connectors"], deviceZone()),
      })),
    edit: (id, edit) =>
      new Promise((resolve) =>
        setTimeout(() => {
          // a page that started from another root than the routine has now is out of date (client protocol, rule 992)
          if (get().routines.find((each) => each.id === id)?.root !== edit.replaces) return resolve({ outcome: "refused", code: "stale" });
          change(id, (each) => ({
            ...each,
            ...(edit.title === undefined ? {} : { title: edit.title }),
            ...(edit.instructions === undefined ? {} : { instructions: edit.instructions }),
            ...(edit.schedule === undefined ? {} : { schedule: edit.schedule, words: routineWords(edit.schedule, ["core", "connectors"], deviceZone()) }),
          }));
          resolve({ outcome: "done" });
        }, LANDS_MS),
      ),
  };
});

/** The sample build's Routines: the two that come with Sylo, or a dev state shaped as the routines core gives it (`/things?routines=`). */
export function useSampleRoutines(now: number, name: string): RoutinesSource {
  // with none asked for, the sample build lists what a new person has: the two that come with Sylo
  const { routines: asked } = useGlobalSearchParams<{ routines?: string }>();
  const fixture = asked ?? "defaults";
  const load = useSampleListStore((s) => s.load);
  useEffect(() => load(fixture, now), [load, fixture, now]);
  const rows = useSampleListStore((s) => s.routines);
  const pause = useSampleListStore((s) => s.pause);
  const remove = useSampleListStore((s) => s.remove);
  const edit = useSampleListStore((s) => s.edit);
  const runNow = useSampleListStore((s) => s.runNow);
  const moveElsewhere = useSampleListStore((s) => s.moveElsewhere);
  // the `moved` state: the Morning plan moves to nine o'clock from "another device" a few seconds after the list is up, so a page opened on it is out of date
  useEffect(() => {
    if (fixture !== "moved") return;
    const timer = setTimeout(() => moveElsewhere("sample-routine-plan"), STALE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [fixture, moveElsewhere]);
  const state: RoutinesState = {
    isListed: fixture !== "unlisted",
    routines: rows,
    ...(fixture === "held" ? { pausedSince: now - 3 * DAY - 5 * HOUR } : {}),
    pause: (id) => pause(id, true),
    resume: (id) => pause(id, false),
    remove,
    edit,
    runNow,
  };
  const shaped = useRoutinesFrom(state, fixture !== "unavailable", now, name);
  return shaped;
}

/** The latest `minutes` past midnight that has passed, `back` days before it. */
function ranAt(minutes: number, back: number): number {
  const day = new Date();
  day.setHours(0, minutes, 0, 0);
  const at = day.getTime() > Date.now() ? day.getTime() - DAY : day.getTime();
  return at - back * DAY;
}

function run(id: string, at: number, opened: string | undefined): RoutineFacts["runs"][number] {
  return { id, at, ...(opened === undefined ? {} : { opened }) };
}

/** Made up for the sample build: the routine that came with Sylo has run and was signed on this device; a person's own was signed on a phone. */
function sampleFacts(routine: string): RoutineFacts {
  switch (routine) {
    case "sample-routine-brief":
      return {
        runs: [
          run("b1", ranAt(420, 0), "your memory, your connected accounts and your conversation"),
          run("b2", ranAt(420, 1), "your memory, your connected accounts and your conversation"),
          run("b3", ranAt(420, 2), "your memory and your connected accounts"),
        ],
        signed: { at: Date.now() - 6 * DAY, device: "your iPhone" },
      };
    case "sample-routine-plan":
      return {
        runs: [run("p1", ranAt(450, 0), "your memory and your connected accounts"), run("p2", ranAt(450, 1), "your memory and your connected accounts")],
        signed: { at: Date.now() - 12 * DAY, device: "this device" },
      };
    case "sample-routine-headsup":
      return { runs: [run("h1", Date.now() - 2 * HOUR, "your connected accounts")], signed: { at: Date.now() - 12 * DAY, device: "this device" } };
    default:
      return { ...NO_FACTS, signed: { at: Date.now() - 3 * DAY, device: "your Android phone" } };
  }
}

/** The sample build's runs and signature for a routine's page. */
export function useSampleFacts(routine: string, ranNow?: number): RoutineFacts {
  return useMemo(() => ({ ...sampleFacts(routine), ...(ranNow === undefined ? {} : { ranNow }) }), [routine, ranNow]);
}
