/**
 * Remote's host: the layout all of its routes sit in, inside the app's tabs (so the app's own sidebar is beside it or under it). It decides where the sessions come from and keeps that for as long as Remote is open, so the
 * list and a session share one source and going between them loses nothing.
 *
 *   scripted host    a dev build with `?fixture=<scenario>` (fixture.ts): what the proof renders and a design review use, never a real program
 *   your Macs        the client protocol's `remote_*` frames over your Sylo (live.ts), once Remote is turned on (Remote's own page offers it)
 *
 * Until it is added, the page offers to turn it on. Without a signed-in connection to your Sylo (`useCodeLink`, link.ts, the one seam), a built one says
 * Remote can't be reached right now, and the list shows that instead of an empty one.
 */

import { t } from "@lingui/core/macro";
import { Redirect, Stack, useIsFocused, usePathname } from "expo-router";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AppState, StyleSheet, View } from "react-native";
import { useAppsRecord } from "@/apps/record";
import { appById } from "@/apps/registry";
import { flushCache } from "@/core/cache/cache";
import { tauriInvoke } from "@/core/desktop/hands.web";
import { useGuest } from "@/core/guest";
import { useTheme } from "@/design";
import { useSearchOpen } from "@/features/chat/search/open-search";
import { WaitFrame } from "@/features/chat/ThreadWait";
import { useHands } from "@/features/hands/store";
import { layoutOpensThread } from "@/lazy/remoteThread";
import { useAppKey } from "@/nav/app-keys";
import { provideSidebar } from "@/nav/app-sidebar";
import { BarKeyContext } from "@/nav/tabs";
import { useSession } from "@/session/session";
import { ArchiveUndo, SidebarUndo } from "./ArchiveUndo";
import { benchStage } from "./bench";
import { CodeSearch } from "./CodeSearch";
import { CodeSidebarSection, openNewSession, openRemoteSettings } from "./CodeSidebarColumn";
import { bindCodeCache } from "./data/cache";
import { devMac } from "./data/devMac";
import { planeListHosts } from "./data/list-source";
import { useSessions } from "./data/sessions";
import { bindTransport, getTransport, transportChanged } from "./data/transport";
import { rowOfWatched } from "./data/watch";
import { wholeFile } from "./data/wholeFile";
import { openDevCache } from "./devCache";
import { sweepHeld } from "./file-source";
import { createFixture } from "./fixture";
import { useAskFolders, useFolders } from "./folders";
import { keepIndex } from "./kept";
import { createCodeLink, type RemoteChat, sendViaOf, streamLinkOf } from "./link";
import { keepList } from "./listKept";
import { createLive, type RemoteLink, unavailableSource } from "./live";
import { keepMarks } from "./marksKept";
import { keepModels } from "./modelsKept";
import { keepMoves } from "./movesKept";
import { PhoneTop } from "./PhoneTop";
import { provideWholeFile } from "./preview";
import { useReadState } from "./readState";
import { keepRead } from "./readStateKept";
import { scriptBubble, scriptInvisible, scriptPeers, scriptSylo, scriptTasks, useScript, useScriptHost, useScriptOptions, useScriptPlane } from "./script";
import { keepSettings } from "./settingsKept";
import { setup } from "./setup";
import type { CodeSource } from "./source";
import { staleHostsOf } from "./staleHost";
import { isKeptView, resetCode, setForeground, useCode } from "./store";
import { createWait, WAIT_MAX } from "./threadWait";
import { codeTurnedOff } from "./turnedOff";
import { useMarksSync } from "./useMarksSync";
import { HIDDEN, useHeld, useStanding, WaitContext } from "./waitLayer";
import { keepWords } from "./wordsKept";

/**
 * The sessions are listed in the app's sidebar, with Remote's own settings behind its gear. The slot is provided when this module loads, not in an effect of
 * the layout: a cold start straight into Remote draws the sidebar in the frames before the layout's effects run, and it must be Remote's from the first.
 */
provideSidebar("remote", {
  Section: CodeSidebarSection,
  ownList: true,
  get title() {
    return t`Sylo Code`;
  },
  Over: SidebarUndo,
  // words are read when the sidebar draws, so each is a getter and follows the language
  settings: {
    get label() {
      return t`Code settings`;
    },
    run: openRemoteSettings,
  },
  search: {
    Screen: CodeSearch,
    get hint() {
      return t`Searches your coding sessions and their messages`;
    },
  },
  add: {
    get label() {
      return t({ message: "New", context: "start a new coding session" });
    },
    get hint() {
      return t`Starts a coding session on one of your computers`;
    },
    run: openNewSession,
  },
});

/** Remote's link on the signed-in chat, or none while there is no chat (the list then says Remote can't be reached). */
function useCodeLink(): RemoteLink | undefined {
  const chat = useSession((s) => s.chat);
  return useMemo(() => (chat === undefined ? undefined : createCodeLink(chat as unknown as RemoteChat)), [chat]);
}

/**
 * The app in front and Remote the page on show, or not, for the polls: a phone in a pocket, a hidden tab, and a tab bar that has another app focused ask
 * nothing of your Mac (Remote's layout stays mounted under the app once opened, as every tab does).
 */
let onShow = true;
const comeBack = new Set<() => void>();
const IN_FRONT = {
  active: () => onShow && AppState.currentState === "active",
  onActive: (listener: () => void) => {
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active" && onShow) listener();
    });
    comeBack.add(listener);
    return () => {
      sub.remove();
      comeBack.delete(listener);
    };
  },
};

// the person's own words in their sessions survive closing the app, sealed on this device, and their switches are kept on it
keepWords();
keepSettings();
keepMarks();
keepRead();
keepMoves();
// a copy of a file a kill left in this phone's cache mid-preview is the person's file, unmasked: it goes now, before any new one is written
sweepHeld();
keepModels();
// the sessions last seen, drawn in the first frame (./listKept.ts)
keepList();
// the open session and where each was left, and the lines of the newest sessions (./kept.ts)
keepIndex();

export function CodeLayout() {
  // ⌘K: Remote's own search over its sessions (nav/app-keys.ts), the one the sidebar's field opens
  useAppKey("remote", "search", () => useSearchOpen.getState().show("", "remote"));
  const { colors } = useTheme();
  const shipped = appById("remote") !== undefined;
  const scripted = useScript();
  const troubles = useScriptOptions();
  const scriptHost = useScriptHost();
  const record = useAppsRecord();
  const link = useCodeLink();
  const plane = useScriptPlane();
  const chat = useSession((s) => s.chat);
  // a guest login is there for Code alone, which the edge sends it whatever the account's app record says
  const guest = useGuest();
  const added = record.added("remote") || guest;
  // whether Remote is off now, for a forget that waits for the cache to open (./kept.ts `forgetKept`)
  const off = useRef(false);
  const scriptedHost = useRef<ReturnType<typeof createFixture> | undefined>(undefined);
  off.current = !added && scripted === undefined && record.ready;

  // the person's names, archives and deletes go to their Sylo and come back from it, for every device (./marksSync.ts)
  // a guest does not carry the owner's marks or setup asks: it only reads
  useMarksSync(added && !guest && scripted === undefined);

  const focused = useIsFocused();
  useEffect(() => {
    setForeground(IN_FRONT);
    return () => setForeground(undefined);
  }, []);
  // the app leaving the front (a tab hidden or reloaded, a phone put away) writes what the cache still holds back: the session left open and where each was left
  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) => {
      if (next !== "active") flushCache();
    });
    return () => sub.remove();
  }, []);
  useEffect(() => {
    onShow = focused;
    if (focused) for (const listener of comeBack) listener();
  }, [focused]);
  // dev only: a scripted launch has no sign-in, so its cache is opened over a shelf of its own (./devCache.ts)
  useEffect(() => {
    if (scripted !== undefined) void openDevCache();
  }, [scripted]);
  // this Mac's own Remote switch is where an answer can change under the screen: what was said of it before is not true now, so it is asked again
  const hereRemote = useHands((s) => s.state?.remote);
  useEffect(() => {
    useFolders.getState().clear();
  }, [hereRemote]);
  // each computer that is on is asked what it can start in: its answer is also how Remote knows a computer has Remote off
  useAskFolders();
  // THE DATA PLANE: the transport is bound while the connection speaks it (or a dev launch asked for the scripted Mac), the sealed cache of the threads follows the
  // device's keys, and the sessions the connection lists are mirrored into the store the new thread reads. Without it the old path runs, unchanged.
  useEffect(() => {
    bindCodeCache();
    provideWholeFile(wholeFile);
  }, []);
  useEffect(() => {
    const sourceNow = () => useCode.getState().source;
    const sessionOf = (hostId: string, session: string) => rowOfWatched(useCode.getState().snapshot.sessions, hostId, session);
    if (scripted !== undefined && plane) {
      const mac = devMac({ bubble: scriptBubble(), tasks: scriptTasks(), bySylo: scriptSylo(), invisible: scriptInvisible(), peers: scriptPeers() });
      bindTransport(mac.link, mac.sendVia);
      return () => bindTransport(undefined);
    }
    const remoteChat = chat as unknown as RemoteChat | undefined;
    const stream = added && scripted === undefined && remoteChat !== undefined ? streamLinkOf(remoteChat) : undefined;
    // the desktop window reaches its own computer without the edge (./data/ipc-link.ts, chosen by the transport alone); elsewhere there is no `invoke` and it stays unused
    const local = { invoke: tauriInvoke, token: () => useSession.getState().edgeToken };
    bindTransport(stream, stream ? sendViaOf(sourceNow, sessionOf) : undefined, stream ? local : undefined);
    // the welcome (which names the data plane) changes nothing the screen subscribed to: it is told here, so the thread drawn ahead of it opens its stream at once
    let off: (() => void) | undefined;
    if (stream && remoteChat) {
      const welcomed = () => (remoteChat.getSnapshot().history?.connection ?? 0) > 0;
      let speaks = stream.takesStream();
      let came = welcomed();
      off = remoteChat.subscribe(() => {
        const nowSpeaks = stream.takesStream();
        const nowCame = welcomed();
        if (nowSpeaks === speaks && nowCame === came) return;
        speaks = nowSpeaks;
        came = nowCame;
        if (nowCame) benchStage("cold", "welcome");
        transportChanged(nowCame ? { speaks: nowSpeaks } : undefined);
      });
    }
    return () => {
      off?.();
      bindTransport(undefined);
    };
  }, [added, scripted, plane, chat]);
  // each linked computer gets its own session list channel, once (the transport asks again after a reconnect)
  const hostList = useCode((s) => s.snapshot.hosts);
  // a record of a Mac that is linked again is not asked: the live record lists the same sessions (./staleHost.ts)
  const staleIds = useMemo(() => staleHostsOf(hostList), [hostList]);
  const hostIds = useMemo(
    () =>
      hostList
        .filter((h) => !staleIds.has(h.id))
        .map((h) => h.id)
        .join(","),
    [hostList, staleIds],
  );
  useEffect(() => {
    if (hostIds !== "") getTransport()?.listHosts(hostIds.split(","));
  }, [hostIds, chat, scripted, plane]);
  useEffect(() => {
    const mirror = () => {
      const { snapshot } = useCode.getState();
      const { sessions } = snapshot;
      // the first list this device sees is where unread starts: what is quieter than it counts as read
      if (snapshot.loaded && !snapshot.unavailable && !isKeptView(snapshot)) useReadState.getState().begin(Date.now());
      // the plane's list is the one source for a computer that takes a send by session id; the connection's own list feeds only the older computers (and the rows the edge kept for them)
      // the scripted host (a development launch) has no list channel on its scripted Mac: its own list stands for the plane's
      const modern = planeListHosts(snapshot.hosts, { scripted: scripted !== undefined });
      useSessions.getState().dropHosts(new Set(staleHostsOf(snapshot.hosts).keys()));
      useSessions.getState().setAll(sessions.filter((s) => !modern.has(s.hostId)));
    };
    mirror();
    return useCode.subscribe(mirror);
  }, [scripted]);

  // the source is made where it is attached, so a pass that is undone (a strict-mode remount, the person turning Remote off) disposes what it made
  useEffect(() => {
    const source: CodeSource | undefined =
      scripted !== undefined ? createFixture(scripted, troubles) : added ? (link ? createLive(link) : unavailableSource()) : undefined;
    if (!source) {
      // Remote off: what the person said in them goes from this device too
      if (!added && scripted === undefined) {
        codeTurnedOff(record.ready, () => off.current);
      }
      return;
    }
    useCode.getState().attach(source);
    // a development build lets a script drop and bring back the scripted computer (`__remoteFixture.setHostOnline(id, false)`), as a Mac that restarts does
    if (__DEV__ && scripted !== undefined && "setHostOnline" in source) (globalThis as { __remoteFixture?: unknown }).__remoteFixture = source;
    scriptedHost.current = scripted !== undefined && "setHostOnline" in source ? (source as ReturnType<typeof createFixture>) : undefined;
    return () => resetCode();
  }, [added, link, scripted, troubles, record.ready]);
  // the address of a scripted launch says whether its computer is away (`_away`) or back (`_back`): a picture of the offline view takes it away and brings it back by address
  useEffect(() => {
    const host = scriptedHost.current;
    if (host === undefined || scriptHost === undefined) return;
    for (const h of host.snapshot().hosts) host.setHostOnline(h.id, scriptHost === "back");
  }, [scriptHost, scripted, troubles, record.ready]);

  // Turning Remote on sets each Mac up to follow its Claude Code sessions, and says how it stands; turning it off, from here or from the Hub, takes that away
  const source = useCode((s) => s.source);
  // the screen being shown is the one other time a computer is looked at (and not again within a minute)
  useEffect(() => {
    setup.shown();
  }, []);
  const online = useCode((s) =>
    s.snapshot.hosts
      .filter((h) => h.online)
      .map((h) => h.id)
      .join(","),
  );
  const on = (added && !guest) || scripted !== undefined;
  useEffect(() => {
    if (on && source?.setup && online !== "") void setup.arrive(source, online.split(","));
  }, [on, source, online]);
  const was = useRef({ added, source, hosts: online });
  useEffect(() => {
    const before = was.current;
    if (before.added && !added && before.source?.setup && before.hosts !== "") void setup.disable(before.source, before.hosts.split(","));
    was.current = { added, source: source ?? before.source, hosts: online !== "" ? online : before.hosts };
  }, [added, source, online]);

  // The thread's wait: one layer, owned here, standing from this layout's first render (when the address opens a thread) until the thread says it is drawn or has nothing to show
  // (./threadWait.ts). The thread is laid out under it and not seen. Its cap starts from the later of the layer going up and a source being attached, once for each time it goes up.
  const pathname = usePathname();
  const opensThread = layoutOpensThread(pathname);
  const [wait] = useState(() => createWait(opensThread));
  const hiding = useHeld(wait) && opensThread;
  const { standing, episode } = useStanding(wait);
  const attached = source !== undefined;
  useLayoutEffect(() => {
    if (!opensThread) wait.leave();
  }, [wait, opensThread]);
  useEffect(() => {
    if (!standing || !attached) return;
    const t = setTimeout(wait.cap, WAIT_MAX);
    return () => clearTimeout(t);
  }, [wait, standing, episode, attached]);

  // a build that doesn't ship Remote (production's) has no such address: a stale link lands in Chat, like a tab the build lacks
  if (!shipped) return <Redirect href="/chat" />;
  return (
    <WaitContext value={wait}>
      <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>
        {/* always mounted: a phone hands the screens their address's query, and the layout alone never sees it. While the wait stands it is laid out and measured, and not seen or reached */}
        <View style={hiding ? HIDDEN.style : styles.fill} pointerEvents={hiding ? "none" : "box-none"} {...(hiding ? HIDDEN.props : null)}>
          {/* Remote has no TabStack, so this is what lets its screens' bar claims land (nav/under-bar.ts): without it the bar's live blur ran over every frame of the thread */}
          <BarKeyContext value="remote">
            <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg.canvas }, animation: "default" }}>
              <Stack.Screen name="index" />
              <Stack.Screen name="[id]" />
              <Stack.Screen name="new" />
              <Stack.Screen name="settings" />
            </Stack>
          </BarKeyContext>
        </View>
        {hiding ? <WaitFrame /> : null}
        {/* the wait covers the page's own header: on a phone the sidebar stays in reach over it */}
        {hiding ? <PhoneTop /> : null}
        <ArchiveUndo />
      </View>
    </WaitContext>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
