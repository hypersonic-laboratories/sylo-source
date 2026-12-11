/** What a live picture's box shows over its stream until the stream's first frame plays. */
import { t } from "@lingui/core/macro";
import type { PeerStream } from "@/core/browser/neko";
import type { ViewState } from "@/core/browser/views";
import { type Holder, heldElsewhereText, heldElsewhereWord } from "../../../../core/browser/holder";
import { KEPT_FRAME_MS } from "../../../../core/browser/last-frames";
import { chromeNamed } from "../../../../core/browser/names";
// relative: the app's tests run this without the bundler's `@/` paths
import { type BrowserTask, waitsOnVault } from "../../../../core/browser/tasks";
import { SIGNED_IN_WITH_VAULT, UPDATE_EXTENSION } from "../../../../core/browser/views";
import { SETTLE_MS } from "./pictureLayers";

/** Connecting (with its spinner), unavailable, only on a full device (a browser's view your Sylo turned down, rule 729), or nothing: the picture plays. */
export type StageWait = "connecting" | "unavailable" | "device" | "chrome" | "biometric" | "biometric-key" | "idle" | "queued" | "needs" | undefined;

/**
 * What an idle stage says while the person has another task's browser in their hands on this screen: which task, and what the button under it does (it hands
 * that one back first, so nothing is taken from them without their tap). `other` is the held task's own title, when this device has it.
 */
export function handsWaitText(other: string | undefined): string {
  const which = other === undefined || other.trim() === "" ? t`another task` : `“${other.trim()}”`;
  return t`You have control of ${which}. Watching or taking this one hands it back first.`;
}

/** The idle stage's button while the person's hands are full: it hands the other task back, then plays this one. */
export const HANDS_WATCH_LABEL = () => t`Hand back and watch`;

/** What Take control says while the person's hands are full on this screen: one tap hands the other task back and takes this one. */
export const HANDS_TAKE_LABEL = () => t`Hand back and take`;

export { heldElsewhereText, heldElsewhereWord };

/**
 * Who holds a task's browser, from this screen's side. `here`: this screen's view holds it, or asked to. `elsewhere`: the run names another screen as its holder. `lost`: the run
 * names this screen and no view of it is driving (the app started again, a view was left): Hand back, and Take control again. `none`: nobody holds it, or it is not known yet
 * (a view still on its way). The holder is the run's own word (core/browser/holder.ts `holderOf`), the same after a reload and once the holding view has ended; only a hold that
 * names no screen (an older edge) falls back to what this view saw: the box naming another session, or the view waiting behind a task in this screen's hands.
 */
export type Hold = "here" | "elsewhere" | "lost" | "none";

export function holdOf(state: Pick<ViewState, "holdsControl" | "wantsControl" | "heldElsewhere" | "phase">, holder: Holder): Hold {
  if (state.holdsControl || state.wantsControl) {
    return "here";
  }
  if (holder === "none") {
    return "none";
  }
  if (holder === "other") {
    return "elsewhere";
  }
  if (holder === "unknown" && (state.heldElsewhere === true || state.phase === "idle")) {
    return "elsewhere";
  }
  return state.phase === "opening" || state.phase === "connecting" ? "none" : "lost";
}

/** The header's word for where the task stands: the run's "You have control" is not said of a task another screen of the person holds. */
export function statusFor(status: string, hold: Hold): string {
  return hold === "elsewhere" && status === t`You have control` ? heldElsewhereWord() : status;
}

/**
 * The takeover's one line of news under its header, in whole words (never cut to the header's width): the person's own notice of a take that gave nothing, else that
 * control moved to another screen (ahead of the line for a hold the edge ended), else that Sylo has the browser again, else that another screen holds the task.
 */
export function takeoverNote(p: {
  readonly notice: string | undefined;
  readonly movedAway: boolean | undefined;
  readonly tookBack: boolean | undefined;
  readonly elsewhere: boolean;
  readonly sylo: string;
}): string | undefined {
  if (p.notice !== undefined) return p.notice;
  if (p.movedAway === true) return CONTROL_MOVED_TEXT();
  if (p.tookBack === true) return tookBackText(p.sylo);
  return p.elsewhere ? heldElsewhereText() : undefined;
}

/**
 * What the stage says when the view is not there: a person's own Chrome says so by name, since its link to your Sylo is what is gone, and says what
 * to do. The name is the one the header gives ("Chrome on Mac"), whether the sealed view had started (`sealedTo`) or was turned down before it did (`chrome`).
 */
export function unavailableText(state: Pick<ViewState, "sealedTo" | "code" | "endedBecause"> & { readonly chrome?: string | undefined }): string {
  const name = state.sealedTo !== undefined ? chromeNamed(state.sealedTo) : state.chrome;
  if (name === undefined) {
    return t`The live view isn’t available right now.`;
  }
  // this browser's own grant carries no `view`: signing in again is what fixes it. A task that signed in with the Vault is a different thing, and says so.
  if (state.code === "no_view") {
    return signInAgainText(name);
  }
  if (state.code === SIGNED_IN_WITH_VAULT) {
    return VAULT_SIGNIN_TEXT();
  }
  if (state.code === "device_required") {
    return t`The live view isn’t available right now.`;
  }
  // Their Chrome's own reasons (the client protocol, rule 338): each is a plain line, and the button under it asks again.
  if (state.code === "no_window") {
    return t`Sylo has no window open in ${name} right now.`;
  }
  // (the edge opens the task's page again before it gives up on a window that has no tab, so this is a page that could not be opened, not a view turned away)
  if (state.code === "chrome_refused") {
    return t`Couldn't open the task's page in ${name}.`;
  }
  // Your Sylo turns a view of their Chrome down as `unavailable` only while that Chrome is linked (an unlinked one is `chrome_offline`): its link is not what failed
  if (state.code === "unavailable") {
    return chromeLinkedText(name);
  }
  // Chrome is not connected to your Sylo now: the view is asked for again by itself when it is back (the edge says so), and the button asks at once
  if (state.code === "chrome_offline") {
    return t`Waiting for ${name}. This opens by itself when Chrome is back.`;
  }
  // Why the view ended, when the edge said (client protocol, rule 343): the person closed the task's window, or Chrome itself was closed. Anything else that
  // ended a view is a link that was lost.
  if (state.code === undefined && state.endedBecause === "window_gone") {
    return windowGoneText(name);
  }
  if (state.code === undefined && state.endedBecause === "chrome_exit") {
    return chromeExitText(state);
  }
  const lost = t`Lost the connection to ${name}.`;
  return state.code === UPDATE_EXTENSION ? `${lost} ${UPDATE_EXTENSION_TEXT()}` : `${lost} ${RECONNECT_TEXT()}`;
}

/** What a view says when their Chrome is linked but the view of it did not start (a call lost as the link blinked, a Chrome with every view in use): the button asks again. */
export function chromeLinkedText(name: string): string {
  return `${name} is connected, but the view didn’t start.`;
}

/**
 * What a view says when the task's window has no tab in their Chrome: plain, and it blames nobody (a tab can close for many reasons); Watch again opens the page again.
 * `name` is "Chrome on Mac" or "your Chrome".
 */
export function windowGoneText(name: string): string {
  return t`The task's page isn't open in ${name} now. Watch again to open it.`;
}

/**
 * What a view says when their Chrome was closed (client protocol, rule 343): the view is asked for again by itself, so the line promises that and no more. It names
 * the computer the way the device list does ("Mac"), and says only "Chrome" where the name is not known.
 */
export function chromeExitText(state: Pick<ViewState, "sealedTo"> & { readonly chrome?: string | undefined }): string {
  const label = (state.sealedTo ?? state.chrome?.replace(/^Chrome on /, "") ?? "").trim();
  const known = label !== "" && label !== "your Chrome";
  return known ? t`Chrome was closed on ${label}. This opens by itself when Chrome is back.` : t`Chrome was closed. This opens by itself when Chrome is back.`;
}

/** The line added when the person's Chrome cannot be reached: it is closed, asleep or offline, and watching starts again when it is back. */
export const RECONNECT_TEXT = () => t`Check that Chrome is open there, then watch again.`;

/** The line added when the person's Chrome is online and answers no offer: its extension is older than watching without a fingerprint. */
export const UPDATE_EXTENSION_TEXT = () => t`Update Sylo in Chrome to watch here.`;

/** What the stage says when no picture came in time: it is not left on "Connecting"; the button under it asks again. */
export const STUCK_CONNECT_TEXT = () => t`Can't show the browser right now.`;

/** The button under those words, which asks for the view again. */
export const WATCH_AGAIN_TEXT = () => t`Watch again`;

/** The button a task that waits on the person has when its page is not showing: it opens the page it was last on again, in its own tab (the view's own `watch`). */
export const REOPEN_TEXT = () => t`Reopen page`;

/** What a task that waits on the person says under its ask while its page is on its way. */
export const OPENING_PAGE_TEXT = () => t`Opening the page…`;

/** What it says under its ask when the page is not showing and nothing more specific is known. */
export const PAGE_NOT_SHOWING_TEXT = () => t`The page isn’t showing right now.`;

/**
 * Whether a view that is not on screen can be asked for again with the page it was last on: it has no stream and it ended or was turned down (the view's own
 * `watch` takes it from there, and starts the asks afresh even while it is asking by itself). The one test the "needs you" stage reads its Reopen button by: a view
 * that is still being asked for (opening, connecting) is on its way and takes no press.
 */
export function needsCanReopen(state: Pick<ViewState, "phase" | "stream" | "code" | "retrying"> & { readonly firstFrame?: boolean }): boolean {
  // (a view your Sylo turned down for a full device, `device_required`, is turned down again by a press: no button for it)
  return state.stream === undefined && (state.phase === "refused" || state.phase === "ended") && state.code !== "device_required";
}

/** What the "needs you" stage says under what the person is asked, about its page: on its way, or not showing and why when Chrome says. */
export function needsPageText(
  state: Pick<ViewState, "phase" | "stream" | "retrying" | "sealedTo" | "code" | "endedBecause"> & { readonly chrome?: string | undefined },
): string {
  if (state.retrying === true || !needsCanReopen(state)) return OPENING_PAGE_TEXT();
  return state.code === "chrome_offline" ? unavailableText(state) : PAGE_NOT_SHOWING_TEXT();
}

/** What a held preview says: the view of a task in the person's own Chrome opens when they press Watch, never by itself. */
export const HELD_WAIT_TEXT = () => t`Tap Watch to see this page.`;

/** What the wait says while the stream's first frame is on its way, over the bones of a browser (the card's box and the full view's alike). */
export const CONNECTING_WAIT_TEXT = () => t`Connecting to the browser…`;

/** What the wait says once the first frame has taken longer than usual: true (it is still trying) and calm (nothing is wrong yet, and nothing is asked of the person). */
export const SLOW_CONNECT_TEXT = () => t`Still connecting. The live view can take a moment to start.`;

/**
 * What the wait says where this window cannot stream (stream-support.ts) and the box sends it no pictures either (`ViewState.noPictures`: an older box
 * ignores the ask for them): true, and it says where the view does work, never "connecting" forever.
 */
export const NO_STREAM_TEXT = () => t`This window can't show the live view. Watch it on your phone, or at sylo.im in a browser.`;

/**
 * The words of a view that is connecting: the plain ones, or the slow ones once it has taken longer than usual; or, when this window asked the box for
 * pictures (it has no WebRTC) and the box sent none, that it can't show the view.
 */
export function connectingWords(slow: boolean, noPictures: boolean = false): string {
  return noPictures ? NO_STREAM_TEXT() : slow ? SLOW_CONNECT_TEXT() : CONNECTING_WAIT_TEXT();
}

/** What a view that is paused says over its last picture while the browser's link is down: the view is kept, and moves again when the browser is back. */
export const RECONNECTING_TEXT = () => t`Reconnecting…`;

/** How long the words for an input that did not land stay over the picture: long enough to read, short enough that a later tap that does land is not told off for it. */
export const INPUT_NOTE_MS = 4_000;

/**
 * What the screen says of the person's last tap, word or key when it did not land in their own Chrome (`ViewState.input`): none when it landed or there is no answer to
 * speak of. Said of the input, not the page: the page's own state (reconnecting, waiting for a picture) has its own words and wins when it stands.
 * Only a note that knows nothing of the input was sent asks for another go (`not_held`, `stale`): `failed` may be an input that went in part and `silent` one that may
 * still land (a size change, a picture, a busy page), so neither tells the person to repeat it, which could type a word or send a form twice.
 */
export function inputWords(input: ViewState["input"]): string | undefined {
  switch (input?.result) {
    case "not_held":
      return t`You don't have control of the browser now.`;
    case "stale":
      return t`The page changed before that landed. Try again.`;
    case "failed":
      return t`Chrome didn't take that.`;
    case "silent":
      return t`Chrome hasn't answered that yet.`;
    default:
      return undefined;
  }
}

/** How long a view reconnects before its words say it is taking a while. */
export const RECONNECT_LONG_MS = 20_000;

/** What the wait says once the person's own hold has been reconnecting for `RECONNECT_LONG_MS`: true (the hold stands at the edge) and calm. */
export const STILL_RECONNECTING_HOLD_TEXT = () => t`Still reconnecting. You still have control.`;

/** The words of a view that is reconnecting with the last holder: the plain ones, or, after a long wait while the person holds the browser, that they still do. */
export function reconnectingWords(holds: boolean, long: boolean): string {
  return holds && long ? STILL_RECONNECTING_HOLD_TEXT() : RECONNECTING_TEXT();
}

/**
 * The words of a view that is on its way (`stageWait` "connecting"): a view the phone asks for again after it was live says it is reconnecting, never the words of a
 * first start; any other is `connectingWords`. `long`: it has been reconnecting for `RECONNECT_LONG_MS`.
 */
export function waitWords(state: Pick<ViewState, "reconnecting" | "holdsControl" | "noPictures">, slow: boolean, long: boolean): string {
  return state.reconnecting === true ? reconnectingWords(state.holdsControl, long) : connectingWords(slow, state.noPictures === true);
}

/** Whether the header shows the person's hold (its title, and Hand back): this view drives, or the run is held; not in the render where the view says the hold ended. */
export function holdShown(state: Pick<ViewState, "tookBack">, driving: boolean, held: boolean): boolean {
  return state.tookBack !== true && (driving || held);
}

/**
 * What the header's title says of the person's hold, or undefined when it keeps the task's own title: "You have control" whenever the header shows the hold, "Taking control…"
 * while this view is still being given the page. The header's second line reads the same fact (`headerSub` `driving`): where the title says it, the line names the task and its site
 * and says nothing of the hold again, so a screen that holds the task but is not driving it (after a reload: Take control again) shows its task once and the hold once.
 */
export function holdTitle(state: Pick<ViewState, "tookBack" | "holdsControl" | "settling">, driving: boolean, held: boolean): string | undefined {
  if (!holdShown(state, driving, held)) return undefined;
  return driving && (!state.holdsControl || state.settling === true) ? t`Taking control…` : t`You have control`;
}

/** The one line the viewer says when a hold the person had really ended: Sylo has the browser again, and Take control is there. */
export function tookBackText(name: string): string {
  return t`${name} has the browser again.`;
}

/** The one line the viewer says when this screen held the browser and another of the person's screens took it: Take control is there, and nothing is handed back from here. */
export const CONTROL_MOVED_TEXT = () => t`Control moved to another screen.`;

/** What the wait says while the task is queued, before it has a browser. */
export const QUEUED_WAIT_TEXT = () => t`Waiting for the browser…`;

/** What the stage says while the task waits on the person, not on a browser: the chat card's own words ("Needs you"), with the name they gave their Sylo. */
export function needsYouText(name: string): string {
  return t`${name} needs you`;
}

/**
 * What the wait says when the view needs a full device: the cloud's browser while a device's Vault sign-in is filled into it, whose page shows what was
 * typed (rule 729). It is a wait that needs nothing of the person, so it says so, and it never sends them to another screen.
 */
export const DEVICE_WAIT_TEXT = () => t`Signing in with your Vault. Nothing for you to do.`;

/**
 * What a browser's web login says of a task in the person's own Chrome with a sign-in on its page (the edge's reason `fill`): the page then shows what was
 * typed, so a browser may not watch it (client protocol, rule 729). It names no device that is not the one in use, and signing in again changes nothing, so it never says to.
 */
export const VAULT_SIGNIN_TEXT = () => t`This page has a sign-in on it, so it isn't shown while Sylo signs in.`;

/**
 * What a browser's web login says when it can't watch the person's own Chrome: its login was made before a browser could, so it carries no right to
 * watch (crypto objects spec, rule 287), and the edge turns its view down `device_required` with the reason `no_view` (client protocol, rules 338 and 766).
 * Signing in again, on a device that can write the new login, is what fixes it.
 */
export function signInAgainText(name: string): string {
  return t`Sign out and sign in again on this browser to watch ${name}.`;
}

/** What the wait says when this phone has no fingerprint or face unlock set up, which watching a task in the person's own Chrome needs. */
export const BIOMETRIC_WAIT_TEXT = () => t`Set up a fingerprint or face unlock on this phone, then sign out and sign in again on it, to watch Chrome.`;

/**
 * What the wait says when this phone has a fingerprint or face unlock but its key for it stopped opening (the fingerprints changed since this
 * phone joined): a phone's keys are made when it joins, so signing in again on it is what makes a new one.
 */
export const BIOMETRIC_KEY_WAIT_TEXT = () => t`This phone’s fingerprint or face unlock changed. Sign out and sign in again on this phone to watch Chrome.`;

/**
 * Whether the view's sealed picture is drawn: while the view is live, or reconnecting with the last holder (a view lost under a hold the edge keeps keeps its last
 * picture, dimmed, until the next one). A view that ENDED draws none, whatever the state holds: the last frame of a page can show what the person typed (a card's
 * number and code), so the ended screen is a neutral box and the words of the reason.
 */
export function picturePlays(state: Pick<ViewState, "picture" | "phase" | "reconnecting">): boolean {
  return state.picture !== undefined && (state.phase === "live" || state.reconnecting === true);
}

/** Why the picture on screen is dimmed: the view's link is down or being served again (`reconnecting`), or the page's pictures stopped coming (`waiting`). */
export type PictureDim = "reconnecting" | "waiting" | undefined;

/**
 * Whether the sealed picture on screen is the page as it is now, and if not, why. One pure function of the view's current evidence, so no screen keeps a
 * flag of its own that a new connection leaves standing: the link (`reconnecting`: the phone's or the browser's link is down or being served again until the
 * first picture of the view that answers; `away`: the edge says the browser's link is down), and the pictures of the stream attached now (`stale`: none came for
 * a while, or the extension dropped an input made on a page that has since changed; the stream clears it with each picture and a new stream starts without it).
 */
export function pictureDim(state: Pick<ViewState, "picture" | "phase" | "reconnecting" | "away" | "stale">): PictureDim {
  if (!picturePlays(state)) {
    return undefined;
  }
  if (state.reconnecting === true || state.away === true) {
    return "reconnecting";
  }
  return state.stale === true ? "waiting" : undefined;
}

/**
 * Whether the screen takes the person's touches for the page: they hold the browser and the view is live under them, with its pictures coming (`pictureDim`).
 * While the link is being served again, the pictures wait, or the hold's first picture has not come (`settling`), a touch would be dropped on its way, so the screen takes
 * none and says why; once this holds, every tap goes to the page.
 */
export function takesTouches(
  state: Pick<
    ViewState,
    "holdsControl" | "phase" | "stream" | "firstFrame" | "picture" | "code" | "retrying" | "chrome" | "reconnecting" | "away" | "stale" | "settling"
  >,
  played: PeerStream | undefined,
): boolean {
  return state.holdsControl && state.settling !== true && state.phase === "live" && pictureDim(state) === undefined && stageWait(state, played) === undefined;
}

/**
 * What a dimmed picture says over itself: the plain words of its cause; and, once the person's hold has stood a long while with the link down (`long`, timed from the
 * first sign of the loss), that they still have it. A picture that only waits (the link not known to be down) keeps its own words however long.
 */
export function dimWords(dim: Exclude<PictureDim, undefined>, holds: boolean, long: boolean): string {
  if (dim === "waiting") {
    return WAITING_PAGE_TEXT();
  }
  return reconnectingWords(holds, long);
}

/** Whether the view is off: reconnecting, or showing a dimmed picture. It holds through the steps of one loss (silent pictures, the browser's link away, the phone's own link closed). */
export function viewOff(state: Pick<ViewState, "picture" | "phase" | "reconnecting" | "away" | "stale">): boolean {
  return state.reconnecting === true || pictureDim(state) !== undefined;
}

/** What a picture says while the page's pictures have stopped coming and the browser's link is not known to be down. */
export const WAITING_PAGE_TEXT = () => t`Waiting for the page…`;

/**
 * Whether a frame of the page is on screen to take control of: the view is live and its first picture or video frame arrived. Take control is offered only
 * then, never over a picture that is still on its way, a connection that was lost or a window that is not there.
 */
export function hasFrame(
  state: Pick<ViewState, "phase" | "stream" | "firstFrame" | "picture" | "code" | "retrying" | "chrome" | "reconnecting">,
  played: PeerStream | undefined,
): boolean {
  return state.phase === "live" && stageWait(state, played) === undefined;
}

/**
 * What a view that stopped driving does about it. `release`: the press that waited for control is let go of (it would hold every other task's screen),
 * when the view is open and still asks for control it does not hold. `notice`: the person is told "Couldn't take control", only when this view never held
 * the browser during the take (`held`): a view that held it and was taken back from (the task answered in words, a hand-back from another device) says
 * nothing, as does the person's own hand-back (no control is asked for) and a view that closed.
 */
export function takeEnded(p: {
  readonly live: boolean;
  readonly closed: boolean;
  readonly wantsControl: boolean;
  readonly holdsControl: boolean;
  readonly held: boolean;
}): { readonly release: boolean; readonly notice: boolean } {
  const release = p.live && !p.closed && p.wantsControl && !p.holdsControl;
  return { release, notice: release && !p.held };
}

/**
 * Whether the view has nothing to take over: no stream will come because it needs a full device (a browser's web login, which holds no key) or this
 * phone's own biometric check. Its screen offers no Take control then: a press would do nothing.
 */
export function noViewToTake(state: Pick<ViewState, "phase" | "code">): boolean {
  return (
    (state.phase === "refused" && state.code === "device_required") ||
    state.code === "no_biometric" ||
    state.code === "no_key" ||
    state.code === "no_view" ||
    state.code === SIGNED_IN_WITH_VAULT
  );
}

/**
 * Whether the person holds the browser (`held`, from the edge, which keeps the hold when a view ends) while this view has no stream up to take it over
 * through: the view was lost, or is being opened again. Hand back stays, as it is what lets the task go on, but "Take control again" is not offered
 * until the stream is back, so the header never offers a control the picture under it cannot give.
 */
export function holdWithoutView(state: Pick<ViewState, "phase">, held: boolean): boolean {
  return held && state.phase !== "live";
}

/**
 * Whether the task waits on a request only a full device's Vault answers while this is a browser's web login, which holds no key (client protocol,
 * rules 729 and 915): the person can watch, and a device of theirs that holds the Vault finishes the step, so no Take control is offered for it. What is
 * said of it (quiet at Transcendence, or the device he is using) is cards/browser/vault-step.ts's.
 */
export function vaultOnPhone(task: Pick<BrowserTask, "asks" | "ended"> | undefined, companion: boolean): boolean {
  return companion && waitsOnVault(task);
}

/**
 * The wait over a view in `state`: until a stream exists and its first frame played, told by the view on phones (`firstFrame`) and by the
 * `<video>` on the web (`played`, the stream whose frame it showed). A stream that came since is waited for again. `queued`: the task is in line for
 * a browser; `needsYou`: it waits on the person, so no browser is coming and no spinner is drawn.
 */
export function stageWait(
  state: Pick<ViewState, "phase" | "stream" | "firstFrame" | "picture" | "code" | "retrying" | "chrome" | "reconnecting">,
  played: PeerStream | undefined,
  queued = false,
  needsYou = false,
): StageWait {
  // A sealed view has no stream: its first picture is its first frame.
  if (picturePlays(state)) {
    return undefined;
  }
  if (state.stream !== undefined && (state.firstFrame || played === state.stream)) {
    return undefined;
  }
  // another task streams: this one keeps its still, and its Watch plays it
  if (state.phase === "idle") {
    return "idle";
  }
  if (state.phase === "refused" && state.code === "device_required") {
    // the person's own Chrome (its name is set when its view is turned down) is not the cloud's browser: this browser's login can't watch it, and says so
    if (state.chrome !== undefined) {
      return "chrome";
    }
    // "Nothing for you to do" is true only while the Vault signs in: a task that stopped on a check for people, or asks anything else of the person, says that
    return needsYou ? "needs" : "device";
  }
  // a login that can't watch the person's own Chrome, or a task there that signed in with the Vault: the words say which, and there is no Watch again
  if (state.phase === "refused" && (state.code === "no_view" || state.code === SIGNED_IN_WITH_VAULT)) {
    return "chrome";
  }
  if (state.code === "no_biometric") {
    return "biometric";
  }
  if (state.code === "no_key") {
    return "biometric-key";
  }
  // A view that was live and is lost (the app went to the background and the system took its network, or the connection dropped) is reconnecting, and that is
  // what it says over the page's last still: never the blank stage of a first start, and never "needs you", which is for a view that was not live in this
  // screen's life (a person who just left the page and came back must not be told the task needs them because the picture is a moment away).
  if (state.reconnecting === true && state.stream === undefined) {
    return "connecting";
  }
  // a task still waiting for a browser has none to connect to, whether its view is being asked for, asked for again or turned down: it says it waits,
  // the same cold, warm and whichever way the view stands
  if (
    queued &&
    state.stream === undefined &&
    (state.phase === "opening" || state.phase === "connecting" || (state.phase === "refused" && state.code === "unavailable"))
  ) {
    return "queued";
  }
  // a task that waits on the person has no browser coming for them to wait for: it says so, the same cold, warm and whichever way the view stands,
  // a view being asked for again through a dropped link included (one calm thing from the last picture to the next, never "lost" in between)
  if (
    needsYou &&
    state.stream === undefined &&
    (state.retrying === true ||
      state.phase === "opening" ||
      state.phase === "connecting" ||
      (state.phase === "refused" && (state.code === "unavailable" || state.code === "chrome_offline")))
  ) {
    return "needs";
  }
  // A view that is being asked for again says it is connecting, whichever way it stands meanwhile: ended with its link, turned down for a moment (a box
  // still starting, a person's own Chrome whose link has not come back), or waiting for the device's own connection to take views again. `retrying`
  // holds from the end of a view to its next one, and clears when the asks run out, so the stage has one calm thing to say through a drop and never
  // reads "lost" in between. It is the whole test: the phase and the code it stands at say nothing more about a view that is on its way.
  if (state.retrying === true) {
    return "connecting";
  }
  if (state.phase === "opening" || state.phase === "connecting" || state.phase === "live") {
    return "connecting";
  }
  // any other end of a view stays unavailable, a task that waits or not
  return "unavailable";
}

/**
 * Whether the page is moving on screen: the view is live and a stream's first frame played, or a person's own Chrome's sealed pictures are coming
 * (none has gone stale). A still, the last frame of a view that ended and a connecting box are none of these, so the "Live" marker is drawn only
 * while this holds, with the same word for the cloud's browser and for a person's own Chrome.
 */
export function isLive(
  state: Pick<ViewState, "phase" | "stream" | "firstFrame" | "picture" | "code" | "retrying" | "chrome" | "stale" | "reconnecting" | "away">,
  played: PeerStream | undefined,
): boolean {
  // a person's own Chrome sends its page sealed, a picture each time it changes: while pictures keep coming it is as live as the cloud's video, and the
  // same word says so (it stops saying it the moment they stop, `stale`)
  if (picturePlays(state)) {
    return state.phase === "live" && pictureDim(state) === undefined;
  }
  return state.phase === "live" && state.stream !== undefined && stageWait(state, played) === undefined;
}

/** What a stage paints, in this order: the live video; the phone's kept frame; the page's still; the bones of a browser; nothing (a plain box and its words). */
export type StagePicture =
  | { readonly kind: "video" }
  | { readonly kind: "kept" | "still"; readonly uri: string }
  | { readonly kind: "placeholder" }
  | { readonly kind: "none" };

/**
 * The one rule for what a stage paints under its words. `kept`: the phone's own last frame of a stream that was live (core/browser/last-frames.ts); `still`:
 * the server's small or page still (a fallback).
 * 1. A stream that has drawn is the picture (the native cover keeps its first frame covered).
 * 2. Else the kept frame, whenever one is held and is not older than `KEPT_FRAME_MS`, whichever way the stream stopped and whatever the view's phase while it is asked
 *    for again. Its life is decided in core/browser/last-frames.ts alone (memory, ten minutes, never a pay run, forgotten at the end of the task and at sign-out), so a
 *    page that ended for good has none here: the last frame of a page can show what the person typed.
 * 3. Else the still, when the stream has not drawn.
 * 4. The bones of a browser only for a view that never held a drawn picture on this device (`reconnecting` is the mark of one that was live); a reconnecting view
 *    with no picture at all is a plain box with its words, never the bones of a first start.
 * Neither the kept frame nor a still is ever the Live mark (`isLive` needs the stream and its first frame).
 */
export function stagePicture(
  state: Pick<ViewState, "stream" | "firstFrame" | "reconnecting">,
  pictures: { readonly kept?: { readonly uri: string; readonly at: number } | undefined; readonly still?: string | undefined },
  now: number,
): StagePicture {
  if (state.stream !== undefined && state.firstFrame) {
    return { kind: "video" };
  }
  const { kept } = pictures;
  if (kept !== undefined && now - kept.at <= KEPT_FRAME_MS) {
    return { kind: "kept", uri: kept.uri };
  }
  if (pictures.still !== undefined) {
    return { kind: "still", uri: pictures.still };
  }
  return state.reconnecting === true ? { kind: "none" } : { kind: "placeholder" };
}

/** What a stage does with the live picture it was drawing (StagePage.tsx): draws it, holds the last one drawn a moment (`frozen`), or has none. */
export type LiveLayer = "live" | "frozen" | "none";

/**
 * The one rule for the live picture's layer at the moment a view stops. While pictures play (`plays`) it is drawn. When they stop, the layer that was on
 * screen (`drawn`) stays only while the stage has nothing else of the page to show: the phone's kept frame (`next`, the `stagePicture` kind) is on its way
 * and has not said it loaded (`nextLoaded`), for no longer than `SETTLE_MS` (`since` is when the pictures stopped). ONLY a kept frame freezes it: with a
 * still, the bones, or nothing next (a pay run has no kept frame; a page that ended for good has had it forgotten) the layer goes in the same commit as the
 * pictures, so the last live picture of a page never stays longer than the rule says. Read on every render, so a frame forgotten meanwhile ends the hold at once.
 */
export function liveLayer(p: {
  readonly plays: boolean;
  readonly drawn: boolean;
  readonly next: StagePicture["kind"];
  readonly nextLoaded: boolean;
  readonly since: number;
  readonly now: number;
}): LiveLayer {
  if (p.plays) {
    return "live";
  }
  return p.drawn && p.next === "kept" && !p.nextLoaded && p.now - p.since < SETTLE_MS ? "frozen" : "none";
}

/** How long the picture of a task's page taken as the app went to the background is kept to stand on if the view is lost meanwhile (taskStills.ts holds it in memory). */
export const KEPT_STILL_MS = 10 * 60_000;

/** The page still held for a task (`useRunStill`) as the stage's picture while its view reconnects: the held one, when it is not older than `KEPT_STILL_MS`. */
export function keptStillUri(held: { readonly uri: string; readonly at: number } | "none" | undefined, now: number): string | undefined {
  return held === undefined || held === "none" || now - held.at > KEPT_STILL_MS ? undefined : held.uri;
}

/** Whether the words of a wait are drawn: a closed browser with its last still shows that page and says nothing (the screen's title says it closed). */
export function wordsShow(wait: StageWait | "closed", hasStill: boolean): boolean {
  return wait !== undefined && !(wait === "closed" && hasStill);
}

/** What a picture of the page is called to a screen reader: the person's own Chrome, or (a window with no WebRTC) the cloud's browser. */
export function pictureLabel(state: Pick<ViewState, "sealedTo">): string {
  return state.sealedTo === undefined ? t`The page in the browser` : t`The page in your Chrome`;
}
