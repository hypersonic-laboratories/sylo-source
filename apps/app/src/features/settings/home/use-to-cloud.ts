/**
 * The move back to the cloud on the computer that leaves, for Pod and for its window (./MovingToCloud.tsx): the app's one run of it (./to-cloud-run.ts),
 * the press that starts it and opens the window, what the cloud tells this device, and the window's own read of this computer's `home_status`
 * while it shows. The window names its computer as its system does ("this Mac", "this PC").
 *
 * Dev, in the sample-data build: the window's `?leaving=` shows one state of ./move-back-sample.ts, and the press on Pod plays a whole move
 * (`?leaving=played`), back to the app once the cloud has it all.
 */
import type { HomeState } from "@sylo/protocol/client/home";
import { type Href, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { MOCK } from "@/api/config";
// without an extension, Metro takes home.ts on phones and home.web.ts on the web
import { windowHome } from "@/core/desktop/home";
import type { HomeStatus } from "@/core/desktop/home-commands";
import { thisComputer } from "@/core/home/copy";
import type { HomeBackSteps, HomeBackWord } from "@/core/home/transport";
import { thisSystem } from "@/features/onboarding/where/host";
import { DESKTOP } from "@/nav/desktop";
import { type SessionState, useSession } from "@/session/session";

import { type CloudSync, cloudSaysNothing, type MoveBack, moveBack, nextCloudSync } from "./move-back";
import { PLAYED, sampleMoveBack } from "./move-back-sample";
import { TO_CLOUD_HREF } from "./to-cloud";
import { followAccount, type LeaveRun, leaveRunner } from "./to-cloud-run";

const home = windowHome(DESKTOP);
const NOTHING = () => () => {};
/** How this window names its own computer: "this Mac", "this PC". */
const HERE = thisComputer(thisSystem);
/** How often this computer's status is read while its part of the move runs, for its steps and what its package sent (as the move in's are). */
const LEAVING_EVERY_MS = 400;
/** And once its part is done: the cloud's steps come over the chat, and only the leave's own record is read. */
const SETTLED_EVERY_MS = 3000;
/** How long a cloud synced in full may tell nothing of a move back before that is its word: a copy that stayed whole tells nothing at all. */
const QUIET_MS = 5000;
/** How long each step of the sample-data build's played move stands. */
const PLAY_STEP_MS = 1200;

/** The app's one run of the move back from this computer: the signed-in account's, cleared when it changes. */
export const leaveRun = leaveRunner({ home, source: () => useSession.getState().takeIn });
followAccount(useSession.subscribe, leaveRun);

/**
 * What this device has seen of its connection since its chain last turned (./move-back.ts `nextCloudSync`), watched for the app rather than a page:
 * a page that opens after the cloud's sync still knows whether it began after the turn.
 */
let cloudSync: CloudSync | undefined;
const syncListeners = new Set<() => void>();
let unwatchChat: () => void = () => {};

function watchChat(chat: SessionState["chat"]): void {
  unwatchChat();
  cloudSync = undefined;
  const look = () => {
    const snapshot = chat?.getSnapshot();
    const next = nextCloudSync(cloudSync, { synced: snapshot?.isSynced === true, held: snapshot?.isSyncHeld !== false, where: snapshot?.home?.where });
    if (cloudSync !== undefined && cloudSync.where === next.where && cloudSync.broke === next.broke && cloudSync.fresh === next.fresh) return;
    cloudSync = next;
    for (const listener of syncListeners) listener();
  };
  unwatchChat = chat === undefined ? () => {} : chat.subscribe(look);
  look();
}
watchChat(useSession.getState().chat);
useSession.subscribe((now, before) => {
  if (now.chat !== before.chat) watchChat(now.chat);
});

function subscribeSync(listener: () => void): () => void {
  syncListeners.add(listener);
  return () => syncListeners.delete(listener);
}

export function useLeaveRun(): LeaveRun {
  return useSyncExternalStore(leaveRun.subscribe, leaveRun.snapshot);
}

/**
 * The press on Pod's Move to the cloud, on the computer that hosts: the move starts (the computer's own sheet asks first) and its window opens in
 * Settings' place (`open`: ../shell/context.ts `useOpenPlace`, as Pod's move in opens its own). In the sample-data build the window plays a whole
 * move instead.
 */
export function moveToCloud(open: (href: Href) => void): void {
  if (MOCK) {
    open(`${TO_CLOUD_HREF}?leaving=played` as Href);
    return;
  }
  void leaveRun.start();
  open(TO_CLOUD_HREF as Href);
}

/**
 * What this device hears from the cloud of a move back (core/home/transport.ts `HomeView`): where its chain says the Sylo lives and the relay's state,
 * the cloud's steps and its word, and `quiet` once a sync of the cloud begun after the chain named it has told neither for `QUIET_MS`
 * (./move-back.ts `cloudSaysNothing`), counted again from each turn of the chain: the wait covers the word, sent just after the sync.
 */
export function useCloudWord(): {
  readonly view: { readonly where: "cloud" | "home"; readonly state: HomeState } | undefined;
  readonly back: HomeBackWord | undefined;
  readonly steps: HomeBackSteps | undefined;
  readonly quiet: boolean;
} {
  const chat = useSession((s) => s.chat);
  const subscribe = chat?.subscribe ?? NOTHING;
  const lives = useSyncExternalStore(subscribe, () => chat?.getSnapshot().home?.where);
  const state = useSyncExternalStore(subscribe, () => chat?.getSnapshot().home?.state);
  const back = useSyncExternalStore(subscribe, () => chat?.getSnapshot().home?.back);
  const steps = useSyncExternalStore(subscribe, () => chat?.getSnapshot().home?.steps);
  const sync = useSyncExternalStore(subscribeSync, () => cloudSync);
  const silent = cloudSaysNothing({ sync, steps, back });
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    setQuiet(false);
    if (!silent) return;
    const timer = setTimeout(() => setQuiet(true), QUIET_MS);
    return () => clearTimeout(timer);
  }, [silent, lives]);
  return { view: lives === undefined || state === undefined ? undefined : { where: lives, state }, back, steps, quiet: silent && quiet };
}

/** The sample-data build's whole move: each state of `PLAYED` in turn, standing at the last. */
function usePlayed(on: boolean): MoveBack | undefined {
  const [at, setAt] = useState(0);
  useEffect(() => {
    if (!on || at >= PLAYED.length - 1) return;
    const timer = setTimeout(() => setAt((i) => i + 1), PLAY_STEP_MS);
    return () => clearTimeout(timer);
  }, [on, at]);
  return on ? sampleMoveBack({ leaving: PLAYED[at] }) : undefined;
}

/**
 * The window's move back: where it stands (./move-back.ts), from this computer's status, the app's run of it and what the cloud tells; whether
 * the person said no on the computer's sheet; whether the status was read yet; and Try again. `sample`: a sample-data state shown as it is
 * (`static`, which never goes by itself) or a played move.
 */
export function useMoveToCloud(): {
  readonly move: MoveBack | undefined;
  readonly computer: string;
  readonly busy: boolean;
  readonly declined: boolean;
  readonly loaded: boolean;
  readonly sample: "static" | "played" | undefined;
  readonly retry: () => void;
} {
  const params = useLocalSearchParams<{ leaving?: string }>();
  const played = usePlayed(MOCK && params.leaving === "played");
  const fixed = MOCK && played === undefined ? sampleMoveBack(params) : undefined;
  const run = useLeaveRun();
  const word = useCloudWord();
  const [status, setStatus] = useState<Extract<HomeStatus, { ok: true }> | undefined>(undefined);
  // nothing to read off the desktop, or in the sample-data build
  const [loaded, setLoaded] = useState(!DESKTOP || MOCK);
  useEffect(() => {
    if (!DESKTOP || MOCK) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      const now = await home.status();
      if (gone) return;
      if (now.ok) setStatus(now);
      setLoaded(true);
      timer = setTimeout(() => void read(), run.busy ? LEAVING_EVERY_MS : SETTLED_EVERY_MS);
    };
    void read();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [run.busy]);
  const retry = useCallback(() => {
    if (!MOCK) void leaveRun.start();
  }, []);
  // the person's no closes this window only: a later one opens afresh
  useEffect(() => () => leaveRun.settled(), []);
  const sample = played !== undefined ? "played" : fixed !== undefined ? "static" : undefined;
  const move =
    played ??
    fixed ??
    moveBack({
      ...(status?.leave === undefined ? {} : { leave: status.leave }),
      ...(status?.leaveUnreadable === true ? { leaveUnreadable: true } : {}),
      asking: run.busy,
      ...(run.refused === undefined ? {} : { refused: run.refused }),
      ...(word.view === undefined ? {} : { view: word.view }),
      ...(word.steps === undefined ? {} : { steps: word.steps }),
      ...(word.back === undefined ? {} : { back: word.back }),
      quiet: word.quiet,
    });
  return { move, computer: HERE, busy: sample === undefined && run.busy, declined: sample === undefined && run.declined, loaded, sample, retry };
}
