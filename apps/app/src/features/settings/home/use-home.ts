/**
 * The Settings row of a Sylo on a computer (./model.ts): this computer's own take-in from `home_status` (a Mac's or a PC's window only: read
 * when Settings shows, and every few seconds while a take-in runs), and this device's view of where its Sylo lives, from its own verified chain
 * and the relay's state, as the chat's connection keeps it (core/home/transport.ts). The window names its own computer as its system does
 * ("this Mac", "this PC"); any other device says "your computer".
 */
import type { HomeState } from "@sylo/protocol/client/home";
import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { MOCK } from "@/api/config";
// without an extension, Metro takes home.ts on phones and home.web.ts on the web
import { windowHome } from "@/core/desktop/home";
import type { HomeStatus, HomeWhere } from "@/core/desktop/home-commands";
import type { ComputerSystem } from "@/core/desktop/home-facts";
import type { ChainHome } from "@/core/devices/devices-core";
import { thisComputer } from "@/core/home/copy";
import { thisSystem } from "@/features/onboarding/where/host";
import { DESKTOP } from "@/nav/desktop";
import { useSession } from "@/session/session";
import { useOpenPlace } from "../shell/context";
import { dropAsker } from "./drop-ask";
import { leaveEnded } from "./leave";
import { computerNamed, HOME_WORDS, type HomePage, type HomeRowInput, homePage, homeRowLine, sampleHomeRow, sampleSystem, someComputer } from "./model";
import { type MoveBack, moveBack, moveBackLine, pastHead } from "./move-back";
import { sampleMoveBack } from "./move-back-sample";
import { type PodMode, podMode } from "./pod";
import { moveToCloud, useCloudWord, useLeaveRun } from "./use-to-cloud";

const home = windowHome(DESKTOP);
const NOTHING = () => () => {};
/** How often a take-in under way is read again while Settings shows. */
const RUNNING_EVERY_MS = 3000;
/** How often the move back is read while it runs, for its steps and what its package sent (as the take-in's are, where/computer.ts). */
const LEAVING_EVERY_MS = 400;
/** How this window names its own computer: "this Mac", "this PC". */
const HERE = thisComputer(thisSystem);

/** The row's line, or undefined for no row. In the sample-data build, `?home=` seeds it (./model.ts `sampleHomeRow`). */
export function useHomeRow(): string | undefined {
  const params = useLocalSearchParams<{ home?: string; where?: string }>();
  const sample = MOCK ? sampleHomeRow(params) : undefined;
  const chat = useSession((s) => s.chat);
  const subscribe = chat?.subscribe ?? NOTHING;
  // each a word, so the snapshot is the same while nothing changed
  const lives = useSyncExternalStore(subscribe, () => chat?.getSnapshot().home?.where);
  const state = useSyncExternalStore(subscribe, () => chat?.getSnapshot().home?.state);
  const [where, setWhere] = useState<HomeWhere | undefined>(undefined);
  useEffect(() => {
    if (!DESKTOP) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      const status = await home.status();
      if (gone) return;
      const now = status.ok ? status.where : undefined;
      setWhere(now);
      if (now?.place === "preparing" || now?.place === "moving") timer = setTimeout(() => void read(), RUNNING_EVERY_MS);
    };
    void read();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, []);
  if (sample !== undefined) return homeRowLine(sample);
  const view = lives === undefined || state === undefined ? undefined : { where: lives, state };
  return homeRowLine({ ...(where === undefined ? {} : { where }), ...(view === undefined ? {} : { view }), computer: computerNamed(where, HERE) });
}

/**
 * A sample's take-in, view and chain as the page reads them: a hosting computer's own window (`&where=mac` or `&where=pc`) says `home` and its chain
 * names it, unless `checking`, where neither its status nor its chain has answered yet; any other device's chain names another computer.
 */
function sampleSeen(
  sample: HomeRowInput,
  hosts: boolean,
  checking: boolean,
): { readonly where?: HomeWhere; readonly view?: { readonly where: "cloud" | "home"; readonly state: HomeState }; readonly chain?: ChainHome } {
  const home = sample.view?.where === "home";
  if (hosts && home && checking) {
    return { view: { where: "home", state: sample.view?.state ?? "online" } };
  }
  const here = hosts && home;
  return {
    ...(here ? { where: { place: "home", done: [] } } : sample.where === undefined ? {} : { where: sample.where }),
    ...(here || sample.view === undefined ? {} : { view: sample.view }),
    ...(home ? { chain: here ? "here" : "elsewhere" } : {}),
  };
}

/**
 * The Your Sylo page, now the foot of Pod (../PodScreen.tsx): its line, what it offers, and the move back from the computer that hosts (`leave`,
 * which opens the move's own window: ./MovingToCloud.tsx) or without it (`drop`, whose press opens its warning first: ./drop-ask.ts). Whether this
 * computer hosts is read from its `home_status` and from this device's own chain naming this very device, so a status not answered never makes
 * its window offer the drop.
 */
export function useHomePage(): {
  readonly line: string | undefined;
  readonly view: HomePage;
  /** Where the Sylo lives (./pod.ts), and how the computer is named here ("this Mac" or "this PC" in that computer's own window). */
  readonly mode: PodMode;
  readonly computer: string;
  /** The system of the computer this window hosts on, for what differs between a Mac and a PC. */
  readonly system: ComputerSystem | undefined;
  readonly where: HomeWhere | undefined;
  readonly busy: boolean;
  readonly left: boolean;
  readonly refused: string | undefined;
  /** The move back, from the press to the cloud saying it has everything (./move-back.ts), and its one line; undefined with none. */
  readonly move: MoveBack | undefined;
  readonly moveLine: string | undefined;
  readonly leave: () => void;
  /** The drop's warning is open: nothing is signed until `acceptDrop`. */
  readonly asking: boolean;
  /** The press on the drop: opens its warning. */
  readonly drop: () => void;
  /** The warning's accept: on to the presence check and the signing. */
  readonly acceptDrop: () => void;
  /** The warning's Not now: nothing is signed. */
  readonly cancelDrop: () => void;
} {
  const line = useHomeRow();
  const devices = useSession((s) => s.devices);
  const chat = useSession((s) => s.chat);
  // the computer this device's chain names: when it changes, whether it is this device is read again
  const homeDevice = useSyncExternalStore(chat?.subscribe ?? NOTHING, () => chat?.getSnapshot().home?.device);
  const { view: heard, back, steps, quiet } = useCloudWord();
  // the move back runs once for the app (./use-to-cloud.ts): the press opens its window in this page's place, and the move goes on whichever shows
  const run = useLeaveRun();
  const openPlace = useOpenPlace();
  const leave = useCallback(() => moveToCloud(openPlace), [openPlace]);
  const [where, setWhere] = useState<HomeWhere | undefined>(undefined);
  const [status, setStatus] = useState<Extract<HomeStatus, { ok: true }> | undefined>(undefined);
  const [chain, setChain] = useState<ChainHome | undefined>(undefined);
  const [left, setLeft] = useState(false);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  useEffect(() => {
    if (!DESKTOP) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      const status = await home.status();
      if (!here.current) return;
      setWhere(status.ok ? status.where : undefined);
      setStatus(status.ok ? status : undefined);
      // a move back past its head when the page opens has left already: the computer only waits for the cloud's word
      if (status.ok && status.leave !== undefined && leaveEnded(status)?.ok === true) setLeft(true);
      // a Mac or a PC that can't yet say where its take-in stands offers no move (./model.ts `homePage`), so it asks again
      if ((!status.ok || status.where === undefined) && thisSystem !== undefined) timer = setTimeout(() => void read(), RUNNING_EVERY_MS);
    };
    void read();
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (devices === undefined) {
      setChain(undefined);
      return;
    }
    let gone = false;
    devices.chainHome().then(
      (read) => {
        if (!gone) setChain(read);
      },
      () => {
        if (!gone) setChain(undefined);
      },
    );
    return () => {
      gone = true;
    };
  }, [devices, homeDevice]);
  // while the move back runs, its steps and what its package sent are read as they go, and where it ended once more when it stops
  useEffect(() => {
    if (!DESKTOP || MOCK) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      const status = await home.status();
      if (gone || !here.current) return;
      if (status.ok) setStatus(status);
      if (run.busy) timer = setTimeout(() => void read(), LEAVING_EVERY_MS);
    };
    void read();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [run.busy]);
  const params = useLocalSearchParams<{ home?: string; where?: string; back?: string; leaving?: string; checking?: string; drop?: string }>();
  // the sample-data build: `?home=` seeds where it lives, `&where=mac` or `&where=pc` that computer's own window (`&checking=1` before its status and
  // chain answer), `&back=1` the cloud's word once back (`fresh` with nothing kept, `bringing` with records still to put back), `&drop=ask` the drop's
  // warning open
  const sample = MOCK ? sampleHomeRow(params) : undefined;
  const system = sample === undefined ? thisSystem : sampleSystem(params);
  const checking = sample !== undefined && system !== undefined && params.checking !== undefined;
  const seen = sample === undefined ? { where, view: heard, chain } : sampleSeen(sample, system !== undefined, checking);
  const hosts = seen.where?.place === "home" || seen.chain === "here";
  // until this window knows it hosts, it names the computer as any other device does
  const computer = sample === undefined || checking ? (hosts ? HERE : someComputer()) : sample.computer;
  const told =
    MOCK && params.back !== undefined
      ? { ...(params.back === "fresh" ? {} : { from: Date.now() - 3_600_000 }), at: Date.now(), ...(params.back === "bringing" ? { left: 18, aside: 0 } : {}) }
      : back;
  const view = homePage({
    ...(seen.where === undefined ? {} : { where: seen.where }),
    ...(seen.view === undefined ? {} : { view: seen.view }),
    ...(seen.chain === undefined ? {} : { chain: seen.chain }),
    hostable: system !== undefined,
    computer,
    ...(told === undefined ? {} : { back: told }),
    now: Date.now(),
  });
  const opened = MOCK && params.drop === "ask";
  const asker = useMemo(() => dropAsker(() => devices?.dropHome(HOME_WORDS.dropPrompt), opened ? { asking: true, busy: false } : undefined), [devices, opened]);
  const ask = useSyncExternalStore(asker.subscribe, asker.snapshot);
  const mode = podMode({
    ...(seen.where === undefined ? {} : { where: seen.where }),
    ...(seen.view === undefined ? {} : { view: seen.view }),
    ...(seen.chain === undefined ? {} : { chain: seen.chain }),
  });
  // in the sample-data build, `&leaving=` seeds the move back's steps (./move-back-sample.ts), pressed or past its head as they would be
  const sampled = MOCK ? sampleMoveBack(params) : undefined;
  const move = sampled ?? (sample === undefined ? moveOf() : undefined);
  function moveOf(): MoveBack | undefined {
    return moveBack({
      ...(status?.leave === undefined ? {} : { leave: status.leave }),
      ...(status?.leaveUnreadable === true ? { leaveUnreadable: true } : {}),
      asking: run.busy,
      ...(run.refused === undefined ? {} : { refused: run.refused }),
      ...(seen.view === undefined ? {} : { view: seen.view }),
      ...(steps === undefined ? {} : { steps }),
      ...(told === undefined ? {} : { back: told }),
      quiet,
    });
  }
  const moveLine = move === undefined ? undefined : moveBackLine(move, computer);
  const pressed = sampled !== undefined && sampled.failed === undefined && !pastHead(sampled);
  const past = sampled !== undefined && pastHead(sampled);
  return {
    line,
    view,
    mode,
    computer,
    system,
    where: seen.where,
    busy: ask.busy || run.busy || pressed,
    left: left || run.left || past,
    refused: ask.refused ?? run.refused,
    move,
    moveLine,
    leave,
    asking: ask.asking,
    drop: asker.press,
    acceptDrop: () => void asker.accept(),
    cancelDrop: asker.cancel,
  };
}
