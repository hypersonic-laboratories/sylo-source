/**
 * A to-do just ticked stays where it was for a beat, so the person sees what they did and the burst plays in place, then folds into Done.
 * `justDone` (./todos.ts) says which. The ids are worked out while rendering, so the row never gets a frame in Done first; `useStay` lets
 * go of each after the plan's stay. Where it was is kept too (`places`: To Do as it stood before the tick), so it stays at its own place and
 * not at the foot of To Do, where the list puts what is done.
 */
import { useEffect, useRef, useState } from "react";

import { useReducedMotion } from "@/design";

import { burstPlan } from "./burst";
import { taskSections } from "./tasks";
import { justDone } from "./todos";
import type { Thing, ThingState } from "./types";

const NONE: ReadonlySet<string> = new Set();

const statesOf = (things: readonly Thing[]): ReadonlyMap<string, ThingState> => new Map(things.map((t) => [t.id, t.state]));

/** The to-dos that stay, and To Do's ids as they stood before the latest tick. */
export type Stay = { ids: ReadonlySet<string>; places: readonly string[] };

const toDoIds = (things: readonly Thing[], order: readonly string[] | undefined, stay: ReadonlySet<string>, places: readonly string[]): string[] =>
  taskSections(things, { order, stay, places })
    .find((section) => section.id === "todo")
    ?.things.map((thing) => thing.id) ?? [];

export function useStay(things: readonly Thing[], order?: readonly string[]): Stay {
  const stayMs = burstPlan(useReducedMotion()).stayMs;
  const [seen, setSeen] = useState(things);
  const [held, setHeld] = useState<ReadonlySet<string>>(NONE);
  const [places, setPlaces] = useState<readonly string[]>([]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  if (seen !== things) {
    setSeen(things);
    if (stayMs > 0) {
      const now = justDone(statesOf(seen), things);
      // a tick taken back leaves the stay at once
      const stillDone = new Set(things.filter((t) => t.state === "done").map((t) => t.id));
      const next = new Set([...held].filter((id) => stillDone.has(id)));
      for (const id of now) next.add(id);
      // where they were: To Do as the list drew it a moment ago (with whatever already stayed in its place)
      if (now.length > 0) setPlaces(toDoIds(seen, order, held, places));
      if (next.size !== held.size || now.length > 0) setHeld(next);
    }
  }

  useEffect(() => {
    for (const id of held) {
      if (timers.current.has(id)) continue;
      timers.current.set(
        id,
        setTimeout(() => {
          timers.current.delete(id);
          setHeld((was) => new Set([...was].filter((x) => x !== id)));
        }, stayMs),
      );
    }
    // an id that left the set early (taken back) loses its timer
    for (const [id, timer] of timers.current) {
      if (held.has(id)) continue;
      clearTimeout(timer);
      timers.current.delete(id);
    }
  }, [held, stayMs]);

  useEffect(
    () => () => {
      for (const t of timers.current.values()) clearTimeout(t);
    },
    [],
  );
  return { ids: held, places };
}
