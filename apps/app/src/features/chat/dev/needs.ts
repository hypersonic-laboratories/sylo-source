/**
 * Dev state for the needs dock and the lines over cross-chat messages (/chat?state=needs-dock): a task started in a side chat asks for a sign-in while
 * another waits on a take-over, the main chat holding its question under the task's caption and a note from another chat. No browser is behind it.
 */
import type { Run } from "@sylo/protocol/client/session";
import { BrowserTasks } from "@/core/browser/tasks";
import type { SigninCard } from "@/core/vault/signin-core";
import { useRuns } from "@/features/things/run-link";
import { EMPTY_BOOK, heard } from "@/features/things/runs";

import { NO_SIGNINS, signinPlacer } from "../browser/live/signins";
import { setDevBrowserTasks } from "../browser/live/use-task";
import { setDevNeeds } from "../needs/use-needs";
import { type AssistantItem, type ChatItem, useChat } from "../store";
import type { DevContext, DevStates, LabRoute } from "./types";

const reply = (id: string, text: string, at: number, extra: Partial<AssistantItem> = {}): AssistantItem => ({
  kind: "assistant",
  id,
  serverId: id,
  trigger: "message",
  startedAt: at,
  firstEventAt: at,
  steps: [],
  text,
  textAt: at,
  textDone: true,
  phase: "done",
  completedAt: at,
  workedMs: null,
  ...extra,
});

function needsDock(user: DevContext["user"]) {
  user("Find me a flight to Lisbon and book my table for Friday");
  const now = Date.now();
  const tasks = new BrowserTasks(() => now);
  setDevBrowserTasks(tasks);
  const flights: Run = {
    runId: "run-flights",
    title: "Lisbon flights",
    state: "running",
    startedAt: now - 60_000,
    kind: "browser",
    site: "united.com",
    thread: "side-1",
    emoji: "✈️",
  };
  const table: Run = {
    runId: "run-table",
    title: "Friday table at Lume",
    state: "running",
    startedAt: now - 50_000,
    kind: "browser",
    site: "opentable.com",
    thread: "side-2",
    emoji: "🍽️",
  };
  let book = EMPTY_BOOK;
  for (const run of [flights, table]) {
    book = heard(book, { kind: "run_start", run }, now);
    tasks.heard({ kind: "run_start", run });
  }
  tasks.heard({ kind: "run_update", run: { ...flights, state: "waiting", handover: true, label: "Needs your sign-in" } });
  tasks.heard({ kind: "run_update", run: { ...table, state: "waiting", handover: true, label: "Needs you to take over" } });
  const card: SigninCard = {
    requestId: "req-united",
    cardId: "req-united",
    runId: "run-flights",
    phase: "open",
    field: "password",
    site: "united.com",
    username: true,
    expires: now + 540_000,
    offers: { saved: [], seeds: [], mail: false, form: true },
    where: { kind: "cloud" },
  };
  const placer = signinPlacer(() => now);
  // the table's own hand-over stays a hand-over card; the flights' stands in for its hand-over as the sign-in card
  setDevNeeds({ signins: () => (tasks.tasks.length === 0 ? NO_SIGNINS : placer.place([card], tasks.tasks)) });
  const items: ChatItem[] = [
    ...useChat.getState().items,
    reply("note-1", "from side chat “Trip to Lisbon” [side-1]\nThe window seat is taken on the 9:40; the 11:15 has one.", now - 30_000),
    reply("s-question", "Which account should I use for the flights?", now - 20_000, { runId: "run-flights" }),
  ];
  useChat.setState({ items });
  useRuns.setState({ linked: true, book });
}

export const DEV: DevStates = { "needs-dock": ({ user }) => needsDock(user) };

export const LAB: LabRoute[] = [{ href: "/chat?state=needs-dock", label: "Needs dock · a side chat's sign-in and take-over, a captioned question, a note" }];
