/**
 * Real browser tasks on the chat's browser screens: the tasks this device has seen (core/browser/tasks.ts) and their live views
 * (core/browser/views.ts), for the chat that is linked. The card, the hand-over and the full view are the same screens the sample chat
 * shows; this is what they read and do when the task is a real one.
 *
 *   const unlink = linkBrowser(chat, mirror);   // features/chat/link.ts, beside the chat's own mirror
 */

import type { ViewOffer } from "@sylo/protocol/client/session";
import { appPresence } from "@/core/app-presence-platform";
import { handBackFromView } from "@/core/browser/hand-back";
import { keepFrameFrom } from "@/core/browser/last-frames";
import { liveTrace, traceChat } from "@/core/browser/live-trace";
import { hearRun } from "@/core/browser/queue";
import { requestStill } from "@/core/browser/stills";
import { BrowserTasks, waitingForBrowser } from "@/core/browser/tasks";
import { onThumbDemand, thumbHolds } from "@/core/browser/thumbs";
import { appFront } from "@/core/browser/thumbs-front";
import { BrowserViews } from "@/core/browser/views";
import type { ChatStore as CoreChat } from "@/core/chat/store";
import { buildSettings } from "@/core/config/build-settings";
import { readLastFrame } from "@/core/last-frame-platform";
import { newId } from "@/core/platform/random";
import type { PayCore } from "@/core/vault/pay-core";
import type { SigninCore } from "@/core/vault/signin-core";
import { isPayRun } from "@/features/sylo/pay-runs";
import { useSession } from "@/session/session";
import { useRuns } from "../../../things/run-link";
import { deliverCopy } from "../takeover/copied";
import { writeToClipboard } from "../takeover/write";
import { followRuns } from "./follow-runs";
import { NO_PAYS, type PlacedPays, payPlacer, usePayPicks } from "./pays";
import { framesFromStats, viewPeer } from "./peer";
import { pictureAddress, pictureThumbs } from "./pictureThumb";
import { NO_SIGNINS, type PlacedSignins, signinPlacer } from "./signins";
import { viewSocket } from "./socket";
import { canStream } from "./stream-support";
import { reportViewDrive, reportViewTiming } from "./timing";

interface Linked {
  readonly chat: CoreChat;
  readonly tasks: BrowserTasks;
  readonly views: BrowserViews;
  /** The sign-in cards on the tasks' rows, placed as the tasks and the sign-in requests last stood. */
  signins(): PlacedSignins;
  /** The payment cards on the tasks' rows, placed as the tasks, the payment requests and the cards picked last stood. */
  pays(): PlacedPays;
}

let linked: Linked | null = null;
/** Each chat's tasks, kept when the same chat is linked again (the window moving between its phone and desktop shells links it anew). */
const kept = new WeakMap<CoreChat, BrowserTasks>();

/** Links `chat`'s browser tasks; `changed` draws the chat again when one changes. Returns the unlink. */
export function linkBrowser(chat: CoreChat, changed: () => void): () => void {
  let tasks = kept.get(chat);
  if (!tasks) {
    tasks = new BrowserTasks();
    kept.set(chat, tasks);
  }
  tasks.listedBy((runId) => useRuns.getState().book.going.some((run) => run.runId === runId));
  const unfollowRuns = followRuns(chat, tasks);
  const views = new BrowserViews(chat, {
    socket: viewSocket,
    // the person's own Chrome's last picture stands in for a still on the screens that list the task, as the cloud box's still does
    picture: pictureThumbs(),
    peer: viewPeer,
    awake: appPresence.now,
    hidden: appPresence.isHidden,
    shown: (listener) =>
      appPresence.subscribe((event) => {
        if (event === "front" || event === "back") {
          listener();
        }
      }),
    holding: appPresence.recheck,
    // the phone's last frame of a live stream is kept as it leaves, for the screen that comes back to a view lost while the app was away (memory only)
    keepFrame: keepFrameFrom(readLastFrame, Date.now, isPayRun, liveTrace, pictureAddress),
    trace: liveTrace,
    gone: (runId) => tasks.gone(runId),
    newId,
    // What the page copied in the moment after the person's own tap or key while this device holds the browser: this device's clipboard, as a person's copy is.
    clipboard: (copy) => void deliverCopy(copy, writeToClipboard),
    direct: localBox,
    framesFromStats,
    // A window with no WebRTC (the Linux app's web view) watches the cloud's browser as pictures the box sends on the view's socket.
    pictures: !canStream,
    report: reportViewTiming,
    drive: reportViewDrive,
    held: (runId) => tasks.get(runId)?.control !== undefined,
    queued: (runId) => waitingForBrowser(tasks.get(runId)),
    // A view the person just left is kept on for a while while the app is in front of a screen that lists tasks (the Computers tab, the task list, a card),
    // where they are likely to open it again; in the background, or on any other screen, it closes after the short linger as before.
    warm: () => appFront.isFront() && thumbHolds() > 0,
    warmChanged: (listener) => {
      const unfront = appFront.subscribe(listener);
      const undemand = onThumbDemand(listener);
      return () => {
        unfront();
        undemand();
      };
    },
    // This device's side of a sealed view of a task in the person's own Chrome, read at each view: it exists once the device is on the account.
    get sealed() {
      return useSession.getState().sealedView;
    },
  });
  // a screen that shows one of its views keeps the app's connection through a short trip to the background (core/app-presence.ts)
  const unkeep = appPresence.keep(() => views.holdsScreen());
  // When the grace ends, however it ends (the native keeper's word, the timer, a connection lost inside it, or nothing held), the views are closed first, while the
  // connection can still carry `view_close`. The edge hands back only a detached lease in the person's own Chrome on it; a cloud box's task the person took control of
  // stays held while they are away (rule 343), so their control is never silently revoked. The chat is let go of after (core/chat/follow-presence.ts).
  const unfarewell = appPresence.beforeAway(() => views.closeAll());
  // As the app goes to the background the page's picture is asked for, while the network is up: it is what the screen stands on, with "Reconnecting", if the
  // view is lost before the person is back (the picture is held in memory only, taskStills.ts).
  const unhide = appPresence.subscribe((event) => {
    if (event === "hidden") {
      // (and a token near its end is renewed now, with the network up, so the return opens its socket at once with one in hand)
      chat.renewAhead();
      // (a spare view socket that was not claimed, and a return that was wanted, are let go: the trip starts over)
      views.hide();
      // (and the frame of each stream that has drawn is read now, while it is alive: the view may be lost before the person is back, views.ts `keepDrawn`)
      views.keepDrawn();
      for (const runId of views.heldRuns()) {
        requestStill(runId, { urgent: true, again: true });
      }
    }
  });
  // the marks of the way back to a live view (core/browser/live-trace.ts): the app's presence, the chat's connection and welcome, and the view's own steps (views.ts)
  // (and `js:free` a turn after the return: its gap from `presence:back` is how busy the JavaScript thread is as the app comes back)
  const unpresence = appPresence.subscribe((event) => {
    liveTrace(`presence:${event}`);
    if (event === "back") {
      // the chat's connection is made again in this same tick: a cloud view that was live and shown gets its spare socket now, so its setup runs under the chat's
      views.resume();
      setTimeout(() => liveTrace("js:free"), 0);
    }
  });
  const untrace = traceChat(chat, liveTrace);
  const unhear = chat.onRuns((event) => hearRun(tasks, views, event));
  const unchange = tasks.subscribe(changed);
  // the session's sign-in requests (session/SessionBridge.tsx), heard for as long as this chat is linked
  const placer = signinPlacer();
  let core: SigninCore | undefined;
  let unhearSignins = () => {};
  const follow = (next: SigninCore | undefined) => {
    if (next === core) return;
    unhearSignins();
    core = next;
    unhearSignins = core?.subscribe(changed) ?? (() => {});
    changed();
  };
  follow(useSession.getState().signins);
  const unfollow = useSession.subscribe((s) => follow(s.signins));
  // the session's payment requests, and the card the person picks for each, the same way
  const payer = payPlacer();
  let pays: PayCore | undefined;
  let unhearPays = () => {};
  const followPays = (next: PayCore | undefined) => {
    if (next === pays) return;
    unhearPays();
    pays = next;
    unhearPays = pays?.subscribe(changed) ?? (() => {});
    changed();
  };
  followPays(useSession.getState().pays);
  const unfollowPays = useSession.subscribe((s) => followPays(s.pays));
  const unhearPicks = usePayPicks.subscribe(changed);
  const own: Linked = {
    chat,
    tasks,
    views,
    signins: () => (core === undefined ? NO_SIGNINS : placer.place(core.getSnapshot(), tasks.tasks)),
    pays: () => (pays === undefined ? NO_PAYS : payer.place(pays.getSnapshot(), tasks.tasks, usePayPicks.getState())),
  };
  linked = own;
  tellLinked();
  return () => {
    unkeep();
    unfarewell();
    unhide();
    unpresence();
    untrace();
    unfollowRuns();
    unhear();
    unchange();
    unfollow();
    unhearSignins();
    unfollowPays();
    unhearPays();
    unhearPicks();
    views.dispose();
    if (linked === own) {
      linked = null;
      tellLinked();
    }
  };
}

/**
 * A local build's view of a box in Docker: the edge on this machine offers a placeholder relay on the loopback with nothing behind it, so
 * the stream comes straight from the box. Any other build, and any other offer, reaches the box through the relay alone (rule 339).
 */
function localBox(offer: ViewOffer): boolean {
  const env = buildSettings().env;
  const isLocal = env === undefined || env === "" || env === "local";
  return isLocal && offer.ice.every((server) => server.urls.every((url) => /^turns?:127\.0\.0\.1[:?]/.test(url)));
}

export function liveBrowser(): Linked | null {
  return linked;
}

const linkListeners = new Set<() => void>();

function tellLinked(): void {
  for (const listener of [...linkListeners]) listener();
}

/** Calls `listener` when a chat's browser tasks are linked or unlinked: a reader that subscribed before the link began hears the tasks that start later. */
export function onBrowserLinked(listener: () => void): () => void {
  linkListeners.add(listener);
  return () => linkListeners.delete(listener);
}

/** The person takes the task's browser over (rule 341): asked for on its view, which the full view opening right after keeps. */
export function takeWheelLive(runId: string) {
  const views = linked?.views;
  if (!views) return;
  const handle = views.use(runId);
  handle.take();
  handle.release();
}

/**
 * A screen whose task waits behind another task in the person's hands on this device (the lease, core/browser/views.ts): that task is handed back, and this one
 * plays, or is taken too when `take`. Asked for by a tap whose words say it, so nothing is handed back without the person's own press. With nothing in the way
 * it is the plain take, or nothing for a plain watch (the view streams by itself).
 */
export function handBackFor(runId: string, take: boolean) {
  const live = linked;
  if (!live) return;
  const other = live.views.handsBlocking(runId);
  if (other === undefined) {
    if (take) takeWheelLive(runId);
    return;
  }
  if (take) live.views.takeWhenFree(runId);
  handBackLive(other, undefined);
}

/**
 * The person's tap on "Hand back and take" arrived at this task's full view (`control=switch`): the task in their hands is handed back, and the screen takes this one the
 * moment its view is free of those hands. Returns whether a task was in the way (and is on its way back); with none, the plain take is the caller's.
 */
export function handBackOthers(runId: string): boolean {
  const live = linked;
  const other = live?.views.handsBlocking(runId);
  if (live === null || other === undefined) return false;
  handBackLive(other, undefined);
  return true;
}

/**
 * The person hands the browser back (rule 341). A note they wrote for your Sylo goes after it as their own message to the task: what they
 * typed into the page never does.
 */
export function handBackLive(runId: string, note: string | undefined, asked = false) {
  const live = linked;
  if (!live) return;
  const task = live.tasks.get(runId);
  const words = note?.trim() || undefined;
  // once a hold, and only one this device's view holds or asked for: another device driving is that device's to hand back
  if (task === undefined || !handBackFromView(live.tasks, live.views, runId, words, asked)) return;
  if (!words) return;
  // after the task has its browser back, so the note reaches it as the person's message and not as the answer to its hold (rule 343)
  const thread = task.thread;
  const send = () => live.chat.steer(runId, words, thread === undefined ? {} : { thread });
  const stop = live.tasks.subscribe(() => {
    if (live.tasks.get(runId)?.control === undefined) {
      stop();
      clearTimeout(timer);
      send();
    }
  });
  const timer = setTimeout(() => {
    stop();
    send();
  }, NOTE_WAIT_MS);
}

/** How long a note waits for the task to have its browser back before it goes anyway, as words that hand it back (rule 343). */
const NOTE_WAIT_MS = 10_000;

/**
 * "Not now" on any card a task waits on (a hand-over, a sign-in, a payment) stops the task (rule 342), as the card then says ("You said not now.
 * Sylo stopped here."), so the task never asks for the same step again; the person asks again when they want it. `askId` names the hand-over the
 * card is, else the task's latest open one stands for it. A browser opened for them closes the same way (rule 505).
 *
 * A sign-in or payment card's decline is itself the decision: your Sylo ends that wait when it takes the decline (`serverStops`), so nothing else
 * is sent, and the card never leaves a request declined with its task still waiting. A bare hand-over has no request to decline, so its stop is
 * sent, and kept by the session until your Sylo has it, for as long as that same hand-over shows.
 */
export function declineAsk(runId: string, askId?: string, serverStops = false) {
  if (!linked) return;
  const { tasks, chat } = linked;
  const open = askId ?? tasks.get(runId)?.asks.findLast((each) => each.answer === undefined)?.id;
  if (open !== undefined) tasks.declined(runId, open);
  if (!serverStops) chat.declineRun(runId);
}

/** "Not now" on a hand-over card: `declineAsk` for the hand-over `askId`. */
export function declineHandover(runId: string, askId: string) {
  declineAsk(runId, askId);
}
