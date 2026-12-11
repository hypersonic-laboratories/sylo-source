/**
 * The seam between onboarding and the computer that holds your Sylo. Everything the computer's side must provide passes here, and nothing
 * else in features/onboarding/where knows how it is done: docs/architecture/sylo-on-a-computer.md is the contract.
 *
 *   computersOffered                             // this build offers a Sylo on a computer at all (its environment)
 *   computerHome.holdsHere                       // and this computer can hold it itself (the desktop app on a Mac or PC that can)
 *   thisSystem                                   // "mac" | "pc" | undefined: which computer this window runs on, for the words
 *   await computerHome.takeIn((p) => show(p))    // this computer (the desktop app): your Sylo moves in here, step by step
 *   await computerHome.movedIn("MacBook Air")    // another computer, approved from this device: it says your Sylo lives there
 *   watchReady(movedChat, (state) => show(state)) // moved in here: the window stays until the chat answers your Sylo there (ready.ts)
 *
 * Two facts, never one: whether the computer path is offered (`computersOffered`, from the build's environment: phones, browsers and every
 * desktop window alike set up another computer there) and whether this window can hold your Sylo itself (`holdsHere`, so This computer is
 * offered). In the desktop app on a Mac or PC that can hold a Sylo (release.ts `computerHomeAvailable`, from the app's own facts), `computerHome`
 * is that computer's (`desktopComputerHome`): `takeIn` runs the app's take-in (`home_take_in`), posting the head the computer signed when it
 * asks, and reports each step from `home_status`. Anywhere else `holdsHere` is false and nothing here ever says a Sylo moved that didn't. `movedIn` resolves
 * only from this device's own verified chain naming the computer as the home and the relay saying it is online (`homeMovedIn`), never on
 * the backend's word, and only for the device the person approved: the pairing's name for it is turned into its device id from the approval
 * this device signed, or after a relaunch from its own verified device list (core/pairing/joined.ts). A phone, a browser and a window that
 * can't hold your Sylo get that side (`anotherComputerHome`) where the computer's setup is live (`onboarding.where` "on" in an environment
 * with computers); elsewhere they keep `noComputerHome`. The sample-data build plays the computer's side, so the walk can be seen whole.
 */
import { MOCK } from "@/api/config";
import { computerHomeAvailable, RELEASE } from "@/release";
// without an extension, Metro takes home.ts and desktop.ts on phones and their .web.ts on the web
import { windowHome } from "../../../core/desktop/home";
import { askHostFacts, type ComputerSystem, systemOf } from "../../../core/desktop/home-facts.ts";
import { windowNative } from "../../../core/desktop/native-window.ts";
import { approvedComputer, joinedDevice } from "../../../core/pairing/joined.ts";
import { DESKTOP } from "../../../nav/desktop";
import { useSession } from "../../../session/session.ts";

import { anotherComputerHome, type ComputerHome, desktopComputerHome, type HomeWatch, noComputerHome, sampleComputerHome } from "./computer";
import { type ReadyWatch, sampleReadyWatch } from "./ready";
import { whereMode } from "./route";

export {
  anotherComputerHome,
  type ComputerHome,
  desktopComputerHome,
  type HomeAnswer,
  homeMovedIn,
  MOVE_STEPS,
  type MoveProgress,
  type MoveStep,
  noComputerHome,
  sampleComputerHome,
} from "./computer";

/** What the desktop app says of this computer, read once, from the app itself; none outside it, nor in the sample-data build. */
const facts = MOCK || !DESKTOP ? undefined : askHostFacts(windowNative()?.door);

/** Where the session's chat says its Sylo lives: this device's own pinned chain, with the relay's word on the home's state. */
function chatWatch(): HomeWatch | undefined {
  const chat = useSession.getState().chat;
  // a connection that hasn't said where its Sylo lives yet reads as the cloud, which moves nothing in
  return chat === undefined ? undefined : { view: () => chat.getSnapshot().home ?? { where: "cloud", state: "offline" }, subscribe: chat.subscribe };
}

/**
 * The device the computer this device approved is, by the pairing's name for it: the approval held in memory, else this device's own
 * verified list read again (core/pairing/joined.ts). Undefined when it can't be told: none answers, or two do.
 */
async function joinedComputer(computer: string, setUpAt: number | null): Promise<Uint8Array | undefined> {
  const approved = approvedComputer();
  const held = joinedDevice({ computer, approved, listed: [], me: undefined, since: setUpAt });
  if (held.ok) return held.device;
  const devices = useSession.getState().devices;
  if (devices === undefined) return undefined;
  await devices.refresh().catch(() => undefined);
  const read = devices.getSnapshot();
  if (read.state !== "ready") return undefined;
  const me = read.devices.find((each) => each.isThis)?.id;
  const joined = joinedDevice({ computer, approved, listed: read.devices, me, since: setUpAt });
  return joined.ok ? joined.device : undefined;
}

/** The session's chat as it is now, watched across a new one (a sign-in again makes one), for the move in's last step. */
function windowChat(): ReadyWatch {
  return {
    view: () => useSession.getState().chat?.getSnapshot(),
    subscribe: (listener) => {
      let chat = useSession.getState().chat;
      let off = chat?.subscribe(listener) ?? (() => {});
      const offSession = useSession.subscribe((state) => {
        if (state.chat === chat) return;
        off();
        chat = state.chat;
        off = chat?.subscribe(listener) ?? (() => {});
        listener();
      });
      return () => {
        off();
        offSession();
      };
    },
    nudge: () => useSession.getState().chat?.retryNow(),
  };
}

/** The chat the move in's last step waits on (ready.ts); the sample-data build's answers a moment after, so the walk can be seen whole. */
export const movedChat: ReadyWatch = MOCK ? sampleReadyWatch() : windowChat();

/**
 * Whether this build offers the computer path at all: its environment carries a Sylo on a computer (release.ts `computerHomes`). The
 * sample-data build plays it, so its walk can be seen whole.
 */
export const computersOffered: boolean = MOCK || RELEASE.computerHomes;

/** Which computer this window runs on, for the words that name it ("this Mac", "this PC"): none on a phone, in a browser or on Linux. */
export const thisSystem: ComputerSystem | undefined = !DESKTOP ? undefined : MOCK ? sampleSystem() : systemOf(facts);

/** release.ts's answer for the window of `system`, or for phones, the web and Linux's window when there is none. */
export function whereOf(system: ComputerSystem | undefined): (typeof RELEASE.onboarding)["where"] {
  if (system === "pc") return RELEASE.onboarding.wherePc;
  if (system === "mac") return RELEASE.onboarding.whereMac;
  return RELEASE.onboarding.where;
}

/** The computer's setup is live in this build (state/onboarding.ts `WHERE_MODE`, from the same answer): only then is another computer waited for. */
const settingUp = whereMode(whereOf(thisSystem), computersOffered) === "on";

/**
 * The window's computer: the desktop window's own Mac or PC when it and the build can hold a Sylo; anywhere else, the side that waits for
 * another computer where the setup is live, and none where it isn't.
 */
function windowComputerHome(): ComputerHome {
  const holdsHere = DESKTOP && computerHomeAvailable(facts);
  if (!holdsHere) return settingUp ? anotherComputerHome({ watch: chatWatch, joined: joinedComputer }) : noComputerHome;
  return desktopComputerHome({
    holdsHere,
    home: windowHome(DESKTOP),
    source: () => useSession.getState().takeIn,
    // the window's own connection to its Sylo in the cloud, which a move begins on
    connection: () => useSession.getState().chat,
    watch: chatWatch,
    joined: joinedComputer,
  });
}

export const computerHome: ComputerHome = MOCK ? sampleComputerHome() : windowComputerHome();

/** Whether this window is offered This computer: the desktop app, on a computer that can hold your Sylo itself. */
export const holdsHere: boolean = DESKTOP && computerHome.holdsHere;

/**
 * The sample-data build's computer, in a browser tab that stands in for the desktop window: a Mac, or a PC once localStorage "sylo-dev-system"
 * is "pc" (set once, as "sylo-dev-desktop" is), so each page can be seen as either. Never read in a signed-in build.
 */
function sampleSystem(): ComputerSystem {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem("sylo-dev-system") === "pc" ? "pc" : "mac";
  } catch {
    // storage refused (a private window): the Mac, as before
    return "mac";
  }
}
