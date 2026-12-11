// What the intake call and the start door read of a going task beyond its lane row (`WorkLedgerDesk.tasks`): what it is doing now, what it
// touches, and, for the start door's second read, a bounded tail of its latest steps. All of it is the run's own record (its steps' labels, the sites they opened, the
// page it owns), never read from the person's words, and a task marked outside is never asked (`WorkLedgerDesk.tasks` and `tail` leave it out).
import type { Run } from "@sylo/loop/store";

/** The most characters of a run's steps given to the start door's second read: about 2k tokens. */
export const TAIL_CHARS = 8_000;
const TAIL_STEPS = 12;
/** A step the person's own words made (`steer`, `told`) is not what the task is doing. */
const OWN: readonly string[] = Object.freeze(["steer", "told"]);

export interface RunCard {
  readonly progress?: string;
  readonly touches?: readonly string[];
  readonly page?: string;
  readonly tail?: string;
}

/** The card of a run: `page` is the title of the page it owns and `pageId` its id (both from the artifact desk), `withTail` adds the bounded tail of its steps. */
export function runCard(run: Run, page: string | undefined, pageId: string | undefined, withTail: boolean): RunCard {
  const steps = (run.steps ?? []).filter((step) => step.kind === undefined || !OWN.includes(step.kind));
  const latest = steps.at(-1)?.label;
  const sites = [...new Set(steps.flatMap((step) => (step.site === undefined || step.site === "" ? [] : [step.site])))].slice(-2);
  const touches = [...(pageId === undefined ? [] : [pageId]), ...sites];
  const tail = withTail
    ? steps
        .slice(-TAIL_STEPS)
        .map((step) => [step.label, step.detail].filter((part) => part !== undefined && part !== "").join(": "))
        .join("\n")
        .slice(-TAIL_CHARS)
    : undefined;
  return {
    ...(latest === undefined ? {} : { progress: latest }),
    ...(touches.length === 0 ? {} : { touches }),
    ...(page === undefined ? {} : { page }),
    ...(tail === undefined || tail === "" ? {} : { tail }),
  };
}
