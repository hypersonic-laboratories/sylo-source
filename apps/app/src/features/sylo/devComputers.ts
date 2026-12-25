/**
 * The Computers tab's sample states, for the lab and headless looks (`/sylo?section=computer&computers=sample`): three open tasks (one needs you, one in
 * your hands, one working), one that ended, and a linked Mac asleep, drawn from the chat's own rows. Dev only: a release never reaches `seed`.
 *
 * Other looks, by the same parameter: `away` (a task working in the cloud, one in a Chrome whose Mac is offline and one in a Chrome that is offline itself: the rows say Disconnected where the tiles say Working), `stills` (the same with the box's stills, from devStills.ts: four open tasks with a still, one of them old, one open
 * task without, and the one that ended with its last frame), `chrome` (a Chrome of its own, one task on it), `both` (a Mac and a Chrome the server says are
 * one computer, the tasks on the Chrome), `browsers` (a Mac and two Chromes on it, in one row), `unlinked` (the same two with no link: a row each), `empty` (a Chrome and no task), `dupes` (a Mac linked twice, the cloud computer and a Chrome on that Mac, the task on the Chrome), `idle` (the `all` computers with no task open and one that ended), `pc` (a Mac, a Windows PC with its Chrome, the tasks on that Chrome, and a PC asleep that reads "PC"), `all` (the `stills` tasks and one on a Chrome, with the cloud computer, a Mac with its Chrome, a Chrome that only knows its system and a Mac that is offline).
 */
import type { ListedHost } from "@sylo/protocol/client/frames";
import { create } from "zustand";

import type { AssistantItem, ChatItem } from "@/features/chat/store";
import { useChat } from "@/features/chat/store";

import { useTaskThumbs } from "./taskThumbs";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const stills = __DEV__ ? (require("./devStills") as typeof import("./devStills")).SAMPLE_STILLS : undefined;

/** Hosts a sample look lists in place of the account's own: undefined outside it. */
export const useSampleHosts = create<{ hosts: readonly ListedHost[] | undefined }>(() => ({ hosts: undefined }));

export const SAMPLE_LOOKS = ["sample", "stills", "chrome", "both", "browsers", "unlinked", "empty", "dupes", "all", "idle", "away", "pc"] as const;
export type SampleLook = (typeof SAMPLE_LOOKS)[number];

function turn(
  id: string,
  at: number,
  site: string,
  title: string,
  browser: Partial<NonNullable<AssistantItem["browser"]>>,
  extra: Partial<AssistantItem> = {},
): ChatItem {
  return {
    kind: "assistant",
    id,
    trigger: "message",
    startedAt: at,
    firstEventAt: at,
    steps: [],
    text: "",
    textAt: at,
    textDone: true,
    phase: "working",
    completedAt: null,
    workedMs: null,
    browser: {
      session: { id: `s-${id}`, site: { domain: site }, title, url: site },
      at,
      run: id,
      log: [{ action: `Opened ${site}`, url: site, at }],
      ...browser,
    },
    ...extra,
  } as AssistantItem;
}

export function seedComputersSample(now: number, look: SampleLook = "sample"): void {
  const t = (minutes: number) => now - minutes * 60_000;
  // each task's run update names its host when it runs in a Chrome, as the edge sends it
  const onChrome = look === "sample" || look === "stills" || look === "empty" || look === "all" || look === "idle" ? {} : { hostId: "chrome-1" };
  const items: ChatItem[] =
    look === "empty"
      ? []
      : look === "away"
        ? [
            turn("g1", t(6), "google.com", "Flights to Tokyo", { action: "Comparing fares" }),
            turn("k1", t(5), "kayak.com", "Compare hotels in Lisbon", { action: "Reading the listings", hostId: "chrome-1" }),
            turn("w1", t(3), "century-cars.com", "Used cars under $20,000", { action: "Reading the listings", hostId: "chrome-2" }),
            turn("e1", t(190), "aircanada.com", "Check in for AC 881", { closedAt: t(180) }, { phase: "done", completedAt: t(180) }),
          ]
        : [
            turn(
              "u1",
              t(9),
              "united.com",
              "Hold seat on UA 837",
              { action: "Signing in", ...onChrome },
              { requests: [{ request: { id: "h1", kind: "handoff", reason: "united.com needs you to sign in." }, at: t(2) }] },
            ),
            turn("g1", t(6), "google.com", "Flights to Tokyo", { action: "Comparing fares" }),
            turn("b1", t(4), "bestbuy.com", "AirPods price", { action: "Reading the price", control: { since: t(1) }, ...(look === "chrome" ? {} : onChrome) }),
            ...(look === "stills" || look === "all"
              ? [turn("w1", t(3), "century-cars.com", "Used cars under $20,000", { action: "Reading the listings" })]
              : []),
            ...(look === "stills" || look === "all" ? [turn("n1", t(2), "opentable.com", "Table at Lume for 7pm", { action: "Opening the page" })] : []),
            ...(look === "all" ? [turn("k1", t(5), "kayak.com", "Compare hotels in Lisbon", { action: "Reading the listings", hostId: "chrome-1" })] : []),
            turn("e1", t(190), "aircanada.com", "Check in for AC 881", { closedAt: t(180) }, { phase: "done", completedAt: t(180) }),
          ];
  useChat.setState({ items: look === "idle" ? items.filter((each) => each.id === "e1") : items });
  // the stills the box would have sent: all fresh but one that is a minute old; the table task has none yet
  useTaskThumbs.getState().reset();
  if (stills && (look === "stills" || look === "all")) {
    const { set } = useTaskThumbs.getState();
    const meta = (ago: number) => ({ at: now - ago, w: 128, h: 256 });
    set("u1", stills.united, meta(3000));
    set("g1", stills.google, meta(6000));
    set("b1", stills.bestbuy, meta(70_000));
    set("w1", stills.cars, meta(2000));
    set("e1", stills.aircanada, meta(180 * 60_000));
  }
  const mac = (state: ListedHost["state"], extra: object = {}): ListedHost =>
    ({
      hostId: "mac-1",
      platform: "macos",
      state,
      since: t(30),
      linkedAt: t(60 * 24),
      ...(state === "offline" ? {} : { label: "Bison" }),
      ...extra,
    }) as ListedHost;
  const chrome = (extra: object = {}): ListedHost =>
    ({ hostId: "chrome-1", platform: "chrome", state: "ready", since: t(30), linkedAt: t(60 * 24), label: "Work laptop", ...extra }) as ListedHost;
  const looks: Record<SampleLook, readonly ListedHost[]> = {
    idle: [
      { hostId: "box-1", platform: "cloud", state: "ready", since: t(40), linkedAt: t(60 * 24 * 20) } as ListedHost,
      mac("ready", { machine: "m-1" }),
      chrome({ machine: "m-1", label: "Bison" }),
    ],
    all: [
      { hostId: "box-1", platform: "cloud", state: "ready", since: t(40), linkedAt: t(60 * 24 * 20) } as ListedHost,
      mac("ready", { machine: "m-1" }),
      chrome({ machine: "m-1", label: "Bison" }),
      chrome({ hostId: "chrome-2", label: "Windows" }),
      mac("offline", { hostId: "mac-2", machine: "m-2" }),
    ],
    away: [
      { hostId: "box-1", platform: "cloud", state: "ready", since: t(40), linkedAt: t(60 * 24 * 20) } as ListedHost,
      mac("offline", { machine: "m-1" }),
      chrome({ machine: "m-1", label: "Bison" }),
      chrome({ hostId: "chrome-2", label: "Windows", state: "offline" }),
    ],
    sample: [mac("offline")],
    stills: [mac("offline")],
    chrome: [chrome()],
    both: [mac("ready", { machine: "m-1" }), chrome({ machine: "m-1", label: "Bison" })],
    browsers: [
      mac("ready", { machine: "m-1" }),
      chrome({ machine: "m-1", label: "Work laptop" }),
      chrome({ hostId: "chrome-2", machine: "m-1", label: "Studio" }),
    ],
    unlinked: [mac("ready"), chrome({ label: "Bison" })],
    empty: [chrome()],
    // what an account that linked its Mac twice (the old link is still listed) and has a parked cloud computer lists
    pc: [
      mac("ready", { machine: "m-1" }),
      mac("ready", { hostId: "pc-1", platform: "windows", machine: "m-pc", label: "Desk" }),
      chrome({ machine: "m-pc", label: "Windows" }),
      mac("offline", { hostId: "pc-2", platform: "windows", machine: "m-pc2" }),
    ],
    dupes: [
      mac("offline", { hostId: "mac-old", machine: "m-1", linkedAt: t(60 * 24 * 9) }),
      mac("offline", { machine: "m-1" }),
      { hostId: "box-1", platform: "cloud", state: "offline", since: t(40), linkedAt: t(60 * 24 * 20) } as ListedHost,
      chrome({ machine: "m-1", label: "Bison" }),
    ],
  };
  useSampleHosts.setState({ hosts: looks[look] });
}
