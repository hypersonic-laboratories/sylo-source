/**
 * Dev states for the live browser (/chat?state=<name>, ?autoplay=<name> → "autoplay-<name>"), and
 * their lab entries. The `browser-view*` and `browser-wheel` states open the live view over Chat the
 * way a tap would (/browser?turn=<the turn's id>).
 *
 *   browser               the card, live mid-errand, frozen (parking: a date just chosen)
 *   browser-checkin       the card on the check-in form, both fields typed, frozen
 *   autoplay-browser      parking, live: watch the cursor work, then the card settles into its record
 *   browser-closed        seeded: the record ("Used the browser on torontopearson.com · 2 pages")
 *   browser-stopped       stopped mid-errand ("Stopped on torontopearson.com")
 *   browser-handback      the card right after you handed back ("You handed it back")
 *   browser-wheel-card    the card while you hold control ("You have control · Sylo waits")
 *   browser-wheel-handed  the same card once you handed control back
 *   browser-view          the live view while Sylo works (parking)
 *   browser-view-wait     the live view while Sylo waits for you (the check)
 *   browser-view-closed   the live view of a browser that has closed
 *   browser-view-closed-chrome  the same, for a task that ran in your own Chrome: named "Chrome on Mac"
 *   browser-wheel         you have control: a field focused, typed into, a note written
 *   autoplay-browser-wheel  parking: open the view mid-way, take control, pick a date, hand back with a note; Sylo goes on
 *   autoplay-browser-signin the refund errand's sign-in, done yourself on the page: the sign-in card is answered "yourself"
 *   handoff               "Your turn", waiting
 *   autoplay-handoff      check in: take control, tick the box, write a note, hand back, Sylo checks you in
 *   handoff-done          seeded: the whole check-in, handed back without a note
 *   handoff-note          seeded: handed back with a note
 *   handoff-declined      seeded: Not now, and Sylo's words after it
 *   autoplay-handoff-declined  the card morphing into "You said not now"
 *   handoff-again         seeded: handed back without passing the check; Sylo asks again
 */
import { type Href, router } from "expo-router";

import { type AssistantItem, useChat } from "@/features/chat/store";
import { actionAt, CHECKIN_PROMPT, checkinScenario, PARKING_PROMPT, parkingScenario, SCENARIOS } from "@/mock/cards/browser";
import { SCENARIOS as ERRANDS, REFUND_PROMPT } from "@/mock/cards/errands";
import type { RequestAnswer } from "@/mock/cards/types";
import { useSession } from "@/session/session";

import { liveBrowserDev } from "../browser/LiveBrowserScreen";
import { handoffDev } from "../cards/browser/HandoffCard";
import type { DevStates, LabRoute } from "./types";

/** Seeded states open the view once the launch redirect has settled (an earlier push can be dropped). */
const PUSH = 1500;

/** Open the live view; a push that lands before the router is ready is tried again, a few times. */
function view(turnId: string, control = false, tries = 6) {
  try {
    router.push(`/browser?turn=${encodeURIComponent(turnId)}${control ? "&control=1" : ""}` as Href);
  } catch {
    if (tries > 1) setTimeout(() => view(turnId, control, tries - 1), 400);
  }
}

/** Record an answer without Sylo going on (a seeded chain seeds the next turn itself). */
function answered(turnId: string, requestId: string, outcome: RequestAnswer["outcome"], picked?: string[]) {
  useChat.setState((s) => ({
    items: s.items.map((it) =>
      it.kind === "assistant" && it.id === turnId
        ? { ...it, requests: it.requests?.map((r) => (r.request.id === requestId ? { ...r, answer: { outcome, at: Date.now() - 1000, picked } } : r)) }
        : it,
    ),
  }));
}

/** When a turn shows `find` (and is over), run `then` after `wait` ms (once). */
function whenShown(find: (t: AssistantItem) => boolean, wait: number, then: (t: AssistantItem) => void) {
  let fired = false;
  let unsub = () => {};
  const check = (items: ReturnType<typeof useChat.getState>["items"]) => {
    const t = [...items].reverse().find((it): it is AssistantItem => it.kind === "assistant" && it.phase === "done" && find(it));
    if (fired || !t) return;
    fired = true;
    unsub();
    setTimeout(() => then(t), wait);
  };
  unsub = useChat.subscribe((s) => check(s.items));
  check(useChat.getState().items);
}

/** A run of dev steps, each `ms` after the one before (scaled by pace). */
function script(pace: number, steps: [number, () => void][]) {
  let t = 0;
  for (const [ms, run] of steps) {
    t += ms / pace;
    setTimeout(run, t);
  }
}

/** Run `steps` once the live view is on screen (it says so through its dev hook). */
function inView(pace: number, steps: [number, () => void][]) {
  const started = Date.now();
  const poll = () => {
    if (liveBrowserDev.ready) script(pace, steps);
    else if (Date.now() - started < 8000) setTimeout(poll, 100);
  };
  poll();
}

/** The whole check-in, seeded: handed back (with or without a note), the check passed, Sylo done. */
function seedCheckinDone(seed: (s: ReturnType<typeof checkinScenario>) => string, note?: string) {
  const first = seed(checkinScenario());
  const chat = useChat.getState();
  chat.takeWheel(first);
  chat.handBack(first, note);
  answered(first, "ac-handoff", "done", ["verified"]);
  seed(SCENARIOS["checkin-done"]());
}

export const DEV: DevStates = {
  browser: ({ user, play }) => {
    user(PARKING_PROMPT);
    const s = parkingScenario();
    play(s, { seek: actionAt(s, "Chose “Fri, Oct 9”") + 900, freeze: true });
  },
  "browser-checkin": ({ user, play }) => {
    user(CHECKIN_PROMPT);
    const s = checkinScenario();
    play(s, { seek: actionAt(s, "Filled in Last name") + 1200, freeze: true });
  },
  "autoplay-browser": ({ send }) => send(PARKING_PROMPT),
  "browser-closed": ({ seed }) => {
    seed(parkingScenario());
  },
  "browser-stopped": ({ user, play }) => {
    user(PARKING_PROMPT);
    const s = parkingScenario();
    play(s, { seek: actionAt(s, "Clicked “Parking”") + 1500 });
    useChat.getState().stop();
  },
  "browser-handback": ({ user, play }) => {
    user(PARKING_PROMPT);
    const s = parkingScenario();
    const t = play(s, { seek: actionAt(s, "Clicked “Parking”") + 1500, freeze: true });
    // a beat after the frozen actions: a hand-back always follows the action before it (stamped in the
    // same millisecond, the card couldn't tell which came first and kept showing the action)
    setTimeout(() => {
      useChat.getState().takeWheel(t);
      useChat.getState().handBack(t, "Friday’s right.");
    }, 60);
  },
  "browser-wheel-card": ({ user, play }) => {
    // the card while you hold control (the view closed over it, as when you look back at Chat)
    user(CHECKIN_PROMPT);
    const s = checkinScenario();
    const t = play(s, { seek: actionAt(s, "Filled in Booking reference") + 1200, freeze: true });
    useChat.getState().takeWheel(t);
  },
  "browser-wheel-handed": ({ user, play }) => {
    // the same card once you handed control back: it stands as the task at work again, with the one line that says you handed it back
    user(CHECKIN_PROMPT);
    const s = checkinScenario();
    const t = play(s, { seek: actionAt(s, "Filled in Booking reference") + 1200, freeze: true });
    useChat.getState().takeWheel(t);
    setTimeout(() => useChat.getState().handBack(t), 60);
  },
  "browser-view": ({ user, play, pace }) => {
    user(PARKING_PROMPT);
    const t = play(parkingScenario(), { pace });
    setTimeout(() => view(t), 1800 / pace);
  },
  "browser-view-wait": ({ seed }) => {
    const t = seed(checkinScenario());
    setTimeout(() => view(t), PUSH);
  },
  "browser-view-closed": ({ seed }) => {
    const t = seed(parkingScenario());
    setTimeout(() => view(t), PUSH);
  },
  "browser-view-closed-chrome": ({ seed }) => {
    // the same closed view, but of a task that ran in the person's own Chrome: named for that Chrome, by the name this device holds for it
    const t = seed(parkingScenario());
    useSession.setState({
      sealedView: { begin: async () => undefined, computer: () => ({ label: "Mac", browser: new Uint8Array(65) }), forget: () => undefined },
    });
    useChat.setState((s) => ({
      items: s.items.map((it) => (it.id === t && it.kind === "assistant" && it.browser ? { ...it, browser: { ...it.browser, hostId: "chrome-dev" } } : it)),
    }));
    setTimeout(() => view(t), PUSH);
  },
  "browser-wheel": ({ user, play }) => {
    user(CHECKIN_PROMPT);
    const s = checkinScenario();
    const t = play(s, { seek: actionAt(s, "Clicked “Check in”") + 1200, freeze: true });
    useChat.getState().takeWheel(t);
    setTimeout(() => {
      view(t, true);
      inView(1, [
        [900, () => liveBrowserDev.focus("Booking reference")],
        [200, () => liveBrowserDev.type("KX7Q2P")],
        [200, () => liveBrowserDev.note("The booking’s under my work email, if it asks.")],
      ]);
    }, PUSH);
  },
  "autoplay-browser-wheel": ({ send, pace }) => {
    send(PARKING_PROMPT);
    let t = "";
    const unsub = useChat.subscribe((s) => {
      const turn = s.items.find((it): it is AssistantItem => it.kind === "assistant" && it.browser?.session.id === "yyz-parking");
      if (!turn || t) return;
      t = turn.id;
      unsub();
      // watch a moment, take control on the parking page, pick Saturday, hand back with a note
      setTimeout(() => {
        view(t);
        inView(pace, [
          [3800, () => liveBrowserDev.take()],
          [1600, () => liveBrowserDev.tap("Sat, Oct 10")],
          [1400, () => liveBrowserDev.tap("Fri, Oct 9")],
          [1200, () => liveBrowserDev.note("Friday’s right. Look for the cheapest.")],
          [1600, () => liveBrowserDev.handBack()],
        ]);
      }, 5200 / pace);
    });
  },
  "autoplay-browser-signin": ({ seed, pace }) => {
    // the refund errand waits on its sign-in; you sign in yourself on the page and hand back
    const t = seed({ ...ERRANDS.refund(), prompt: REFUND_PROMPT });
    useChat.getState().takeWheel(t);
    setTimeout(() => view(t, true), PUSH);
    setTimeout(
      () =>
        inView(pace, [
          [900, () => liveBrowserDev.focus("Aeroplan number or email")],
          [400, () => liveBrowserDev.type("aeroplan")],
          [900, () => liveBrowserDev.focus("Password")],
          [400, () => liveBrowserDev.type("password")],
          [1000, () => liveBrowserDev.tap("Sign in")],
          [1800, () => liveBrowserDev.handBack()],
        ]),
      PUSH,
    );
  },
  handoff: ({ seed }) => {
    seed(checkinScenario());
  },
  "autoplay-handoff": ({ send, pace }) => {
    send(CHECKIN_PROMPT);
    whenShown(
      (t) => !!t.requests?.some((r) => r.request.id === "ac-handoff" && !r.answer),
      2600 / pace,
      () => {
        handoffDev.take();
        inView(pace, [
          [1400, () => liveBrowserDev.tap("I’m not a robot")],
          [1900, () => liveBrowserDev.note("Ticked the box. All yours.")],
          [1600, () => liveBrowserDev.handBack()],
        ]);
      },
    );
  },
  "handoff-done": ({ seed }) => seedCheckinDone(seed),
  "handoff-note": ({ seed }) => seedCheckinDone(seed, "Ticked the box. All yours."),
  "handoff-declined": ({ seed }) => {
    const first = seed(checkinScenario());
    answered(first, "ac-handoff", "declined");
    seed(SCENARIOS["checkin-stopped"]());
  },
  "autoplay-handoff-declined": ({ seed, pace }) => {
    seed(checkinScenario());
    setTimeout(() => handoffDev.decline(), 1800 / pace);
  },
  "handoff-again": ({ seed }) => {
    const first = seed(checkinScenario());
    const chat = useChat.getState();
    chat.takeWheel(first);
    chat.handBack(first);
    answered(first, "ac-handoff", "done");
    seed(SCENARIOS["checkin-again"]());
  },
};

export const LAB: LabRoute[] = [
  { href: "/chat?state=browser", label: "S14 Browser · live, mid-errand" },
  { href: "/chat?state=browser-checkin", label: "S14 Browser · live on the check-in form" },
  { href: "/chat?autoplay=browser", label: "S14 Browser · parking, live (autoplay)" },
  { href: "/chat?state=browser-closed", label: "S14 Browser · closed (the record)" },
  { href: "/chat?state=browser-stopped", label: "S14 Browser · stopped mid-errand" },
  { href: "/chat?state=browser-handback", label: "S14 Browser · just handed back" },
  { href: "/chat?state=browser-wheel-card", label: "S14 Browser · you have control (the card)" },
  { href: "/chat?state=browser-wheel-handed", label: "S14 Browser · handed back (the card)" },
  { href: "/chat?state=browser-view", label: "S14 Live view · watching Sylo work" },
  { href: "/chat?state=browser-view-wait", label: "S14 Live view · Sylo waits for you" },
  { href: "/chat?state=browser-view-closed", label: "S14 Live view · the browser has closed" },
  { href: "/chat?state=browser-view-closed-chrome", label: "S14 Live view · the closed browser of a task in your own Chrome (named for it)" },
  { href: "/chat?state=browser-wheel", label: "S14 Live view · you have control (typing, a note)" },
  { href: "/chat?autoplay=browser-wheel", label: "S14 Live view · take control mid-errand, hand back (autoplay)" },
  { href: "/chat?autoplay=browser-signin", label: "S14 Live view · sign in yourself on the page (autoplay)" },
  { href: "/chat?state=handoff", label: "S14 Your turn · waiting" },
  { href: "/chat?autoplay=handoff", label: "S14 Your turn · take control, tick, hand back (autoplay)" },
  { href: "/chat?state=handoff-done", label: "S14 Your turn · handed back (the record)" },
  { href: "/chat?state=handoff-note", label: "S14 Your turn · handed back with a note" },
  { href: "/chat?state=handoff-declined", label: "S14 Your turn · not now" },
  { href: "/chat?autoplay=handoff-declined", label: "S14 Your turn · not now (the morph)" },
  { href: "/chat?state=handoff-again", label: "S14 Your turn · asked again (the check wasn’t done)" },
];
