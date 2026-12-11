/**
 * LiveBrowserScreen: Sylo's browser, full screen (/browser?turn=<id>, `&control=1` to arrive
 * taking control). Watch it work, take control when only a person can do a step, hand it back
 * with a note, or stop the errand.
 *
 *   ┌──────────────────────────────────────┐
 *   │ (×)        Sylo’s browser            │  title / subtitle: Watching live · Sylo waits while you
 *   │            Watching live             │  drive · Sylo is waiting for you · The browser has closed
 *   │ [🔒 aircanada.com/check-in        ]  │  the address, read-only: domain 600, path tertiary
 *   │ ╭──────────────────────────────────╮ │
 *   │ │ the page sketch, full width,     │ │  watching: Sylo's cursor, ripples, typing; scrolls and
 *   │ │ scrollable                       │ │  follows the cursor down the page
 *   │ ╰──────────────────────────────────╯ │
 *   │ Demo: a sketch of the page; the live stream comes with the pod.
 *   │ [          Take control          ] │  ink, heavy
 *   │ [               Stop               ] │  equal size; only while Sylo is working
 *   └──────────────────────────────────────┘
 *
 *   You have control: the page's controls are live (tap clicks, a box ticks, a field takes the
 *   caret), "Tap to click · Swipe to scroll", the type bar (Tab · Enter · Delete), a note for Sylo
 *   (500 characters at most) and "Hand back to Sylo".
 *
 * - Follows the session, not the turn: the turn in the address is resolved to its browser's session,
 *   and the view always shows the newest turn holding it (KyKu opened "the newest browser").
 * - Handing back, by the button or by closing while you hold control (the ×, Android's back, any
 *   way the view leaves): handBack with your note, then the turn's open "Your turn" is answered, and
 *   an open sign-in too when you signed in on the page (session.ts). Sylo is never left waiting.
 * - Stop: Sylo stops where it is; nothing irreversible happens, so there's no confirm.
 * - Closed while you look: the title says so, the controls go, and the dock keeps the browser's record
 *   ("Used the browser on aircanada.com · 4 pages", or where it stopped), the receipt its card became.
 * - Honest: there's no stream here. The page is a sketch built from the site's structure, and the
 *   view says so. Everything you can press on it works on the sketch; what you type into the page
 *   stays in this view and is cleared when you hand back.
 * - Accessibility: watching, the page is one element ("Live view of Sylo’s browser: Check in") and
 *   each new action is announced politely, at most one every 2 s; driving, every control on the page
 *   is a real button, checkbox or field. Reduce Motion: the cursor jumps, nothing types.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { router, useLocalSearchParams } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { BackHandler, Platform, ScrollView, StyleSheet, type TextInput, useWindowDimensions, View } from "react-native";
import { KeyboardAvoidingView, KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { holderOfHold } from "@/core/browser/holder";
import { placeNamed, placeOfTask } from "@/core/browser/names";
import { requestStill } from "@/core/browser/stills";
import { recordsHandBack, taskEnded, waitingForBrowser } from "@/core/browser/tasks";
import { announce, haptic, layout, radius, typeScale, useTheme } from "@/design";
import { useStill } from "@/features/sylo/StillImage";
import { useKeepStill, useRunStill, useStillAsking } from "@/features/sylo/taskStills";
import { useTaskThumbs } from "@/features/sylo/taskThumbs";
import { useThumbsWatch } from "@/features/sylo/useThumbsWatch";
import { useHosts } from "@/features/yourmac/live";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useCoverEyes } from "@/presence";
import { useSession } from "@/session/session";
import { useAgentName } from "@/state/onboarding";
import { Button, EvenOptions, Field, GlassIconButton, labelWidth, PressableScale, Text } from "@/ui";
import { UnderOwnSky } from "@/ui/OwnSky";
import { SidePanel, useSidePanel } from "@/ui/side-panel";
import { Toast } from "@/ui/Toast";
import { useFontScale } from "../../../ui/useFontScale";
import { stopRun, useRuns } from "../../things/run-link";
import { taskTitle } from "../../things/run-title";
import { endingIn, lastSiteIn } from "../../things/runs";
import { useVaultStep } from "../cards/browser/vault-step";
import { usePairHeight } from "../cards/parts";
import { Receipt } from "../cards/Receipt";
import { PaySheetHost } from "../cards/requests/PaySheet";
import { useChat } from "../store";
import { arriveInControl } from "./arrival";
import { Ripple } from "./Cursor";
import { captionUrl, closedPicture, holdsFull, STAND_IN_AFTER_CLOSE_MS, STAND_IN_MS, shownPicture, standInAt } from "./live/closedPicture";
import { runOfAddress } from "./live/items";
import { LiveStage } from "./live/LiveStage";
import { handBackFor, handBackOthers } from "./live/live";
import { namedSite } from "./live/named-site";
import { needsWhat, openStatus, waitsForBrowser, waitsForPerson } from "./live/status";
import { useLiveView } from "./live/use-live";
import { useStandIn } from "./live/use-stand-in";
import { onCompanion, useBrowserTask } from "./live/use-task";
import { holdOf, keptStillUri, needsYouText, statusFor, takeEnded, vaultOnPhone } from "./live/waiting";
import { PageSketch, type SketchTarget } from "./PageSketch";
import { EMPTY_STATE, fieldsOf, hotPoint, layoutPage, linkTo, normalizeUrl, PAGE_W, pageFor, primaryOf, type SketchState, splitUrl } from "./pages";
import { SketchStage } from "./SketchStage";
import { browserEndReceipt, closeBrowser, closedRecord, handBackWheel, returnToTask, sessionTurn, taskToReturnTo, wheelAsks } from "./session";
import { closedBrowserPlace, takeoverPanelWidth, WIDE } from "./takeover/dock";
import { TakeoverScreen } from "./takeover/TakeoverScreen";
import { useSessionTurn } from "./use-session-turn";
import { pageNow, usePlayback } from "./usePlayback";

const COLUMN = 560;
/** How long a closed task's screen waits for the page at near full size before it asks again, and how many times it does. */
const WHOLE_RETRY_MS = 5000;
const WHOLE_TRIES = 4;
/** How long a take that waits for the person's hands (the other task handed back on arrival, `control=switch`) stands before it is dropped. */
const SWITCH_TAKE_MS = 15_000;
/** The honesty line (no stream in this build); the no-break space keeps "the pod." off a line of its own. */
/** Said when Stop is pressed on a task the chat no longer follows (it cannot be stopped from here), and the screen stays. */
const CANT_STOP = () => t`Stop isn’t available for this task right now.`;
/** What a take-over that never gave the person the browser says, once. */
const TOOK_NOTHING = () => t`Couldn’t take control. Try again.`;
const DEMO = () => t`Demo: a sketch of the page; the live stream comes with the\u00A0pod.`;
const NOTE_MAX = 500;
const RIM = 1;
const ANNOUNCE_GAP = 2000;

const LOCK: SymbolViewProps["name"] = { ios: "lock.fill", android: "lock", web: "lock" };
const TAB: SymbolViewProps["name"] = { ios: "arrow.right.to.line", android: "keyboard_tab", web: "keyboard_tab" };
const ENTER: SymbolViewProps["name"] = { ios: "return", android: "keyboard_return", web: "keyboard_return" };
const DELETE: SymbolViewProps["name"] = { ios: "delete.left", android: "backspace", web: "backspace" };

/** Dev only: headless scripts drive the view's real paths. */
export const liveBrowserDev = {
  /** The view is on screen and its hooks below are live. */
  ready: false,
  take: () => {},
  tap: (_label: string) => {},
  focus: (_label: string) => {},
  type: (_text: string) => {},
  note: (_text: string) => {},
  handBack: () => {},
  stop: () => {},
};

/** You, driving: the page you're on and what you did to it (local: never in the store or the record). */
type Drive = {
  since: number;
  url: string;
  state: SketchState;
  error: { field: string; text: string } | null;
  signedIn: boolean;
  verified: boolean;
  press: { block: string; item?: string; key: number } | null;
  tap: { key: number; x: number; y: number } | null;
};

export function LiveBrowserScreen() {
  const name = useAgentName();
  return (
    <>
      <LiveBrowserBody />
      {/* a purchase waiting on you while you watch: the sheet is drawn here, inside the screen presented over the root, where it can stand over the view (a sheet drawn from
          the root cannot), for as long as this screen is up, whatever it shows */}
      <PaySheetHost name={name} inViewer />
    </>
  );
}

function LiveBrowserBody() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { width: windowW, height: windowH } = useWindowDimensions();
  const fontScale = useFontScale();
  const name = useAgentName();
  const params = useLocalSearchParams<{ turn?: string; control?: string; back?: string; run?: string }>();
  const turn = useSessionTurn(params.turn);
  const turnWorking = useChat((s) => !!turn && s.activeTurnId === turn.id);
  const b = turn?.browser;
  // a held full page says nothing of the task's end (the edge keeps one when a view is lost mid-task): only the run's own end closes it (core/browser/tasks.ts `taskEnded`)
  const run = runOfAddress(turn, params);
  const heldStill = useRunStill(run);
  // where the page is, for a screen whose chat row has no address (a step that has not arrived, or no row after a reload): the run's own site, what this device saw
  const taskSite = useRuns((s) => lastSiteIn(s.book, run));
  const endedAs = useRuns((s) => endingIn(s.book, run));
  const seenTask = useBrowserTask(run);
  const seenSite = seenTask?.site ?? seenTask?.visits.at(-1)?.site;
  const stillHost = heldStill === undefined || heldStill === "none" || heldStill.host === "" ? undefined : heldStill.host;
  const siteKnown = namedSite({ address: b === undefined ? undefined : splitUrl(b.session.url).domain, task: taskSite, seen: seenSite }) !== "";
  const runBook = useRuns((s) => s.book);
  // the task's end as the card reads it (core/browser/tasks.ts `taskEnded`): a run the book still lists as going, one list leaving it out included, is not closed
  const ranOut = run !== undefined && taskEnded(seenTask ?? { runId: run }, runBook);
  const closed = !b || !!b.closedAt || ranOut;
  const stopped = turn?.phase === "stopped";
  // a real browser task (./live): its stream where the sketch goes, driven only while this device's view holds control
  const live = run !== undefined;
  const goingRun = useRuns((s) => (run === undefined ? undefined : s.book.going.find((each) => each.runId === run)));
  const queued = waitsForBrowser(turn, !!wheelAsks(turn).handoff || !!wheelAsks(turn).signin, goingRun);
  // (`queued` is the task's own explicit wait for a browser, so a task that waits on the person's answer is never "waiting for the browser"; the exact test is `noBrowser`)
  const noBrowser = waitingForBrowser(seenTask);
  // a browser's web login can watch a step that waits on the Vault and cannot finish it (client protocol, rule 915)
  const onPhone = vaultOnPhone(seenTask, onCompanion());
  // The takeover's stage is measured before its view is asked for, so the first picture of a task in the person's Chrome is the phone's shape (the stage tells it once, by `onStage`).
  const [stage, setStage] = useState<{ readonly width: number; readonly height: number } | undefined>(undefined);
  const view = useLiveView(run, !closed && (stage !== undefined || !live), "deliberate", queued, stage);
  // the task in the person's hands on this screen that this one waits behind, named in the words of that wait
  const otherTitle = useBrowserTask(view.state.blockedRun)?.title;
  // the small stills are held while the view is on screen, so a task that closes under it already has a recent picture and the view never goes empty
  // (and a closed task's has one to show at once)
  useThumbsWatch(live);
  // the task's latest small still, under the takeover's connecting words until the first frame plays (a closed task shows its own page instead)
  const { uri: smallStill } = useStill(live && !closed ? run : undefined, true);
  // the page as it was as the app went to the background (core/browser/stills.ts, asked in live.ts), when the small one is not held: what a view that was live
  // and is reconnecting stands on, so the stage is never blank or the bones of a browser
  useKeepStill(live && !closed ? run : undefined);
  // (the phone's own last frame of the stream, `view.kept`, is the stage's first picture of a view that was live; the stills below it are its fallback: live/waiting.ts)
  const liveStill = smallStill ?? (view.state.reconnecting === true ? keptStillUri(heldStill, Date.now()) : undefined);
  // no site named by anyone while a page shows: the page still says where it was taken, so it is asked for (once) to name it
  const nameBy = live && !closed && !siteKnown ? run : undefined;
  useEffect(() => {
    if (nameBy !== undefined) requestStill(nameBy);
  }, [nameBy]);
  // a closed browser's last page, at near full size: asked for the moment the view is closed; the small still stands in only after the wait for it
  const closedRun = live && closed ? run : undefined;
  // asked of your Sylo the moment the view is closed: the page is kept before the window closes, so it is answered at once, and the server sends it
  // when it lands if it is still being taken.
  // The page is drawn whole here, so an answer held from before (none, or the small picture an ask made while the task worked got) is no answer: it is asked
  // again for the page at near full size, and again while only a small one is held, as the end's last page may come after the first answer
  useEffect(() => {
    if (closedRun !== undefined) requestStill(closedRun, { urgent: true, whole: true });
  }, [closedRun]);
  const wholeHeld = holdsFull(heldStill);
  const [wholeTries, setWholeTries] = useState(0);
  useEffect(() => {
    if (closedRun === undefined || wholeHeld || wholeTries >= WHOLE_TRIES) return undefined;
    const timer = setTimeout(() => {
      requestStill(closedRun, { urgent: true, whole: true, again: true });
      setWholeTries((n) => n + 1);
    }, WHOLE_RETRY_MS);
    return () => clearTimeout(timer);
  }, [closedRun, wholeHeld, wholeTries]);
  useKeepStill(closedRun);
  const { uri: smallUri } = useStill(closedRun, false, false);
  const smallMeta = useTaskThumbs((s) => (closedRun === undefined ? undefined : s.meta[closedRun]));
  const asking = useStillAsking(run);
  const [loadedAt, setLoadedAt] = useState<number | undefined>(undefined);
  // the small still draws only once the full one has been waited for: it is a quarter of its width, and shown first it reads as a blur
  const [began] = useState(() => Date.now());
  // when this device saw the browser close in front of it (its own clock: the server's time of the close is another clock's)
  const sawOpen = useRef(false);
  if (!closed) sawOpen.current = true;
  const closedHere = useRef<number | undefined>(undefined);
  if (closedRun !== undefined && closedHere.current === undefined) closedHere.current = Date.now();
  // the wait for the full one runs from when the ask went out (a cold start may open the connection long after the screen), else from the screen
  // plus the longer wait: an ask that never goes (a server that holds no page stills) still ends it
  const askedHere = useRef<number | undefined>(undefined);
  if (asking && askedHere.current === undefined) askedHere.current = Date.now();
  const since = askedHere.current ?? (heldStill !== undefined && heldStill !== "none" ? began : began + (STAND_IN_AFTER_CLOSE_MS - STAND_IN_MS));
  const standIn = useStandIn(closedRun !== undefined, standInAt({ since, closedAt: sawOpen.current ? closedHere.current : undefined }));
  // the small one, once it has been drawn, stays under the full one until that has loaded
  const stood = useRef(false);
  const pictures =
    closedRun === undefined
      ? undefined
      : closedPicture({
          held: heldStill,
          thumb: smallUri === undefined || smallMeta === undefined ? undefined : { uri: smallUri, ...smallMeta },
          asking,
          standIn,
          stood: stood.current,
        });
  if (typeof pictures === "object" && pictures.small !== undefined) stood.current = true;
  const picture = pictures === undefined || pictures === "waiting" || pictures === "none" ? undefined : pictures;
  const pictureHost = picture ? shownPicture(picture, loadedAt).host : undefined;
  const working = live ? !closed : turnWorking;
  const driving = live ? !closed && (view.state.holdsControl || (view.state.wantsControl && !!b?.control)) : !!b?.control && !closed;
  const { handoff, signin } = wheelAsks(turn);
  const asked = !!handoff || !!signin;
  // A take-over that never gave this view the browser: the card showed control, then your Sylo took the task back with this view never holding it. The
  // person is told, once; a view that did hold it (and was then taken back from) says nothing. The press that waited for control is let go of either
  // way (it would hold every other task's screen).
  const [tookNothing, setTookNothing] = useState(false);
  const wasDriving = useRef(false);
  const held = useRef(false);
  const { holdsControl, wantsControl } = view.state;
  const tookNone = view.handle?.cancelTake;
  useEffect(() => {
    if (driving) {
      // a take starts from not driving: this view has held nothing of it yet
      if (holdsControl) held.current = true;
      else if (!wasDriving.current) held.current = false;
      wasDriving.current = true;
      setTookNothing(false);
      return;
    }
    if (!wasDriving.current) return;
    wasDriving.current = false;
    const ended = takeEnded({ live, closed, wantsControl, holdsControl, held: held.current });
    if (ended.release) tookNone?.();
    if (ended.notice) setTookNothing(true);
  }, [driving, live, closed, wantsControl, holdsControl, tookNone]);

  const [note, setNote] = useState("");
  // Take control and Stop stay one height when one wraps at large text sizes
  const pair = usePairHeight("wheel|stop");
  const [focusIn, setFocusIn] = useState<"type" | "note" | null>(null);
  // a wide window gives the closed browser's last page the width the live panel has, not a phone's column with white either side (the web: the
  // side panel's own width; a tablet keeps its share of the window)
  const panel = useSidePanel();
  const column =
    Platform.OS === "web" ? (panel.fits ? Math.max(COLUMN, panel.width) : COLUMN) : windowW >= WIDE ? Math.max(COLUMN, takeoverPanelWidth(windowW)) : COLUMN;
  const [frame, setFrame] = useState({ w: Math.min(windowW, column) - layout.gutter.compact * 2, h: 0 });
  const typeRef = useRef<ComponentRef<typeof TextInput>>(null);
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrollY = useRef(0);

  // a new hold (you took control): you start on Sylo's page, as Sylo left it
  const [drive, setDrive] = useState<Drive | null>(null);
  if (driving && !live && b?.control && drive?.since !== b.control.since) {
    const now = pageNow(b);
    setDrive({ since: b.control.since, url: now.url, state: now.state, error: null, signedIn: false, verified: false, press: null, tap: null });
  }
  if (!driving && drive) setDrive(null);

  // watching: Sylo's actions, played (the same player as the card)
  const play = usePlayback(turn?.id ?? "", live || !b ? EMPTY_BROWSER : b);
  // the page sits inside the frame's 1 pt rim
  const pageW = Math.max(0, frame.w - RIM * 2);
  const pageH = Math.max(0, frame.h - RIM * 2);
  const k = pageW / PAGE_W;

  // When this screen arrived to take the browser after handing back the task in the person's hands, and the hand-back was still on its way: the time it began. The
  // take is made once this view is free of those hands (never later than `SWITCH_TAKE_MS`, so a hand-back that never lands takes nothing a minute on).
  const switchAt = useRef<number | undefined>(undefined);
  const hands = view.state.blockedBy;
  const viewPhase = view.state.phase;
  const viewHandle = view.handle;
  useEffect(() => {
    const at = switchAt.current;
    if (at === undefined || viewHandle === undefined || hands === "hands" || viewPhase === "idle") return;
    switchAt.current = undefined;
    if (Date.now() - at <= SWITCH_TAKE_MS && turn) useChat.getState().takeWheel(turn.id);
  }, [viewHandle, hands, viewPhase, turn]);

  // arrive in control (the "Your turn" card took control already; a link might not have)
  useEffect(() => {
    // (a task of another chat has no row in this one: the turn built from the task stands in)
    const t = sessionTurn(useChat.getState().items, params.turn) ?? turn;
    // `control=1` is one press: used once and taken off the address, so Back, Forward or a reload never takes the browser from another device
    // a hold your Sylo says the person has, which no view of theirs holds (the app restarted, or the view was left), is taken again by this press
    arriveInControl(
      params.control,
      t?.browser ? { closed: !!t.browser.closedAt, held: !!t.browser.control } : undefined,
      { live, holdsOrWants: view.state.holdsControl || view.state.wantsControl },
      {
        take: (switching) => {
          if (!t) return;
          // "Hand back and take" from the detail: the other task goes back now, and this screen takes the moment its view is free of those hands (`switchAt`, below)
          if (switching && run !== undefined && handBackOthers(run)) {
            switchAt.current = Date.now();
            return;
          }
          useChat.getState().takeWheel(t.id);
        },
        strip: () => router.setParams({ control: undefined }),
      },
    );
    // once, on arrival
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // leaving while you hold control hands it back (the ×, Android's back, a link elsewhere: KyKu's flaw); leaving while another of your
  // devices drives hands nothing back: that hold is theirs (core/browser/tasks.ts, handsBack)
  const latest = useRef({ turnId: turn?.id, note, drive, driving });
  useEffect(() => {
    latest.current = { turnId: turn?.id, note, drive, driving };
  });
  useEffect(
    () => () => {
      const { turnId, note: n, drive: d, driving: held } = latest.current;
      if (turnId && held) handBackWheel(turnId, n, { signedIn: d?.signedIn, verified: d?.verified });
    },
    [],
  );

  // watching: each new action is announced, politely, at most one every 2 s (the latest wins)
  const action = b?.action;
  const said = useRef({ at: 0, timer: null as ReturnType<typeof setTimeout> | null });
  useEffect(() => {
    if (!action || driving || closed) return;
    const s = said.current;
    if (s.timer) clearTimeout(s.timer);
    const wait = Math.max(0, s.at + ANNOUNCE_GAP - Date.now());
    s.timer = setTimeout(() => {
      s.at = Date.now();
      s.timer = null;
      announce(action.replace(/[“”"]/g, ""));
    }, wait);
    return () => {
      if (s.timer) clearTimeout(s.timer);
      s.timer = null;
    };
  }, [action, driving, closed]);

  // watching: the page scrolls to keep Sylo's cursor in view; a new page starts at its top
  const shownUrl = drive ? drive.url : play.page.url;
  const py = play.point.y * k;
  useEffect(() => {
    scrollRef.current?.scrollTo({ y: 0, animated: false });
    scrollY.current = 0;
  }, [shownUrl]);
  useEffect(() => {
    if (drive || !frame.h) return;
    const y = scrollY.current;
    if (py > y + 40 && py < y + pageH - 60) return;
    scrollRef.current?.scrollTo({ y: Math.max(0, py - pageH * 0.4), animated: true });
  }, [py, drive, frame.h, pageH]);

  // the task's sheet it was opened from, else the screen under it
  const leave = () => {
    const task = taskToReturnTo(params);
    if (task) returnToTask(task);
    else closeBrowser();
  };
  const close = () => {
    if (turn && driving) handBackWheel(turn.id, note, { signedIn: drive?.signedIn, verified: drive?.verified });
    leave();
  };
  // Your Sylo's page opening on the panel's edge: the view goes the same way (control handed back) but not back to the task's sheet it came from,
  // which would dock on that edge and shut Your Sylo again
  const giveWay = () => {
    if (turn && driving) handBackWheel(turn.id, note, { signedIn: drive?.signedIn, verified: drive?.verified });
    closeBrowser();
  };
  // Android's Back is the ×: opened from a task's sheet, it returns there (the stack under the view is the chat), and while you hold control it
  // hands back first. Opened from the chat or a link it is the system's own back.
  const closeRef = useRef(close);
  closeRef.current = close;
  const hasSheet = taskToReturnTo(params) !== undefined;
  useEffect(() => {
    if (Platform.OS !== "android" || !hasSheet) return;
    let leaving = false;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      // the screen stays mounted through its dismiss: a second press leaves nowhere twice
      if (!leaving) {
        leaving = true;
        // a screen that stays (a Stop that can't be made) takes Back again
        setTimeout(() => {
          leaving = false;
        }, 1500);
        closeRef.current();
      }
      return true;
    });
    return () => sub.remove();
  }, [hasSheet]);
  const takeWheel = () => {
    // (a task that waits for a browser has none to take: its screen does not offer it, and a link that arrives taking control is refused the same)
    if (!turn || closed || noBrowser) return;
    useChat.getState().takeWheel(turn.id);
  };
  const handBack = () => {
    if (!turn) return;
    handBackWheel(turn.id, note, { signedIn: drive?.signedIn, verified: drive?.verified });
    setNote("");
    leave();
  };
  const [cantStop, setCantStop] = useState<string | null>(null);
  const stop = () => {
    // through the run book, as every other Stop is: one that is not sent (offline) or not confirmed is said on the task's page, not lost with the screen.
    // A run the chat no longer follows has nothing to stop it by: the screen stays and says so, rather than closing on a Stop that did nothing
    if (working && run !== undefined) {
      if (stopRun(run) === "unknown") {
        haptic("error");
        setCantStop(CANT_STOP());
        return;
      }
    } else if (working) useChat.getState().stop();
    leave();
  };

  // ── driving: the page's controls
  const page = drive ? pageFor(drive.url) : play.page;
  const geo = drive ? layoutPage(page, drive.state.revealed) : play.geo;
  const fields = fieldsOf(page);
  const primary = primaryOf(page);
  const focused = drive?.state.focus ?? null;
  const focusedField = page.blocks.find((x) => x.id === focused && x.kind === "field");
  const value = focused ? (drive?.state.values[focused] ?? "") : "";

  const edit = (fn: (d: Drive) => Drive) => setDrive((d) => (d ? fn(d) : d));
  const go = (url: string, extra: Partial<Drive> = {}) =>
    edit((d) => ({ ...d, ...extra, url: normalizeUrl(url), state: EMPTY_STATE, error: null, press: null }));
  const focusField = (id: string) => {
    edit((d) => ({ ...d, state: { ...d.state, focus: id }, error: d.error?.field === id ? null : d.error }));
    typeRef.current?.focus();
  };
  const submit = (id: string | undefined) => {
    const btn = page.blocks.find((x) => x.id === id);
    if (!drive || btn?.kind !== "button") return;
    edit((d) => ({ ...d, press: { block: btn.id, key: (d.press?.key ?? 0) + 1 } }));
    if (btn.shows) {
      edit((d) => ({ ...d, state: { ...d.state, revealed: { ...d.state.revealed, [btn.shows!]: true } } }));
      return;
    }
    if (!btn.to) return;
    // the page asks for what's missing, under the field (its own words), and puts the caret there
    const empty = fields.find((f) => !drive.state.values[f]);
    if (empty) {
      edit((d) => ({ ...d, error: { field: empty, text: t`Fill this in to continue.` }, state: { ...d.state, focus: empty } }));
      return;
    }
    const to = btn.to;
    setTimeout(() => go(to, { signedIn: (drive.signedIn || btn.signsIn) ?? false }), 180);
  };
  const press = (t: SketchTarget, at: { x: number; y: number }) => {
    if (!drive) return;
    haptic("select");
    edit((d) => ({ ...d, tap: { key: (d.tap?.key ?? 0) + 1, x: at.x, y: at.y } }));
    const blk = page.blocks.find((x) => x.id === t.block);
    if (!blk) return;
    if (blk.kind === "field") return focusField(blk.id);
    if (blk.kind === "button") return submit(blk.id);
    if (blk.kind === "checkbox") {
      const on = !drive.state.checked[blk.id];
      edit((d) => ({ ...d, press: { block: blk.id, key: (d.press?.key ?? 0) + 1 }, state: { ...d.state, checked: { ...d.state.checked, [blk.id]: on } } }));
      // a gate: once it's ticked, the check draws and the page moves on
      const to = blk.to;
      if (on && to) setTimeout(() => go(to, { verified: true }), 700);
      return;
    }
    if (blk.kind === "list" && t.item) {
      const item = blk.items.find((i) => i.id === t.item);
      if (!item) return;
      edit((d) => ({ ...d, press: { block: blk.id, item: item.id, key: (d.press?.key ?? 0) + 1 } }));
      if (blk.choose) edit((d) => ({ ...d, state: { ...d.state, chosen: { ...d.state.chosen, [blk.id]: item.id } } }));
      else {
        const to = linkTo(page, item);
        setTimeout(() => go(to), 180);
      }
    }
  };
  const tapPage = (at: { x: number; y: number }) => {
    haptic("select");
    edit((d) => ({ ...d, tap: { key: (d.tap?.key ?? 0) + 1, x: at.x, y: at.y } }));
  };
  const type = (text: string) => {
    const id = focused ?? fields[0];
    if (!id) return;
    edit((d) => ({ ...d, error: null, state: { ...d.state, focus: id, values: { ...d.state.values, [id]: text.slice(0, 120) } } }));
  };
  const tab = () => {
    if (!fields.length) return;
    const i = focused ? fields.indexOf(focused) : -1;
    focusField(fields[(i + 1) % fields.length]);
  };
  const backspace = () => {
    if (focused && value) type(value.slice(0, -1));
  };

  // dev: the same paths the controls take
  useEffect(() => {
    if (!__DEV__) return;
    const find = (label: string): SketchTarget | null => {
      const want = label.toLowerCase();
      for (const x of page.blocks) {
        if ((x.kind === "button" || x.kind === "checkbox" || x.kind === "field") && x.label.toLowerCase() === want) return { block: x.id };
        if (x.kind === "list") for (const i of x.items) if (i.label.toLowerCase() === want) return { block: x.id, item: i.id };
      }
      return null;
    };
    const at = (t: SketchTarget) => hotPoint(page, geo, t) ?? { x: PAGE_W / 2, y: 120 };
    liveBrowserDev.take = takeWheel;
    liveBrowserDev.tap = (label) => {
      const t = find(label);
      if (t) press(t, at(t));
    };
    liveBrowserDev.focus = (label) => {
      const t = find(label);
      if (t) edit((d) => ({ ...d, state: { ...d.state, focus: t.block } }));
    };
    liveBrowserDev.type = (text) => type(text);
    liveBrowserDev.note = (text) => setNote(text);
    liveBrowserDev.handBack = handBack;
    liveBrowserDev.stop = stop;
    liveBrowserDev.ready = true;
    return () => {
      const off = () => {};
      Object.assign(liveBrowserDev, { ready: false, take: off, tap: off, focus: off, type: off, note: off, handBack: off, stop: off });
    };
  });

  // a task in the person's own Chrome is named for that Chrome, not for the cloud's browser (which it never ran in), live or closed
  const hosts = useHosts();
  const grants = useSession((st) => st.sealedView);
  const ownHost = b?.hostId ?? seenTask?.hostId;
  // (the name this device holds for that Chrome, the person's rename included, stays after the host went offline and lost the name it listed)
  const taskPlace = placeOfTask({ hostId: ownHost, place: b?.place ?? seenTask?.place });
  const chromeLabel =
    view.state.sealedTo ?? (ownHost === undefined ? undefined : (grants?.computer(ownHost)?.label ?? hosts.find((host) => host.hostId === ownHost)?.label));
  const browserTitle = placeNamed(taskPlace, name, chromeLabel, true);
  const chrome = taskPlace === "chrome" ? browserTitle : undefined;
  // (a place that is not known is "The browser", never Sylo's own: placeNamed is the one wording of it, rule 766)
  const unnamed = taskPlace === undefined ? browserTitle : undefined;
  // a step that waits on the Vault says what a device that holds it is doing, or where the person finishes it (cards/browser/vault-step.ts)
  const waitingAsk = onPhone ? seenTask?.asks.at(-1) : undefined;
  const vaultStep = useVaultStep(
    waitingAsk === undefined
      ? undefined
      : { id: waitingAsk.id, vault: true, site: waitingAsk.site === undefined ? undefined : { domain: waitingAsk.site }, at: waitingAsk.since, run },
    {
      own: taskPlace === "chrome",
      label: ownHost === undefined ? undefined : (grants?.computer(ownHost)?.label ?? hosts.find((h) => h.hostId === ownHost)?.label),
    },
  );
  const title = driving ? t`You have control` : browserTitle;
  const subtitle = closed ? t`The browser has closed` : asked ? t`${name} is waiting for you` : driving ? t`${name} waits while you drive` : t`Watching live`;
  // (a closed task's address is the host its picture was taken on, so what is drawn and what it is captioned agree)
  const addressed = splitUrl(captionUrl(pictureHost, shownUrl || (b?.session.url ?? "")));
  const domain = namedSite({ address: addressed.domain, task: taskSite, seen: seenSite, still: stillHost });
  const path = addressed.domain === "" ? "" : addressed.path;
  const pageTitle = page.title.split(" · ")[0];
  const pageLabel = live
    ? domain
      ? t`Live view of ${browserTitle} on ${domain}`
      : t`Live view of ${browserTitle}`
    : t`Live view of ${browserTitle}: ${pageTitle}`;
  const typing = focusIn === "type";
  const noting = focusIn === "note";
  // typing into a page's secret field (a password): your Sylo covers its eyes
  useCoverEyes(typing && focusedField?.kind === "field" && !!focusedField.secret);

  // at accessibility text sizes the view stacks into one scroll (header, page, controls), so the
  // page is never squeezed out by the controls and nothing is cut (reflow, don't clip)
  const stacked = fontScale > 1.4;
  const top = (
    <View style={[styles.column, { maxWidth: column, paddingTop: insets.top + 4 }]}>
      <View style={styles.header}>
        <GlassIconButton
          symbol="xmark"
          fallback="close"
          label={driving ? t`Hand back and close` : t`Close`}
          onPress={close}
          haptic={driving ? "commit" : "select"}
        />
        <View style={styles.titles} pointerEvents="none">
          <Text variant="headline" align="center" numberOfLines={2} maxFontSizeMultiplier={1.6} accessibilityRole="header">
            {title}
          </Text>
          <Text variant="footnote" color="secondary" align="center" numberOfLines={2} maxFontSizeMultiplier={1.6}>
            {subtitle}
          </Text>
        </View>
        <View style={styles.hit} />
      </View>
      <View style={[styles.address, { backgroundColor: colors.bg.sunken }]} accessible accessibilityLabel={t`Address: ${domain}${path}`}>
        <SymbolView name={LOCK} size={12} tintColor={colors.text.tertiary} />
        <Text variant="subheadline" numberOfLines={2} maxFontSizeMultiplier={1.6} style={styles.addressText}>
          <Text variant="subheadline" maxFontSizeMultiplier={1.6} style={styles.strong}>
            {domain}
          </Text>
          <Text variant="subheadline" maxFontSizeMultiplier={1.6} color="tertiary">
            {path}
          </Text>
        </Text>
      </View>
    </View>
  );

  const pageFrame = (
    <View style={[styles.column, { maxWidth: column }, stacked ? { height: Math.max(320, Math.round(windowH * 0.56)) } : styles.fill]}>
      <View
        style={[styles.frame, { borderColor: colors.border.subtle }]}
        onLayout={(e) => {
          const { width: w, height: h } = e.nativeEvent.layout;
          if (Math.abs(w - frame.w) > 0.5 || Math.abs(h - frame.h) > 0.5) setFrame({ w, h });
        }}
      >
        <ScrollView
          ref={scrollRef}
          style={styles.fill}
          scrollEnabled={!(live && driving)}
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          scrollEventThrottle={32}
          onScroll={(e) => {
            scrollY.current = e.nativeEvent.contentOffset.y;
          }}
        >
          {live ? (
            <LiveStage
              state={view.state}
              width={pageW}
              height={pageH}
              fit="width"
              label={pageLabel}
              closed={closed}
              kept={view.kept}
              pictures={picture}
              loadedAt={loadedAt}
              onPictureLoaded={setLoadedAt}
              pending={pictures === "waiting"}
            />
          ) : drive ? (
            <View>
              <PageSketch
                page={page}
                geo={geo}
                width={pageW}
                state={drive.state}
                pressed={drive.press}
                minHeight={pageH}
                drive={{ onPress: press, onTap: tapPage, error: drive.error }}
              />
              {drive.tap ? <Ripple key={drive.tap.key} x={drive.tap.x * k} y={drive.tap.y * k} size={26} /> : null}
            </View>
          ) : b ? (
            <SketchStage play={play} width={pageW} minHeight={pageH} cursor={closed ? 0 : 24} label={pageLabel} />
          ) : null}
        </ScrollView>
      </View>
    </View>
  );

  const dock = (
    <View style={[styles.column, styles.dock, { maxWidth: column, paddingBottom: Math.max(insets.bottom, 16) }]}>
      {typing || noting ? null : (
        // the words over the controls, one group: what this is, and (driving) how to use it
        <View style={styles.lines}>
          {live ? null : (
            <Text variant="footnote" color="tertiary" align="center" maxFontSizeMultiplier={2}>
              {DEMO()}
            </Text>
          )}
          {driving ? (
            <Text variant="footnote" color="secondary" align="center" maxFontSizeMultiplier={2}>
              <Trans>Tap to click · Swipe to scroll</Trans>
            </Text>
          ) : null}
        </View>
      )}

      {closed ? (
        // the title already says it closed: the dock keeps what it did (the card's own record)
        <View style={styles.closed} accessibilityLiveRegion="polite">
          {b ? (
            <Receipt {...browserEndReceipt(splitUrl(b.session.url).domain, b.log ?? [], stopped ? "stopped" : b.failed ? "failed" : "done")} />
          ) : endedAs !== undefined && (domain !== "" || endedAs === "stopped" || endedAs === "failed") ? (
            // no row holds its log (after a reload): the same record, as far as the run book and the page's still know it
            <Receipt mark={endedAs === "stopped" ? "neutral" : endedAs === "failed" ? "failed" : "done"} text={closedRecord(domain, endedAs)} />
          ) : (
            <Text variant="subheadline" color="secondary" align="center">
              <Trans>The browser has closed.</Trans>
            </Text>
          )}
        </View>
      ) : driving ? (
        <>
          {fields.length && !noting ? (
            <View style={styles.typeBar}>
              <Field
                ref={typeRef}
                value={value}
                onChangeText={type}
                placeholder={focusedField?.kind === "field" ? t`Type into ${{ label: focusedField.label }}` : t`Type into the page`}
                accessibilityLabel={t`Type into the page`}
                secureTextEntry={focusedField?.kind === "field" && !!focusedField.secret}
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType="go"
                onSubmitEditing={() => submit(primary?.id)}
                onFocus={() => {
                  setFocusIn("type");
                  if (!focused && fields[0]) edit((d) => ({ ...d, state: { ...d.state, focus: fields[0] } }));
                }}
                onBlur={() => setFocusIn(null)}
                maxLength={120}
              />
              {/* even: one row of three, or one to a row at the largest text sizes (never a sideways scroll: no key hides past the edge) */}
              <EvenOptions widths={KEY_LABELS.map((label) => keyWidth(label, fontScale))} overflow="stack">
                {() => [
                  <Key key="tab" label={t`Tab`} glyph={TAB} onPress={tab} disabled={fields.length < 2} hint={t`Moves to the next field`} />,
                  <Key
                    key="enter"
                    label={t`Enter`}
                    glyph={ENTER}
                    onPress={() => submit(primary?.id)}
                    disabled={!primary}
                    hint={primary ? t`Presses ${{ label: primary.label }}` : undefined}
                  />,
                  <Key key="delete" label={t`Delete`} glyph={DELETE} onPress={backspace} disabled={!value} hint={t`Deletes the last character`} />,
                ]}
              </EvenOptions>
            </View>
          ) : null}
          {typing ? null : (
            <Field
              value={note}
              onChangeText={(t) => setNote(t.slice(0, NOTE_MAX))}
              placeholder={t`Anything ${name} should know? (optional)`}
              accessibilityLabel={t`Anything ${name} should know? Optional`}
              maxLength={NOTE_MAX}
              multiline
              submitBehavior="blurAndSubmit"
              returnKeyType="done"
              inputStyle={styles.note}
              onFocus={() => setFocusIn("note")}
              onBlur={() => setFocusIn(null)}
            />
          )}
          {typing ? null : <Button label={t`Hand back to ${name}`} onPress={handBack} haptic="commit" />}
        </>
      ) : (
        // the pair a card's answers are: 8 apart, equal size
        <View style={styles.pair}>
          <View onLayout={working ? pair.onLayout : undefined}>
            <Button
              label={t`Take control`}
              onPress={takeWheel}
              haptic="heavy"
              accessibilityHint={t`${name} waits while you use the page`}
              minHeight={working ? pair.h : undefined}
            />
          </View>
          {working ? (
            <View onLayout={pair.onLayout}>
              <Button
                variant="secondary"
                label={t`Stop`}
                onPress={stop}
                haptic="commit"
                accessibilityHint={t`${name} stops where it is. Nothing is bought or sent without your yes either way.`}
                minHeight={pair.h}
              />
            </View>
          ) : null}
        </View>
      )}
    </View>
  );

  // While a sealed view is open, who holds the person's Chrome is the extension's word on that view (`holdsControl`, which the screen's own `driving` reads); the
  // task's record at the edge is the word only when no view is open, or the two could disagree about one fact.
  const sealedOpen = view.state.sealedTo !== undefined && view.state.phase === "live";
  // who holds it, from this screen's side: the run names the screen that holds it (core/browser/holder.ts), and this view's own word says whether this view drives (live/waiting.ts `holdOf`)
  const hold = holdOf(view.state, sealedOpen ? "none" : holderOfHold(b?.control));

  // a real task that is still open: the takeover (takeover/TakeoverScreen.tsx), where the sample's sketch and the closed browser's record stay below
  if (live && !closed) {
    return (
      <>
        <TakeoverScreen
          state={view.state}
          handle={view.handle}
          title={taskTitle(b?.session.title, domain)}
          status={statusFor(openStatus(turn, asked), hold)}
          queued={queued}
          needsYou={waitsForPerson(turn, asked, goingRun) && vaultStep?.quiet !== true ? needsYouText(name) : undefined}
          needsWhat={needsWhat({ handoff, signin }, goingRun)}
          noBrowser={noBrowser}
          vaultOnPhone={onPhone}
          vaultLine={vaultStep?.line}
          domain={domain}
          driving={driving}
          held={hold === "lost"}
          elsewhere={hold === "elsewhere"}
          otherTitle={otherTitle}
          onSwitch={run === undefined ? undefined : (take) => handBackFor(run, take)}
          stoppable={working}
          sylo={name}
          chrome={chrome}
          unnamed={unnamed}
          still={liveStill}
          kept={view.kept}
          onStage={(size) => setStage((known) => known ?? size)}
          onWatch={view.watch}
          onTake={takeWheel}
          notice={tookNothing ? TOOK_NOTHING() : undefined}
          onHandBack={() => {
            // read first: handing back lets go of this view's own control
            const mine = recordsHandBack(view.state);
            if (turn) handBackWheel(turn.id, "", { asked: true });
            // a press on a hold this view never took is your Sylo's to accept (it refuses one while another device drives): it stays here, watching,
            // until the hold ends, rather than going back as if it had worked
            if (!mine) return;
            // opened from a task's sheet: handing back goes back to that sheet; from the chat or a link it stays here, watching
            const task = taskToReturnTo(params);
            if (task) returnToTask(task);
          }}
          onClose={close}
          onGiveWay={giveWay}
          onStop={stop}
        />
        <Toast message={cantStop} onDone={() => setCantStop(null)} bottom={Math.max(insets.bottom, 16) + 24} />
      </>
    );
  }

  const screen = (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>
      {stacked ? (
        <KeyboardAwareScrollView style={styles.fill} keyboardShouldPersistTaps="handled" bottomOffset={16}>
          {top}
          {pageFrame}
          {dock}
        </KeyboardAwareScrollView>
      ) : (
        <KeyboardAvoidingView behavior="padding" style={styles.fill}>
          {top}
          {pageFrame}
          {dock}
        </KeyboardAvoidingView>
      )}
    </View>
  );
  if (closedBrowserPlace({ live, closed, fits: panel.fits }) === "panel") {
    return (
      <View style={styles.beside} pointerEvents="box-none">
        <SidePanel label={browserTitle} kind="detail" quiet surface="none" onDismiss={close} onGiveWay={giveWay}>
          {screen}
        </SidePanel>
      </View>
    );
  }
  // full screen over the app: a transparent modal on the web, so on the sky or a picture it draws its own under it (an iPhone's comes with its
  // route, app/browser.tsx; the panel above sits beside the page and keeps it in view)
  return Platform.OS === "web" ? <UnderOwnSky id="browser-sky">{screen}</UnderOwnSky> : screen;
}

/** A key for the page (Tab, Enter, Delete): a capsule with its glyph and word. */
function Key({
  label,
  glyph,
  onPress,
  disabled,
  hint,
}: {
  label: string;
  glyph: SymbolViewProps["name"];
  onPress: () => void;
  disabled?: boolean;
  hint?: string;
}) {
  const { colors } = useTheme();
  const tint = disabled ? colors.text.disabled : colors.text.primary;
  return (
    <PressableScale
      onPress={disabled ? undefined : onPress}
      disabled={disabled}
      haptic={disabled ? undefined : "select"}
      pressScale="pressSmall"
      accessibilityLabel={label}
      accessibilityHint={hint}
      containerStyle={styles.keyHit}
      style={[styles.key, { backgroundColor: colors.bg.sunken }]}
    >
      <SymbolView name={glyph} size={14} weight="medium" tintColor={tint} />
      <Text variant="subheadline" maxFontSizeMultiplier={2} style={[styles.strong, { color: tint }]}>
        {label}
      </Text>
    </PressableScale>
  );
}

/** The type bar's keys, in order, and each one's own width: its word (to twice its size), its glyph and padding, and never under 88. */
const KEY_LABELS = ["Tab", "Enter", "Delete"] as const;
function keyWidth(label: string, fontScale: number): number {
  return Math.max(KEY_MIN, labelWidth(label, { size: typeScale.subheadline.fontSize, scale: Math.min(fontScale, 2), chrome: 12 * 2 + 14 + 6 }));
}
const KEY_MIN = 88;

/** Before the turn resolves (a stale link): nothing to draw, the closed state says so. */
const EMPTY_BROWSER = { session: { id: "", site: { domain: "" }, title: "", url: "" }, at: 0 };

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // the wide window's layer for the closed view's panel: the chat shows through to the left of it
  beside: { flex: 1, flexDirection: "row", justifyContent: "flex-end" },
  column: { width: "100%", maxWidth: COLUMN, alignSelf: "center", paddingHorizontal: layout.gutter.compact },
  header: { flexDirection: "row", alignItems: "center", minHeight: 48 },
  titles: { flex: 1, alignItems: "center", paddingHorizontal: 8 },
  hit: { width: layout.hit },
  address: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 36,
    paddingHorizontal: 14,
    marginTop: 8,
    marginBottom: 12,
    borderRadius: radius.full,
    borderCurve: "continuous",
  },
  addressText: { flexShrink: 1 },
  strong: { fontWeight: "600" },
  frame: { flex: 1, borderRadius: radius.card, borderCurve: "continuous", borderWidth: RIM, overflow: "hidden" },
  // one rhythm under the page: 12 between groups (the words, the type bar, the note, the answers), 8 inside one
  dock: { gap: 12, paddingTop: 12 },
  lines: { gap: 4 },
  pair: { gap: 8 },
  closed: { minHeight: layout.control, alignItems: "center", justifyContent: "center" },
  typeBar: { gap: 8 },
  // the note grows with what you write, to three lines, then scrolls inside
  note: { maxHeight: typeScale.body.lineHeight * 3 + 32, paddingTop: 16, paddingBottom: 16 },
  keyHit: { flexGrow: 1, flexBasis: KEY_MIN },
  key: {
    minHeight: 44,
    borderRadius: radius.full,
    borderCurve: "continuous",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 12,
  },
});
