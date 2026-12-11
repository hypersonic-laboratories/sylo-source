/**
 * Dev states for what a browser task and its sign-in cards leave in the thread (/chat?state=<name>), the rows a real task makes from the task book
 * and the sign-in core's cards, each ended a different way. There is no browser behind them.
 *
 *   steps-incident     the record line, the closed browser, "Signed in … with your saved login", then a code's request the box failed with
 *                      `changed` before the whole code went in: the page moved on first, nothing went in
 *   steps-moved        the same flow, the code's request ending `filled` (the box said every value went in, then the page changed)
 *   steps-failed       a code that did not fill (the page stayed): the red mark, and the task that did not finish
 *   steps-taken        the same flow, the code entered by the person before the fill arrived (`taken`)
 *   steps-nomac        a task that never reached a page: "Couldn’t open the browser"
 *   steps-stopped      a task called off: a dash, "Stopped on github.com"
 */

import type { Run } from "@sylo/protocol/client/session";
import { BrowserTasks } from "@/core/browser/tasks";
import type { SigninCard, SigninPhase } from "@/core/vault/signin-core";

import { browserTaskRows, withBrowserTasks } from "../browser/live/items";
import { signinPlacer } from "../browser/live/signins";
import { setDevBrowserTasks } from "../browser/live/use-task";
import { useChat } from "../store";
import type { DevContext, DevStates, LabRoute } from "./types";

const RUN = "run-github";
const SITE = "github.com";
const ASK = "Sign me in to github.com";

type Ending = { outcome: "done" | "failed" | "stopped"; reached: boolean };
type Second = { phase: SigninPhase; answered?: SigninCard["answered"]; code?: string };

const card = (requestId: string, field: "password" | "code", phase: SigninPhase, extra: Partial<SigninCard> = {}): SigninCard => ({
  requestId,
  cardId: requestId,
  runId: RUN,
  phase,
  field,
  site: SITE,
  username: field === "password",
  expires: Date.now() + 540_000,
  offers: { saved: [], seeds: [], mail: false, form: false },
  where: { kind: "cloud" },
  ...extra,
});

function steps(user: DevContext["user"], ending: Ending, second?: Second) {
  user(ASK);
  let now = Date.now() - 90_000;
  const tasks = new BrowserTasks(() => now);
  setDevBrowserTasks(tasks);
  const run = (change: Partial<Run> = {}): Run => ({
    runId: RUN,
    title: "Sign in to GitHub",
    state: "running",
    startedAt: now,
    kind: "browser",
    ...(ending.reached ? { site: SITE } : {}),
    ...change,
  });
  const base = useChat.getState().items;
  const placer = signinPlacer(() => now);
  const cards: SigninCard[] = [];
  const show = () => useChat.setState({ items: withBrowserTasks(base, browserTaskRows(tasks.tasks, null, placer.place(cards, tasks.tasks))) });
  tasks.heard({ kind: "run_start", run: run({ label: ending.reached ? "Opening the sign-in page" : "Waiting to open a page" }) });
  if (second !== undefined) {
    now += 12_000;
    tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true, label: "Needs your sign-in" }) });
    cards.push(card("req-password", "password", "open"));
    show();
    now += 6_000;
    cards[0] = card("req-password", "password", "filled", { answered: "saved" });
    tasks.heard({ kind: "run_update", run: run({ label: "Signed in, then the two-factor page" }) });
    now += 14_000;
    tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true, label: "Needs the two-factor code" }) });
    cards.push(card("req-code", "code", "open"));
    show();
    now += 5_000;
    cards[1] = card("req-code", "code", second.phase, {
      ...(second.answered === undefined ? {} : { answered: second.answered }),
      ...(second.code === undefined ? {} : { code: second.code }),
    });
    tasks.heard({ kind: "run_update", run: run({ label: "On the GitHub dashboard" }) });
  }
  now += 8_000;
  tasks.heard({ kind: "run_end", run: run(), outcome: ending.outcome, at: now });
  show();
}

export const DEV: DevStates = {
  "steps-incident": ({ user }) => steps(user, { outcome: "done", reached: true }, { phase: "failed", code: "changed" }),
  "steps-moved": ({ user }) => steps(user, { outcome: "done", reached: true }, { phase: "filled", answered: "typed" }),
  "steps-failed": ({ user }) => steps(user, { outcome: "failed", reached: true }, { phase: "failed", code: "bad_seal" }),
  "steps-taken": ({ user }) => steps(user, { outcome: "done", reached: true }, { phase: "taken" }),
  "steps-nomac": ({ user }) => steps(user, { outcome: "failed", reached: false }),
  "steps-stopped": ({ user }) => steps(user, { outcome: "stopped", reached: true }),
};

export const LAB: LabRoute[] = [
  { href: "/chat?state=steps-incident", label: "Steps · the page moved on before the code went in" },
  { href: "/chat?state=steps-moved", label: "Steps · the same, reconciled: signed in" },
  { href: "/chat?state=steps-failed", label: "Steps · a fill that did not take, and a task that did not finish" },
  { href: "/chat?state=steps-taken", label: "Steps · the person entered the code first" },
  { href: "/chat?state=steps-nomac", label: "Steps · a task that never reached a page" },
  { href: "/chat?state=steps-stopped", label: "Steps · a task called off" },
];
