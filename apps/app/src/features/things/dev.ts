/**
 * Things' dev states and scripts (headless verification; the lab's routes are in ./devRoutes.ts). Dev builds only: every entry returns
 * at once outside `__DEV__`. They play on the sample-data build's samples (./store.ts), which is all a dev state can show without a
 * session, so the designed screens themselves never touch a sample store.
 *
 *   /things?state=default|needs|idle|many|hundreds|done|empty|origins · ?autoplay=1|loop|answer|read · ?open=<id> · ?at=9:41 (ThingsScreen's header lists them)
 *   /things/<id>?state=needs|done · ?autoplay=1|read (ThingDetail's)
 */
import { type Href, router } from "expo-router";

import { haptic } from "@/design";

import { openInChat } from "./handoff";
import type { ThingsDevSet } from "./mock";
import { REMINDER_SETS } from "./reminder-mock";
import { useReminders } from "./reminder-store";
import { closeSample } from "./sample";
import { useThings } from "./store";
import type { MockFacts } from "./todo-mock";
import { useTodos } from "./todo-store";

const LIST_SETS: readonly ThingsDevSet[] = ["default", "needs", "idle", "many", "hundreds", "done", "empty", "origins"];
const PAGE_SETS: readonly ThingsDevSet[] = ["default", "needs", "idle", "many", "done"];

type ListParams = { state?: string; autoplay?: string; y?: string; at?: string; slow?: string; delay?: string; open?: string };

/** The list's dev states and scripts, from the launch route. `landed` ends a pretend first read. Returns what to undo, if anything. */
export function runThingsDev(params: ListParams, pathname: string, landed: () => void): (() => void) | undefined {
  if (!__DEV__) return;
  const slow = Number(params.slow);
  const set = LIST_SETS.find((s) => s === params.state);
  if (set || params.at) useThings.getState().load(set ?? "default");
  if (params.autoplay === "read") {
    const t = setTimeout(landed, Number(params.delay) || 2600);
    return () => clearTimeout(t);
  }
  // `?open=<id>`: push that thing's page the way a tap does (its real back button, bar and edge)
  if (params.open) {
    const q = [params.at && `at=${params.at}`, params.y && `y=${params.y}`].filter(Boolean).join("&");
    const t = setTimeout(() => router.push(`${pathname.replace(/\/$/, "")}/${params.open}${q ? `?${q}` : ""}` as Href), 900);
    return () => clearTimeout(t);
  }
  // `answer`: the hand-off, as a tap makes it (Chat comes forward with the words in its composer)
  if (params.autoplay === "answer") {
    const draft = useThings.getState().things.find((t) => t.state === "needs")?.draft;
    const t = setTimeout(() => draft && openInChat(draft), 2000);
    return () => clearTimeout(t);
  }
  if (params.autoplay !== "1" && params.autoplay !== "loop") return;
  // the beats stretch with the dev MOTION_SCALE (`?slow=`), so a slowed recording still reads
  if (!set && !params.at) useThings.getState().load("default");
  // why these beats: the page has settled, the move plays, the Toast reads, then Undo puts it back.
  // `loop` repeats the pair (4 times, 7 s apart) so a recording can start anywhere
  const cycles = params.autoplay === "loop" ? 4 : 1;
  const timers: ReturnType<typeof setTimeout>[] = [];
  const k = slow > 1 ? slow : 1;
  for (let i = 0; i < cycles; i++) {
    const at = (Number(params.delay) || 3000) + i * 7000 * k;
    timers.push(
      setTimeout(() => {
        haptic("commit");
        useThings.getState().close("passport", "done");
      }, at),
    );
    timers.push(
      setTimeout(
        () => {
          haptic("commit");
          useThings.getState().undo();
        },
        at + 3500 * k,
      ),
    );
  }
  return () => timers.forEach(clearTimeout);
}

/** A thing's page's dev states and script, from the launch route. `landed` ends a pretend first read. */
export function runThingDev(params: { id: string; state?: string; autoplay?: string; at?: string }, landed: () => void): (() => void) | undefined {
  if (!__DEV__) return;
  const set = PAGE_SETS.find((s) => s === params.state);
  if (set || params.at) useThings.getState().load(set ?? "default");
  if (params.autoplay === "read") {
    const t = setTimeout(landed, 2600);
    return () => clearTimeout(t);
  }
  if (params.autoplay !== "1") return;
  // why these beats: the page has settled, the action lands, the Toast reads, then Undo puts it back
  const a = setTimeout(() => {
    const t = useThings.getState().things.find((x) => x.id === params.id);
    if (t) closeSample(t);
  }, 3000);
  const b = setTimeout(() => {
    haptic("commit");
    useThings.getState().undo();
  }, 6500);
  return () => {
    clearTimeout(a);
    clearTimeout(b);
  };
}

/**
 * The reminders' dev states, on the sample-data build: `?reminders=one|several|wordless|long|away|many|none` stands that set in (./reminder-mock.ts),
 * and `?open=` takes the id of one (the first of a set is `m-` and ten characters, ./reminder-mock.ts `mockId`).
 */
export function runRemindersDev(params: { reminders?: string }): void {
  if (!__DEV__) return;
  const set = REMINDER_SETS.find((each) => each === params.reminders);
  if (set) useReminders.getState().load(set);
}

const FACT_KEYS: readonly (keyof MockFacts)[] = [
  "named",
  "hatched",
  "keptWords",
  "autonomy",
  "mail",
  "calendar",
  "imported",
  "image",
  "feed",
  "card",
  "routine",
];

/**
 * The to-dos' dev states, on the sample-data build's list (./todo-store.ts): `?facts=mail,imported` stands those facts in as true, `?facts=none`
 * a person with nothing set (not even named), `?todos=all` offers every starter, `?see=mail` makes a fact true after `?delay=` ms (your Sylo
 * seeing it: the starter completes, and its parent when its subtasks are). Returns what to undo.
 */
export function runTodosDev(params: { facts?: string; todos?: string; see?: string; delay?: string }): (() => void) | undefined {
  if (!__DEV__) return;
  const named = params.facts?.split(",") ?? [];
  const facts = Object.fromEntries(FACT_KEYS.map((key) => [key, named.includes(key)]));
  const base =
    params.facts === "none"
      ? Object.fromEntries(FACT_KEYS.map((key) => [key, false]))
      : params.facts
        ? { named: true, hatched: true, ...Object.fromEntries(Object.entries(facts).filter(([, on]) => on)) }
        : undefined;
  if (base || params.todos === "all") useTodos.getState().load(base, params.todos === "all");
  const see = FACT_KEYS.find((key) => key === params.see);
  if (!see) return;
  const t = setTimeout(() => useTodos.getState().see(see), Number(params.delay) || 3000);
  return () => clearTimeout(t);
}
