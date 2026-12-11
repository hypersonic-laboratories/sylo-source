/**
 * Dev: a signed-in Today without signing in. `?live=` stands a day of plain facts up and shapes it through the signed-in build's own
 * path (./live-day.ts), so the live page can be seen and filmed headless; nothing here reaches a shipped build (TodayScreen reads it only
 * under `__DEV__`).
 *
 *   ?live=quiet     a new day: nothing needs you, nothing has run, nothing is scheduled (the quiet page)
 *   ?live=busy      an approval waits, a run waits on you, a turn and a run are going, two runs ended, notes kept, a sticker, two routines
 *   ?live=done      nothing needs you or runs; what got done this morning, and the evening routine
 *   ?live=offline   what got done and what waits on you, as this device last heard it (nothing is said to be running)
 *   ?live=loading   the first read on its way
 */

import { t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";
import type { ThingAct } from "@/features/things/shape";
import { HOUR, MINUTE, startOfDay } from "../things/time";
import type { LiveToday, NeedEntry } from "./live";
import { type LiveFacts, liveComingUp, liveDay, needsOf } from "./live-day";

const toChat = () => router.navigate("/chat" as Href);
const answer: ThingAct = { id: "chat", label: "Answer in Chat", hint: "Opens the chat it waits in. Nothing is done until you answer there.", run: toChat };

function facts(kind: string, now: number): LiveFacts {
  const day = startOfDay(now);
  const quiet: LiveFacts = { now, running: [], ended: [], turn: null, routines: [], routinesHeld: false, replies: [], stickers: [] };
  if (kind === "quiet" || kind === "loading") return quiet;
  const ended: LiveFacts["ended"] = [
    { runId: "dev-flights", title: t`Find flights to Lisbon`, thread: null, chat: "Main chat", ending: "done", endedAt: now - 92 * MINUTE },
    { runId: "dev-refund", title: t`Check on the Air Canada refund`, thread: null, chat: "Main chat", ending: "done", endedAt: now - 38 * MINUTE },
  ];
  const routines: LiveFacts["routines"] = [
    { id: "dev-sweep", title: t`Inbox sweep`, when: "Every weekday at noon", next: day + 12 * HOUR, state: "active" },
    { id: "dev-brief", title: t`Evening brief`, when: "Every day at 6:00 PM", next: day + 18 * HOUR, state: "active" },
    { id: "dev-plants", title: t`Water the plants reminder`, when: "Every Saturday at 9:00 AM", next: day + 2 * 24 * HOUR + 9 * HOUR, state: "active" },
  ];
  const replies: LiveFacts["replies"] = [
    {
      id: "dev-m1",
      at: now - 64 * MINUTE,
      thread: null,
      notes: [
        { what: "added", standing: "made", about: "Maya" },
        { what: "added", standing: "made" },
      ],
      pages: [{ change: "made", standing: "made", title: t`Lisbon`, address: "place/lisbon" }],
    },
  ];
  if (kind === "done" || kind === "offline") return { ...quiet, ended, routines: routines.filter((r) => r.id !== "dev-sweep"), replies };
  return {
    ...quiet,
    ended,
    replies,
    routines,
    stickers: [{ id: "first-errand", at: now - 37 * MINUTE, name: "Off you go" }],
    turn: { label: t`Searching the web`, thread: null },
    running: [{ runId: "dev-dinner", title: t`Dinner for four on Friday`, thread: null, chat: "Main chat", label: t`Reading reviews of Casa Lume` }],
  };
}

function needs(kind: string): NeedEntry[] {
  if (kind !== "busy" && kind !== "offline") return [];
  const asks: NeedEntry[] = [
    {
      thing: { id: "dev-approval", title: t`Book TAP 1331 to Lisbon`, state: "needs", line: "$620 round trip · Thu Oct 22 to Sun Oct 25" },
      act: answer,
      open: toChat,
      runId: "dev-trip",
    },
  ];
  const waiting = [
    {
      thing: { id: "dev-trip", title: t`Lisbon trip`, state: "needs" as const, line: "Waiting on your yes for the flight." },
      act: answer,
      open: toChat,
      id: "dev-trip",
    },
    {
      thing: { id: "dev-dentist", title: t`Move the dentist`, state: "needs" as const, line: "Which morning works next week: Tuesday or Thursday?" },
      act: answer,
      open: toChat,
      id: "dev-dentist",
    },
  ];
  return needsOf(asks, waiting);
}

/** The dev state's Today, or null when `?live=` asks for none. */
export function devLiveToday(kind: string | undefined, now: number): LiveToday | null {
  if (!kind) return null;
  const f = facts(kind, now);
  return {
    day: liveDay(f),
    ahead: liveComingUp(f),
    needs: needs(kind),
    answering: f.turn !== null,
    loading: kind === "loading",
    unavailable: kind === "offline" ? "Offline. This is how things last stood." : null,
  };
}
