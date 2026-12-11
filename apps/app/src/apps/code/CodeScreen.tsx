/**
 * Remote: your coding sessions, wherever they run. The route's addresses (`/code`, `/code/<id>`, `/code/new`) draw the chat's own thread screen, in the
 * app like any other page with the bar beneath it: the session on show (thread/ThreadView.tsx) or a new one with nothing said yet (NewThread.tsx). The list of
 * sessions is in the app's sidebar (CodeSidebarColumn.tsx, provided from the layout), so there is no list screen and no back button: Remote is a place in the
 * app, not a page above it. Opening Remote opens the session that was open when it was left (kept on this device, ./kept.ts, across a restart too), else the
 * newest, or a new one while there is none.
 *
 * Remote is switched on here (the apps record's `remote`): until it is, this screen offers to turn it on. In a build with the scripted host
 * (`?fixture=<scenario>`, never a store build) it reads that instead of your computers.
 */

import { router, useIsFocused } from "expo-router";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { BackHandler, Platform, StyleSheet, View } from "react-native";
import { useAppsRecord } from "@/apps/record";
import { useIsCompanion } from "@/core/chat/use-chat";
import { useGuest } from "@/core/guest";
import { useTheme } from "@/design";
import { HANDS_HERE, setRemote, useHands } from "@/features/hands/store";
import { useBarClaim } from "@/nav/under-bar";
import { useSession } from "@/session/session";
import { benchAfterFrames, benchStage } from "./bench";
import { useCacheSettled } from "./cacheSettled";
import { cachedThread, cacheIdOf, onCodeCacheOpen } from "./data/cache";
import { walkHistory } from "./data/historyEntry";
import { clearTrail, isEcho, noteAddress, noteShown, openPrevious, sessionsOf, takeEcho, useSessions } from "./data/sessions";
import { getTransport, onTransportChange, streamPathFor } from "./data/transport";
import { watchOf } from "./data/watch";
import { GateOff } from "./GateOff";
import { keepOpen, useKept } from "./kept";
import { hasKeptList, useListKept } from "./listKept";
import { useMarks } from "./marks";
import { NewThread } from "./NewThread";
import { PhoneTop } from "./PhoneTop";
import { setScript, useScript } from "./script";
import { setShown } from "./shown";
import { sessionToShow } from "./shownSession";
import { useCode } from "./store";
import { ThreadView } from "./thread/ThreadView";
import { type MacSwitch, turnOn } from "./turnon";
import { useLeaveWait, usePublishTarget, useReleaseWhen, useWait } from "./waitLayer";

/**
 * What every Remote screen needs before it can draw: the scripted host a dev launch asked for, and the switch that turns Remote on. Remote that is on draws
 * its screen before a source is attached when it has something to draw: the sessions and the thread were kept the last time (./listKept.ts, ./kept.ts), so the
 * first frame is what the person last saw and not a bare canvas. With nothing kept yet it is the canvas, as it was, until the source brings the list; only a
 * Remote that is off (or has never been on) draws the offer to turn it on.
 */
function Gate({ fixture, children }: { fixture: string | undefined; children: (ready: true) => ReactNode }) {
  const { colors } = useTheme();
  const source = useCode((s) => s.source);
  const record = useAppsRecord();
  const scripted = useScript();
  const kept = useListKept((s) => hasKeptList(s.list));
  // a dev launch's scripted host, asked for by the address (`?fixture=`); the layout listens and attaches it
  useEffect(() => setScript(fixture), [fixture]);
  const [declined, setDeclined] = useState(false);
  // a browser's companion turns on no app of its own (client protocol, rules 253 and 836): it says where, and offers no button
  const companion = useIsCompanion(useSession((s) => s.chat));
  const scripting = scripted !== undefined || fixture !== undefined;
  // Remote is off until it is turned on here. A list kept from when it was on counts as on until the record, once it is the person's own word, says otherwise
  const guest = useGuest();
  const off = !guest && !scripting && !record.added("remote") && (record.ready || !kept);
  // Remote that is off has nothing for bones to stand for: the offer to turn it on is drawn, and the wait is over
  useLeaveWait(!source && off);
  if (!source && (off || !kept)) {
    return (
      <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>
        {off ? (
          <GateOff
            declined={declined}
            companion={companion}
            onTurnOn={() =>
              void turnOn(() => record.add("remote"), ownHands()).then((went) => {
                setDeclined(!went);
              })
            }
          />
        ) : null}
        <PhoneTop />
      </View>
    );
  }
  return <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>{children(true)}</View>;
}

export function CodeScreen({ sessionKey: asked, fixture }: { sessionKey: string | undefined; fixture?: string | undefined }) {
  // every page of Remote (the thread, the new session, the old thread, the wait) ends above the bar, so the bar needs no live blur (nav/under-bar.ts). The claim is the
  // screen's, not the thread's: a thread is keyed by its session, and a claim made there is dropped and made again in every switch, a frame in which the blur comes on.
  useBarClaim(false);
  // the phone's back key goes to the session before this one, and out of Remote from the first (the browser walks its own history instead)
  const inFront = useIsFocused();
  useEffect(() => {
    if (Platform.OS !== "android" || !inFront) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", openPrevious);
    return () => sub.remove();
  }, [inFront]);
  // a visit to Remote starts its trail afresh: back never walks into sessions of an earlier visit
  useEffect(() => clearTrail, []);
  // the browser's Back and Forward between sessions (and out of a panel) are walked here, not by the router (./data/historyEntry.ts)
  useEffect(() => walkHistory((key) => useSessions.getState().showFromHistory(key)), []);
  const source = useCode((s) => s.source);
  // `focus` is a dev launch's way to the one session worth looking at in the scripted host
  // The state decides, the address follows (./data/sessions.ts `open`): a switch from the sidebar is not a navigation. An address that moved by any other means
  // (a link, a replace to a continuation or the newest) is the person's own and wins at once; `opened` is then brought to it, before paint.
  const opened = useSessions((s) => s.openKey);
  const addressSeen = useRef<string | undefined | null>(null);
  const moved = addressSeen.current !== asked && !isEcho(asked);
  useLayoutEffect(() => {
    const own = !takeEcho(asked);
    addressSeen.current = asked;
    noteAddress(asked);
    if (own && asked !== "focus" && useSessions.getState().openKey !== asked) useSessions.setState({ openKey: asked });
  }, [asked]);
  const addressed = asked === "focus" ? source?.focus : asked;
  const named = asked === "focus" || moved ? addressed : (opened ?? addressed);

  // no session named: the one that was open is on show again, else the newest (the ones waiting on you first), so the page is never a blank while there is something to read
  const loaded = useCode((s) => s.snapshot.loaded);
  const left = useKept((s) => s.open);
  const marks = useMarks((s) => s.marks);
  // the default (the newest) is chosen only once the cache has had its chance to give back the one that was open: a list that comes first would show the newest for a moment
  const settled = useCacheSettled();
  const holding = named === undefined && left === undefined && !settled;
  // the session on show stays until the person picks another: the newest is followed only while nothing is on show (first open, or the one shown was put away)
  const onShow = useRef<string | undefined>(undefined);
  // chosen in the selector: this screen draws again when the choice changes and not for each change of the list (a line arriving in the open session moves its time)
  // (the list itself is never read here: what this screen needs of it is the key chosen, and below that session's computer and kept id, each a value of its own)
  const sessionKey = useSessions((s) => (holding ? undefined : sessionToShow({ named, left, sessions: sessionsOf(s), loaded, marks, shown: onShow.current })));
  onShow.current = sessionKey;
  noteShown(sessionKey);
  // the wait's target: the session on show, or "new" once the list has said there is none (published before paint, so a switch raises the layer before the new thread is seen)
  const unavailable = useCode((s) => s.snapshot.unavailable);
  usePublishTarget(holding ? undefined : (sessionKey ?? (loaded ? NEW_KEY : undefined)));
  // the list answered and holds no session: the new-session screen is drawn, and there is nothing for bones to stand for (never on the answer of a source that is not there)
  useReleaseWhen(NEW_KEY, !holding && sessionKey === undefined && loaded && !unavailable, "nothing");
  const wait = useWait();
  useEffect(() => {
    setShown(sessionKey);
    // a session the address names is the one to come back to (a page that names none, a tab pressed again, the app opened again). The newest, shown because no
    // session is named, is not a choice: written, it would replace the one that was open before the cache has given that back
    if (named !== undefined && sessionKey !== undefined) keepOpen(sessionKey);
    return () => setShown(undefined);
  }, [sessionKey, named]);

  const _open = useCode((s) => s.open);
  // the stream opens when the connection speaks the data plane and this session's computer advertises it; the rows the device kept are drawn before that
  const hostOfShown = useSessions((s) => (sessionKey === undefined ? undefined : s.byKey[sessionKey]?.hostId));
  const streamingNow = () => getTransport() !== undefined && streamPathFor(hostOfShown);
  const streaming = useSyncExternalStore(onPathChange, streamingNow, streamingNow);
  // a screen pushed over this one leaves it mounted: the thread's background reads stop while it is not the one in front
  const focused = useIsFocused();
  const keptId = useSessions((s) => {
    const x = sessionKey === undefined ? undefined : s.byKey[sessionKey];
    const watch = x ? watchOf(x) : undefined;
    return watch ? cacheIdOf(watch) : undefined;
  });
  // the new thread has no layer to wait under: its first frame is the rows kept, so the wait is over in the frame the thread is first committed in (a layout
  // effect: an effect would cost one more commit with the thread laid out and not seen). A thread with nothing kept still waits for the stream.
  const drawn = streaming || (keptId !== undefined && cachedThread(keptId) !== null);
  useReleaseWhen(sessionKey ?? NEW_KEY, drawn && sessionKey !== undefined, "drawn");
  useLayoutEffect(() => {
    benchStage("cold", "routeMounted");
  }, []);
  useLayoutEffect(() => {
    if (sessionKey === undefined) return;
    benchAfterFrames("switch", "paint");
    if (drawn) benchAfterFrames("cold", "waitReleased");
  }, [sessionKey, drawn]);
  // the thread is memoized (./thread/ThreadView.tsx): handlers made once, so a draw of this screen is not a draw of the thread
  const waitNow = useRef(wait);
  waitNow.current = wait;
  const onEmptied = useCallback(() => router.replace("/code/new"), []);
  const onOpen = useCallback((key: string) => {
    waitNow.current?.release(key, "nothing");
    useSessions.getState().open(key);
  }, []);
  return (
    <Gate fixture={fixture}>
      {() =>
        holding ? (
          <PhoneTop />
        ) : sessionKey ? (
          <ThreadView sessionKey={sessionKey} live={streaming} focused={focused} onEmptied={onEmptied} onOpen={onOpen} />
        ) : (
          <NewThread onStarted={(session) => router.replace({ pathname: "/code/[id]", params: { id: session } })} />
        )
      }
    </Gate>
  );
}

/** The stream's state changes when the transport is bound, when the connection is welcomed, and when the device's cache opens (it holds the flag of what a computer spoke last time). */
function onPathChange(listener: () => void): () => void {
  const a = onTransportChange(listener);
  const b = onCodeCacheOpen(listener);
  return () => {
    a();
    b();
  };
}

/** The wait key of a Remote with no session to show. */
const NEW_KEY = "new";

/** `/code/new`: a session with nothing said in it yet. The first message makes the session's id and the page opens at `/code/<id>` at once (no cover, no handoff). */
export function NewScreen({ fixture }: { fixture?: string | undefined }) {
  useEffect(() => {
    setShown(undefined);
  }, []);
  // a new session has nothing to wait for: the person went to it, and the layer comes down for the visit
  useLeaveWait();
  return (
    <View style={styles.fill}>
      <Gate fixture={fixture}>{() => <NewThread onStarted={(session) => router.replace({ pathname: "/code/[id]", params: { id: session } })} />}</Gate>
    </View>
  );
}

/** This window's Mac, as the Remote switch sees it (see turnOn). */
function ownHands(): MacSwitch {
  const state = useHands.getState().state;
  return { here: HANDS_HERE && state !== null && state !== undefined && state.linked, on: state?.remote === true, set: setRemote };
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
