/**
 * Dev states for a REAL browser task's status (/chat?state=<name>): the task's rows come from the same task book a linked chat keeps
 * (core/browser/tasks.ts) fed run events in the order the wire sends them, then the full view opens on the row (/browser?turn=browser-task:<run>).
 * There is no browser behind them: the stage stays dark (the two hand-over states draw a booking page in the card instead), and the header,
 * the controls and the card are what the book says.
 *
 *   browser-live-running    a task going on: the header says Working, with Stop and Take control
 *   browser-live-opened-handed-back  an opened browser handed back with a note: its one card says so
 *   browser-live-landscape  a task whose box window is landscape: the panel centres its picture
 *   browser-live-chrome-web / -running  a task in the person's own Chrome, met from a browser's web login, waiting on the person / just running: the
 *                           panel and the card say where it is, with Stop and no Take control and no Watch
 *   browser-live-vault-fill  the cloud's browser while a Vault sign-in is filled into it: the panel says why the page is not shown
 *   browser-live-opened    a browser opened for the person at their ask: one card, "Open", with Take control, Not now and Watch
 *   browser-live-queued    a task that waits for a browser another task has: the header says Waiting, with Stop and no Take control (there is no
 *                           browser to take over yet), and the stage says it waits
 *   browser-live-asking    a task that has its browser and waits for the person's answer (no word of waiting for a browser): the header says Waiting, and
 *                           Take control is offered
 *   browser-live-continued  the same task, ended once, then given more to do in the same browser: back to Working
 *   browser-live-finished   the same task, ended again: no live header, the record and a Close
 *   autoplay-browser-live   all three in order, the view open throughout
 *   browser-live-asked-later  a table booking that started several messages ago and now asks you to take over: the live card (Watch, Your
 *                           turn) is at the bottom, and where the task began stays a line, "Used the browser on opentable.com"
 *   task-browser-running   a browser task going on, its sheet open over the chat (/task/<id>): the live preview in a phone frame, Watch and Take
 *                           control under it, the steps it took, Reply in chat and Stop in the foot
 *   task-browser-waiting   the same task waiting on a question that is answered in the chat: the card's "Needs you", the preview, the steps
 *   task-browser-connecting the same task while its view is not up yet: the last still dimmed under "Connecting to the browser…"
 *   task-browser-elsewhere the same task as running, begun in another chat: no row of it in this one, and its preview and full view still work
 *   task-browser-ended     the same task over, with its last still and no Watch; task-browser-ended-bare has no still (no frame at all)
 *   task-browser-held-warm / -cold / -bare  a task the person holds, read warm, after a restart, and from a record with no step for its page
 *   task-browser-queued / -queued-bare  a task in line for a browser, its sheet open over the chat: the wait is going, not done. The record gives
 *                           the wait as a step, as your Sylo writes it; the bare one has none (a task begun before it did), where only this device's
 *                           own step is
 *   browser-live-connecting  the full view (the side panel on a wide window) before its first frame: the page's last still under "Connecting to the
 *                           browser…" (the bare one has no still: the bones of a browser)
 *   browser-live-held      a task the person holds with no view of theirs driving it (the run names this screen): Hand back and Take control again
 *   browser-live-held-elsewhere  the run names another screen as the holder: "Held on another screen" with Take control, the long title whole
 *   task-handover-missed   the same, after one synced list left the run out: still waiting, its hand-over card and hold stay
 *   task-browser-running-missed  the running task after one synced list left it out: still running (only a later sync or 120 s ends it)
 *   task-handover          the same kind of task, waiting on a hand-over with the question it asks, and its task sheet open over the chat
 *                           (/task/<id>): "Take control" and "Stop" in its foot, the question and the live browser card in its body;
 *                           the Tasks tab (/things?runs=...) reads "Needs you" for it, never "Needs your OK"
 *
 * The autoplay waits GAP ms between steps; pass ?pace=<n> to speed it up.
 */

import type { Run } from "@sylo/protocol/client/session";
import { type Href, router } from "expo-router";
import { thisScreen } from "@/core/browser/screen";
import { BrowserTasks } from "@/core/browser/tasks";
import { taskHref } from "@/features/background/task";
import { SAMPLE_STILLS } from "@/features/sylo/devStills";
import { useTaskThumbs } from "@/features/sylo/taskThumbs";
import { useRuns } from "@/features/things/run-link";
import { EMPTY_BOOK, type HeardRun, heard, seen } from "@/features/things/runs";
import { useSession } from "@/session/session";
import { browserTaskRows, rowOf, withBrowserTasks } from "../browser/live/items";
import { setDevHolds, setDevIdle, setDevOwnChrome, setDevPage, setDevScreen, setDevUnavailable, setDevVaultFill } from "../browser/live/use-live";
import { setDevBrowserTasks, setDevCompanion } from "../browser/live/use-task";
import { type ChatItem, useChat } from "../store";
import { bookingPagePicture } from "./browser-page";
import type { DevContext, DevStates, LabRoute } from "./types";

const ASK = "Find used cars on century-cars.com under $20,000";
const RUN = "run-century";
const GAP = 9000;
const PUSH = 1500;

type Setup = { tasks: BrowserTasks; base: readonly ChatItem[]; at: () => number; run: (change?: Partial<Run>) => Run };

function setup(
  user: DevContext["user"],
  clock: () => number = Date.now,
  { ask = ASK, title = "Used cars on Century Cars", site = "century-cars.com" } = {},
): Setup {
  user(ask);
  const tasks = new BrowserTasks(clock);
  // (the full view reads the task from here, as it reads it from the linked chat's in the app)
  setDevBrowserTasks(tasks);
  const startedAt = clock();
  const setup: Setup = {
    tasks,
    base: useChat.getState().items,
    at: clock,
    run: (change = {}) => ({
      runId: RUN,
      title,
      state: "running",
      startedAt,
      kind: "browser",
      site,
      ...change,
    }),
  };
  tasks.subscribe(() => useChat.setState({ items: withBrowserTasks(setup.base, browserTaskRows(tasks.tasks, null)) }));
  return setup;
}

function openView() {
  try {
    router.push(`/browser?turn=${encodeURIComponent(rowOf(RUN))}` as Href);
  } catch {
    setTimeout(openView, 400);
  }
}

const start = (s: Setup) => s.tasks.heard({ kind: "run_start", run: s.run({ label: "Looking at the listings" }) });
const finish = (s: Setup) => s.tasks.heard({ kind: "run_end", run: s.run(), outcome: "done", at: s.at() });
// the person asks for more in the same chat: the session lists the run, as it was, going again (a task's follow-up on the same browser)
const resume = (s: Setup) => s.tasks.heard({ kind: "run_update", run: s.run({ title: "More searching", label: "Looking at three more listings" }) });

/**
 * A table booking started a few messages ago, which found the slot and now asks the person to take over and press the button. The chat
 * moved on in between (a question and its answer), so the task's own row is at the bottom with its Watch and Take over, and where the
 * task began is the line it left.
 */
function askedLater(user: DevContext["user"]) {
  setDevPage(bookingPagePicture());
  const t0 = Date.now() - 6 * 60_000;
  let now = t0;
  const s = setup(user, () => now, { ask: "Book me a table at Lume for 7pm Thursday", title: "Booking Lume for 7pm Thursday", site: "opentable.com" });
  const said = (text: string, reply?: string) => {
    now += 40_000;
    const at = now;
    const items: ChatItem[] = [{ kind: "user", id: `u-later-${at}`, text, at }];
    if (reply !== undefined) {
      now += 6_000;
      items.push({
        kind: "assistant",
        id: `a-later-${now}`,
        trigger: "message",
        startedAt: now,
        firstEventAt: now,
        steps: [],
        text: reply,
        textAt: now,
        textDone: true,
        phase: "done",
        completedAt: now,
        workedMs: null,
      });
    }
    s.base = [...s.base, ...items];
  };
  start(s);
  said("Also, is it going to rain in Lisbon this weekend?", "Dry on Saturday, a light shower likely on Sunday afternoon.");
  said("Thanks. And remind me what time Lume opens.", "Lume opens at 5:30 PM, Tuesday to Sunday.");
  now += 90_000;
  // found the slot: it asks the person to take over and press the button
  s.tasks.heard({ kind: "run_update", run: s.run({ state: "waiting", handover: true, label: "7:30 PM is open for two" }) });
}

/**
 * A table booking that found its slot and waits on the person's hand: the browser task's row is in the chat, the run is in the run book
 * (what the Tasks tab and the task sheet read), and the task sheet opens over the chat. Its title is its own, never "Your browser".
 */
function missOnce(s: Setup, at: number) {
  s.tasks.seen([], true);
  useRuns.setState({ book: seen(useRuns.getState().book, [], { isOpen: true, isSynced: true }, at) });
}

function taskHandover(user: DevContext["user"], missed = false) {
  setDevPage(bookingPagePicture());
  const t0 = Date.now() - 4 * 60_000;
  const s = setup(user, () => t0, { ask: "Book me a table at Lume for 7pm Thursday", title: "Booking Lume for 7pm Thursday", site: "opentable.com" });
  const run = s.run({
    state: "waiting",
    handover: true,
    label: "7:00 PM is open for two",
    question: "Tap Reserve to finish, or tell me to go ahead.",
    brief: "Book a table for two at Lume on Thursday at 7pm.",
    emoji: "🍽️",
  });
  s.tasks.heard({ kind: "run_start", run: s.run({ label: "Looking for a table", emoji: "🍽️" }) });
  s.tasks.heard({ kind: "run_update", run });
  useRuns.setState({ linked: true, hasSynced: true, book: heard(heard(EMPTY_BOOK, { kind: "run_start", run }, t0), { kind: "run_update", run }, t0 + 1000) });
  if (missed) missOnce(s, t0 + 2000);
  const open = () => {
    try {
      router.push(taskHref(RUN));
    } catch {
      setTimeout(open, 400);
    }
  };
  setTimeout(open, PUSH);
}

type Mode = "running" | "waiting" | "connecting" | "ended" | "ended-bare" | "elsewhere" | "connecting-bare" | "idle" | "idle-bare" | "idle-hands";

/**
 * A booking task as the task sheet reads it: the same events feed the chat's task book (the card, the steps this device saw) and the run book (the
 * task). It visits two sites, says three things, then, by `mode`, goes on, waits on an answer, or is over; the sheet opens over the chat.
 */
function taskBrowser(user: DevContext["user"], mode: Mode, missed = false) {
  const t0 = Date.now() - 6 * 60_000;
  let now = t0;
  const idle = mode === "idle" || mode === "idle-bare" || mode === "idle-hands";
  setDevPage(mode === "running" || mode === "waiting" || mode === "elsewhere" || idle ? bookingPagePicture() : undefined);
  // (the task's detail while another task streams: its still and a quiet Watch; the bare one has no still, only the site's mark)
  if (idle) setDevIdle({ hands: mode === "idle-hands" });
  if (mode === "connecting" || mode === "ended" || mode === "idle" || mode === "idle-hands")
    useTaskThumbs.getState().set(RUN, SAMPLE_STILLS.booking, { at: Date.now() - 6000, w: 128, h: 256 });
  const s = setup(user, () => now, { ask: "Book me a table at Lume for 7pm Thursday", title: "Booking Lume for 7pm Thursday", site: "opentable.com" });
  setDevBrowserTasks(s.tasks);
  const tell = (event: HeardRun) => {
    s.tasks.heard(event);
    useRuns.setState({ linked: true, hasSynced: true, book: heard(useRuns.getState().book, event, now) });
  };
  useRuns.setState({ book: EMPTY_BOOK });
  // "elsewhere": the task began in another chat, so the open chat holds no row of it (its detail and full view build theirs from the task)
  const run = (change: Partial<Run> = {}): Run =>
    s.run({ brief: "Book a table for two at Lume on Thursday at 7pm.", emoji: "🍽️", ...(mode === "elsewhere" ? { thread: "side-1" } : null), ...change });
  tell({ kind: "run_start", run: run({ label: "On opentable.com" }) });
  now += 45_000;
  tell({ kind: "run_update", run: run({ label: "Searching for a table for two" }) });
  now += 60_000;
  tell({ kind: "run_update", run: run({ label: "On lume.pt", site: "lume.pt" }) });
  now += 50_000;
  if (mode === "waiting") {
    tell({
      kind: "run_update",
      run: run({ label: "7:00 PM is open for two", site: "lume.pt", state: "waiting", question: "Which table do you want, the window or the bar?" }),
    });
  } else if (mode === "ended" || mode === "ended-bare") {
    tell({ kind: "run_update", run: run({ label: "Picking the 7:00 PM table", site: "lume.pt" }) });
    now += 40_000;
    tell({ kind: "run_end", run: run({ site: "lume.pt" }), outcome: "done", at: now });
  } else {
    tell({ kind: "run_update", run: run({ label: "Picking the 7:00 PM table", site: "lume.pt" }) });
  }
  if (missed) missOnce(s, now);
  const open = () => {
    try {
      router.push(taskHref(RUN));
    } catch {
      setTimeout(open, 400);
    }
  };
  setTimeout(open, PUSH);
}

/**
 * A task the person holds, as the detail reads it after the app started again: the record gives the steps with the times they happened (the page
 * reached, the take, the hand-back, the take again), and this device heard the task only now, so its own clock for the page and the hold is later.
 * `warm`: the same task as a device that watched it from the start reads it. `bare`: the record has no step for the page (a task begun before your Sylo
 * wrote one), where the device's own later time is all there is.
 */
function heldTask(user: DevContext["user"], mode: "warm" | "cold" | "bare") {
  setDevPage(bookingPagePicture());
  const t0 = Date.now() - 9 * 60_000;
  const wire = (stepId: string, label: string, at: number, site?: string) => ({
    stepId,
    state: "done" as const,
    label,
    at,
    ...(site === undefined ? null : { site }),
  });
  const steps = [
    ...(mode === "bare" ? [] : [wire("m1", "Opened en.wikipedia.org", t0 + 1000, "en.wikipedia.org")]),
    wire("m2", "You took control", t0 + 60_000),
    wire("m3", "You handed it back", t0 + 120_000),
    wire("m4", "You took control", t0 + 180_000),
  ];
  const heardAt = mode === "warm" ? t0 + 1000 : Date.now();
  let now = heardAt;
  const s = setup(user, () => now, { ask: "Read the Norway city pages", title: "Reading Norway city pages", site: "en.wikipedia.org" });
  setDevBrowserTasks(s.tasks);
  useRuns.setState({ book: EMPTY_BOOK });
  const tell = (event: HeardRun) => {
    s.tasks.heard(event);
    useRuns.setState({ linked: true, hasSynced: true, book: heard(useRuns.getState().book, event, now) });
  };
  const run = (change: Partial<Run> = {}): Run => s.run({ emoji: "🌐", site: "en.wikipedia.org", ...change });
  tell({ kind: "run_start", run: run({ label: "On en.wikipedia.org" }) });
  now += 1000;
  tell({ kind: "run_update", run: run({ state: "waiting", control: "person", heldBy: thisScreen(), label: "You’re in control", steps }) });
  const open = () => {
    try {
      router.push(taskHref(RUN));
    } catch {
      setTimeout(open, 400);
    }
  };
  setTimeout(open, PUSH);
}

/** What your Sylo writes of a task that waits for a browser another task has: its wait, as a done moment, at the time it began to wait. */
const waitStep = (at: number) => ({ stepId: "m1", state: "done" as const, label: "Waiting for the browser", at });

/**
 * A task in line for a browser, as the sheet reads it: `wired` gives the wait as the step your Sylo writes; without it (a task begun before your Sylo wrote
 * one) only this device's own step says it. Either way the wait is the step it is at, going, never done.
 */
function queuedTask(user: DevContext["user"], wired: boolean) {
  const t0 = Date.now() - 3 * 60_000;
  let now = t0;
  const s = setup(user, () => now, { ask: "Book me a table at Lume for 7pm Thursday", title: "Booking Lume for 7pm Thursday", site: "opentable.com" });
  setDevBrowserTasks(s.tasks);
  useRuns.setState({ book: EMPTY_BOOK });
  const run = s.run({ state: "waiting", label: "Waiting for the browser", emoji: "🍽️", ...(wired ? { steps: [waitStep(t0)] } : null) });
  now += 1000;
  s.tasks.heard({ kind: "run_start", run });
  useRuns.setState({ linked: true, hasSynced: true, book: heard(EMPTY_BOOK, { kind: "run_start", run }, now) });
  const open = () => {
    try {
      router.push(taskHref(RUN));
    } catch {
      setTimeout(open, 400);
    }
  };
  setTimeout(open, PUSH);
}

/** A task the person holds with no view of theirs driving it (the app started again): its full view offers Hand back and Take control again. */
function heldView(user: DevContext["user"]) {
  setDevPage(bookingPagePicture());
  const s = setup(user, undefined, { ask: "Read the Norway city pages", title: "Reading Norway city pages", site: "en.wikipedia.org" });
  s.tasks.heard({ kind: "run_start", run: s.run({ state: "waiting", control: "person", heldBy: thisScreen(), label: "You’re in control" }) });
  setTimeout(openView, PUSH);
}

/** Another screen of the person holds the task and this screen holds nothing: "Held on another screen" with Take control, a long title wrapped whole in the header. */
function heldElsewhereView(user: DevContext["user"]) {
  setDevPage(bookingPagePicture());
  const title = "Compare the rooms, rates and cancellation terms of every hotel near the conference centre in Lisbon for the week of the 14th";
  const s = setup(user, undefined, { ask: "Compare the hotels near the conference centre", title, site: "booking.com" });
  s.tasks.heard({ kind: "run_start", run: s.run({ state: "waiting", control: "person", heldBy: "dev-other-screen-id-xx", label: "You’re in control" }) });
  setTimeout(openView, PUSH);
}

/** A browser task going on, its card at the bottom of the chat and no view or sheet over it: the card's own word for where the task stands. */
function liveCard(user: DevContext["user"]) {
  setDevPage(bookingPagePicture());
  const s = setup(user, undefined, { ask: "Book me a table at Lume for 7pm Thursday", title: "Booking Lume for 7pm Thursday", site: "opentable.com" });
  start(s);
}

/** The full view of a task going on whose stream has not come: nothing to play, so the page's last still stands under the words, or the bones of a browser. */
function connectingView(user: DevContext["user"], still: boolean) {
  setDevPage(undefined);
  if (still) useTaskThumbs.getState().set(RUN, SAMPLE_STILLS.booking, { at: Date.now() - 6000, w: 128, h: 256 });
  const s = setup(user);
  start(s);
  setTimeout(openView, PUSH);
}

/** The live card while another task streams: its still and a quiet Watch (the lease, core/browser/views.ts). */
function idleCard(user: DevContext["user"], hands: boolean) {
  askedLater(user);
  setDevIdle({ hands });
  useTaskThumbs.getState().set(RUN, SAMPLE_STILLS.booking, { at: Date.now() - 6000, w: 128, h: 256 });
}

function ownChromeWeb(user: DevContext["user"], state: "waiting" | "running") {
  setDevPage(bookingPagePicture());
  setDevOwnChrome("Chrome on Bison");
  setDevCompanion(true);
  useSession.setState({
    sealedView: { begin: async () => undefined, computer: () => ({ label: "Bison", browser: new Uint8Array(65) }), forget: () => undefined },
  });
  const s = setup(user, Date.now, { ask: "Check my United flight to Lisbon", title: "United flight to Lisbon", site: "united.com" });
  s.tasks.heard({ kind: "run_start", run: s.run({ state, label: "Checking your booking", hostId: "chrome-dev" }) });
  setTimeout(openView, PUSH);
}

export const DEV: DevStates = {
  "browser-live-idle": ({ user }) => idleCard(user, false),
  "browser-live-idle-hands": ({ user }) => idleCard(user, true),
  "browser-live-card": ({ user }) => liveCard(user),
  "task-browser-running": ({ user }) => taskBrowser(user, "running"),
  "task-browser-waiting": ({ user }) => taskBrowser(user, "waiting"),
  "task-browser-connecting": ({ user }) => taskBrowser(user, "connecting"),
  "task-browser-ended": ({ user }) => taskBrowser(user, "ended"),
  "task-browser-connecting-bare": ({ user }) => taskBrowser(user, "connecting-bare"),
  "task-browser-idle": ({ user }) => taskBrowser(user, "idle"),
  "task-browser-idle-bare": ({ user }) => taskBrowser(user, "idle-bare"),
  "task-browser-idle-hands": ({ user }) => taskBrowser(user, "idle-hands"),
  "task-browser-ended-bare": ({ user }) => taskBrowser(user, "ended-bare"),
  "task-browser-elsewhere": ({ user }) => taskBrowser(user, "elsewhere"),
  "task-handover": ({ user }) => taskHandover(user),
  "task-handover-missed": ({ user }) => taskHandover(user, true),
  "task-browser-running-missed": ({ user }) => taskBrowser(user, "running", true),
  "task-browser-queued": ({ user }) => queuedTask(user, true),
  "task-browser-queued-bare": ({ user }) => queuedTask(user, false),
  "task-browser-held-warm": ({ user }) => heldTask(user, "warm"),
  "task-browser-held-cold": ({ user }) => heldTask(user, "cold"),
  "task-browser-held-bare": ({ user }) => heldTask(user, "bare"),
  "browser-live-held": ({ user }) => heldView(user),
  "browser-live-held-elsewhere": ({ user }) => heldElsewhereView(user),
  "browser-live-asked-later": ({ user }) => askedLater(user),
  "browser-live-running": ({ user }) => {
    setDevPage(bookingPagePicture());
    const s = setup(user);
    start(s);
    setTimeout(openView, PUSH);
  },
  // the view turned down, with its Watch again: for a task in the cloud's browser, and for one in the person's own Chrome (named for it, as the header does)
  "browser-live-unavailable": ({ user }) => {
    setDevPage(bookingPagePicture());
    setDevUnavailable(true);
    const s = setup(user);
    start(s);
    setTimeout(openView, PUSH);
  },
  "browser-live-unavailable-chrome": ({ user }) => {
    setDevPage(bookingPagePicture());
    setDevUnavailable(true);
    useSession.setState({
      sealedView: { begin: async () => undefined, computer: () => ({ label: "Bison", browser: new Uint8Array(65) }), forget: () => undefined },
    });
    const s = setup(user);
    s.tasks.heard({ kind: "run_start", run: s.run({ label: "Looking at the listings", hostId: "chrome-dev" }) });
    setTimeout(openView, PUSH);
  },
  // the full view before its first frame: with the page's last still, and without one
  "browser-live-connecting": ({ user }) => connectingView(user, true),
  "browser-live-connecting-bare": ({ user }) => connectingView(user, false),
  // the same task with the person driving it from this view: the panel as it draws while they hold the browser
  "browser-live-driving": ({ user }) => {
    setDevPage(bookingPagePicture());
    setDevHolds(true);
    const s = setup(user);
    start(s);
    s.tasks.heard({ kind: "run_update", run: s.run({ state: "waiting", control: "person", heldBy: thisScreen() }) });
    setTimeout(openView, PUSH);
  },
  // a task in the person's own Chrome, met from a browser's web login: its view is turned down, and the pane and the card say where it runs
  // (waiting on the person: what it needs and where, once; running: where it runs, once)
  "browser-live-chrome-web": ({ user }) => ownChromeWeb(user, "waiting"),
  "browser-live-chrome-web-running": ({ user }) => ownChromeWeb(user, "running"),
  // the cloud's browser while a Vault sign-in is filled into it: a browser's web login may not see the page, and the pane says why
  "browser-live-vault-fill": ({ user }) => {
    setDevPage(bookingPagePicture());
    setDevVaultFill(true);
    const s = setup(user, Date.now, { ask: "Sign in to my United account", title: "Signing in to United", site: "united.com" });
    s.tasks.heard({ kind: "run_start", run: s.run({ label: "Signing in" }) });
    setTimeout(openView, PUSH);
  },
  // a box whose window is landscape, to see the panel centre its picture
  "browser-live-landscape": ({ user }) => {
    setDevPage(bookingPagePicture());
    setDevScreen({ width: 1280, height: 720 });
    const s = setup(user);
    start(s);
    s.tasks.heard({ kind: "run_update", run: s.run({ state: "running" }) });
    setTimeout(openView, PUSH);
  },
  // a browser opened for the person at their ask (rule 505): one card in the chat, which carries its answers
  "browser-live-opened": ({ user }) => {
    setDevPage(bookingPagePicture());
    const s = setup(user, Date.now, { ask: "Open Wikipedia and leave it", title: "wikipedia.org", site: "wikipedia.org" });
    s.tasks.heard({ kind: "run_start", run: s.run({ state: "waiting", handover: true, open: true }) });
  },
  // the person handed an opened browser back with a note: its one card says so, and goes on from there
  "browser-live-opened-handed-back": ({ user }) => {
    setDevPage(bookingPagePicture());
    const s = setup(user, Date.now, { ask: "Open Wikipedia and leave it", title: "wikipedia.org", site: "wikipedia.org" });
    s.tasks.heard({ kind: "run_start", run: s.run({ state: "waiting", handover: true, open: true }) });
    setTimeout(() => {
      s.tasks.heard({ kind: "run_update", run: s.run({ state: "running", open: true }) });
      s.tasks.handedBack(s.run({}).runId, "Ticked the box. All yours.");
    }, PUSH);
  },
  "browser-live-queued": ({ user }) => {
    const s = setup(user);
    s.tasks.heard({ kind: "run_start", run: s.run({ state: "waiting", label: "Waiting for the browser", steps: [waitStep(s.at())] }) });
    setTimeout(openView, PUSH);
  },
  "browser-live-asking": ({ user }) => {
    const s = setup(user);
    s.tasks.heard({ kind: "run_start", run: s.run({ state: "waiting" }) });
    setTimeout(openView, PUSH);
  },
  "browser-live-continued": ({ user }) => {
    const s = setup(user);
    start(s);
    finish(s);
    resume(s);
    setTimeout(openView, PUSH);
  },
  "browser-live-finished": ({ user }) => {
    const s = setup(user);
    start(s);
    finish(s);
    resume(s);
    finish(s);
    setTimeout(openView, PUSH);
  },
  "autoplay-browser-live": ({ user, pace }) => {
    const s = setup(user);
    start(s);
    setTimeout(openView, PUSH);
    // running at PUSH; ended once; the same task continued; ended again
    setTimeout(() => finish(s), PUSH + GAP / pace);
    setTimeout(() => resume(s), PUSH + (2 * GAP) / pace);
    setTimeout(() => finish(s), PUSH + (3 * GAP) / pace);
  },
};

export const LAB: LabRoute[] = [
  {
    href: "/chat?state=browser-live-connecting",
    label: "S14 Live task · the full view before its first frame: the page's last still under Connecting to the browser…",
  },
  { href: "/chat?state=browser-live-connecting-bare", label: "S14 Live task · the full view before its first frame, no still: the bones of a browser" },
  { href: "/chat?state=browser-live-card", label: "S14 Live task · the card at work: Live, Watch" },
  { href: "/chat?state=task-browser-running", label: "S14 Task sheet · a browser task going on: live preview, Watch, Take control, its steps" },
  { href: "/chat?state=task-browser-waiting", label: "S14 Task sheet · a browser task waiting on an answer: Needs you, the preview, its steps" },
  { href: "/chat?state=task-browser-connecting", label: "S14 Task sheet · the preview while connecting: the last still under Connecting to the browser…" },
  { href: "/chat?state=task-browser-connecting-bare", label: "S14 Task sheet · connecting with no still: the site's mark in the frame" },
  { href: "/chat?state=task-browser-ended", label: "S14 Task sheet · a browser task over: its last still, no Watch" },
  { href: "/chat?state=task-browser-elsewhere", label: "S14 Task sheet · a browser task from another chat: the same preview, Watch and Take control" },
  { href: "/chat?state=task-browser-ended-bare", label: "S14 Task sheet · a browser task over with no still: no frame" },
  {
    href: "/chat?state=task-browser-held-warm",
    label: "S14 Task sheet · a task you hold, watched from the start: Opened, You took control, You handed it back, You took control",
  },
  { href: "/chat?state=task-browser-held-cold", label: "S14 Task sheet · the same task after the app started again: the same steps at the same times" },
  { href: "/chat?state=task-browser-held-bare", label: "S14 Task sheet · the same, from a record with no step for the page: this device's own time for it" },
  {
    href: "/chat?state=browser-live-held",
    label: "S14 Live task · you hold it with no view driving (the app started again): Hand back and Take control again",
  },
  {
    href: "/chat?state=task-handover",
    label: "S14 Task sheet · a browser task waiting on you: its title, what it asks, its live card, Take control and Stop",
  },
  { href: "/chat?state=browser-live-asked-later", label: "S14 Live task · asks you to take control after the chat moved on (the card at the bottom)" },
  { href: "/chat?state=browser-live-idle", label: "S14 Live task · the card while another task streams (its still and a quiet Watch)" },
  { href: "/chat?state=browser-live-idle-hands", label: "S14 Live task · the same while the other task is in your hands (why it waits)" },
  { href: "/chat?state=task-browser-idle", label: "S14 Task detail · another task streams (the task's still and a quiet Watch)" },
  { href: "/chat?state=task-browser-idle-bare", label: "S14 Task detail · another task streams, no still (the site's mark and a quiet Watch)" },
  { href: "/chat?state=task-browser-idle-hands", label: "S14 Task detail · the other task is in your hands (why it waits)" },
  { href: "/chat?state=browser-live-running", label: "S14 Live task · running (the header says Working)" },
  { href: "/chat?state=browser-live-unavailable", label: "S14 Live task · the view is not available: the words and a solid Watch again" },
  {
    href: "/chat?state=browser-live-unavailable-chrome",
    label: "S14 Live task · the same for a task in your own Chrome: the header names it, not Sylo’s Browser",
  },
  { href: "/chat?state=browser-live-opened-handed-back", label: "S14 Live task · an opened browser handed back with a note" },
  { href: "/chat?state=browser-live-landscape", label: "S14 Live task · a landscape box window, centred in the panel" },
  { href: "/chat?state=browser-live-opened", label: "S14 Live task · a browser opened for you: one card (Open, Take control, Not now, Watch)" },
  { href: "/chat?state=browser-live-continued", label: "S14 Live task · continued after it ended (Working again)" },
  { href: "/chat?state=browser-live-finished", label: "S14 Live task · finished (the record)" },
  { href: "/chat?autoplay=browser-live", label: "S14 Live task · running, ended, continued, ended (autoplay)" },
];
