/** The skills your routines keep (client protocol, rule 841), by the routines that keep them: Your skills lists them beside the ones you saved. */
import { useSyncExternalStore } from "react";

import { useSession } from "@/session/session";

import { type KeepingRoutine, keptByRoutines } from "./saved";
import { HUB_LINES } from "./words";

const NONE: readonly KeepingRoutine[] = [];
const NO_SUBSCRIBE = (): (() => void) => () => undefined;

/** For each skill a routine keeps, the names of the routines that keep it; none while there is no chat or the list has not come. */
export function useRoutineSkills(): ReadonlyMap<string, readonly string[]> {
  const chat = useSession((s) => s.chat);
  const routines = useSyncExternalStore(
    chat?.subscribe ?? NO_SUBSCRIBE,
    () => chat?.getSnapshot().routines?.routines ?? NONE,
    () => NONE,
  );
  return keptByRoutines(
    routines.map((routine) => ({ title: routine.title, skills: routine.skills })),
    HUB_LINES.yourSkillsUnnamed,
  );
}
