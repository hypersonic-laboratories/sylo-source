/**
 * What a browser task did, as the steps of its detail. The wire carries few steps for a browser task (its label follows the site it is on, and
 * a step only where a helper ran a command), so the detail would read "Working on it" however much the browser did. This device has heard more
 * (core/browser/tasks.ts): each site the task reached, each distinct thing its label said, each time it asked the person to take control, and
 * when the person took the browser and gave it back. Those become steps, in the order they happened. Pure.
 *
 * Only the task's own words and the sites it went to, never anything of a page: the labels are its own, and a site is a host name. Every label is a step: none is
 * dropped for what it says.
 */
// relative: the app's tests run this without the bundler's `@/` paths

import { t } from "@lingui/core/macro";
import { type BrowserTask, isBrowserWait } from "../../core/browser/tasks";
import { isMessage, type Task, type TaskStep } from "./task";

/** The id a step derived here has; never the id of a wire step. */
const idOf = (kind: string, at: number, n: number) => `browser-${kind}-${at}-${n}`;

/** How soon after a hold the first page may be heard and still be the page the hold was met on (ms). */
const MET_TOGETHER_MS = 1000;

/** `at`, or the time of the first page heard within `MET_TOGETHER_MS` after it: what a hold met together with its page is placed at. */
function settledWith(visits: BrowserTask["visits"], at: number): number {
  const page = visits.find((visit) => visit.at >= at && visit.at - at <= MET_TOGETHER_MS);
  return page === undefined ? at : page.at;
}

const openedSite = (site: string): string => t`Opened ${site}`;

/** The steps this device saw a browser task take, oldest first, each done. */
export function seenSteps(browser: BrowserTask): TaskStep[] {
  const out: TaskStep[] = [];
  browser.visits.forEach((v, i) => out.push({ id: idOf("visit", v.at, i), label: openedSite(v.site), at: v.at, state: "done", kind: "read", site: v.site }));
  browser.labels.forEach((l, i) => {
    out.push({ id: idOf("label", l.at, i), label: l.label, at: l.at, state: "done", kind: "other" });
  });
  browser.asks.forEach((a, i) => {
    // a wait on the Vault is a sign-in a device answers, not a step the person is asked to take over: it makes no "Asked you to take control"
    if (a.vault === true) return;
    const site = a.site;
    out.push({
      id: idOf("ask", a.since, i),
      label:
        a.open === true
          ? site === undefined
            ? t`Opened your browser`
            : t`Opened your browser on ${site}`
          : site === undefined
            ? t`Asked you to take control`
            : t`Asked you to take control on ${site}`,
      at: a.since,
      state: "done",
      kind: "hand",
    });
  });
  if (browser.control !== undefined) {
    // a hold this device met together with the page it was on (a reload: both arrive as the task's first updates, the site a few ms after the hold) is
    // not older than the page: the hold is placed with it, and a tie keeps the visits first
    const at = settledWith(browser.visits, browser.control.since);
    out.push({ id: idOf("control", browser.control.since, 0), label: t`You took control`, at, state: "done", kind: "hand" });
  }
  if (browser.handedBack !== undefined)
    out.push({ id: idOf("back", browser.handedBack.at, 0), label: t`You handed it back`, at: browser.handedBack.at, state: "done", kind: "hand" });
  return out.sort((a, b) => a.at - b.at);
}

/**
 * The task with the steps this device saw its browser take among the ones the wire told. The words someone said to it stay where they were
 * (after the step it was on); a wire step wins over a seen one of the same words, and the line it says it is on now is not said twice.
 */
export function withBrowserSteps(task: Task, browser: BrowserTask | undefined): Task {
  if (task.browser !== true || browser === undefined) return task;
  // the site of its last page, when the run's own record did not say (a task that ended while it was away says none)
  const site = task.site ?? browser.visits.at(-1)?.site;
  return withSeenSteps(site !== undefined && site !== task.site ? { ...task, site } : task, browser);
}

function withSeenSteps(task: Task, browser: BrowserTask): Task {
  const seen = seenSteps(browser);
  if (seen.length === 0) return task;
  // every step the run told stays, whatever its words (an "Opened …" the server worked out from the record, `visit-<n>`, keeps its time: the cold view of a
  // finished task has no other, so the warm one reads the same, and this device's own time for the same page is not shown beside it)
  const told = task.steps;
  const have = new Set(told.map((s) => s.label.toLowerCase()));
  const fresh = seen.filter((s) => !have.has(s.label.toLowerCase()));
  // the running step the task reports as its now line is not a step of the rail
  const now = task.live && task.status === "running" ? task.now.toLowerCase() : undefined;
  const kept = fresh.filter((s, i) => !(now !== undefined && i === fresh.length - 1 && s.label.toLowerCase() === now));
  if (kept.length === 0 && told.length === task.steps.length) return task.status === "queued" ? { ...task, steps: stillWaiting(task.steps) } : task;
  // by when they happened; a message keeps its place after the step it followed
  let anchor = Number.NEGATIVE_INFINITY;
  const merged = [...told, ...kept]
    .map((s, i) => {
      anchor = isMessage(s) ? anchor : s.at;
      return { s, i, key: isMessage(s) ? anchor : s.at };
    })
    .sort((a, b) => a.key - b.key || a.i - b.i)
    .map((x) => x.s);
  return { ...task, steps: task.status === "queued" ? stillWaiting(merged) : merged };
}

/**
 * A task in line is still at its wait for the browser: that step is going, never done. The wire gives it done (your Sylo writes it as a moment), and
 * this device's own seen step for it is done too, so the one the task is at, the newest, reads as going (`task.ts` does the same for the wire's).
 */
function stillWaiting(steps: readonly TaskStep[]): TaskStep[] {
  const at = steps.findLastIndex((s) => !isMessage(s) && isBrowserWait(s.label));
  return steps.map((s, i) => (i === at ? { ...s, state: "running" as const } : s));
}
