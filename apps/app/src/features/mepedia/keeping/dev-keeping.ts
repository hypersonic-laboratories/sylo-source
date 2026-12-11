/**
 * Dev states for a signed-in build's "What Sylo keeps" (`/mepedia/memory?keeping=<name>`, the sample-data build only): the screen on
 * a setting shaped as your Sylo's real one, without signing in. A pretend session stands in for the live one: src/core's real chat
 * store over a socket that never touches the network, with the live holder (./live) and the live list (../noted/live) linked to it
 * exactly as a session links them, so every word, press and frame goes through the code a signed-in person's does. The pretend Sylo
 * on the far end (../noted/pretend) answers the way the real one does.
 *
 *   set          never set: remembering on, saying so on, nothing left out
 *   off          "Remember new things" off, and two topics left out
 *   quiet        "Say when it remembers" off
 *   full         a list with no room left: eight topics
 *   long         a list with no room left before it holds eight: four long topics
 *   slow         every answer takes a while: Turning off…, Adding…, Removing…
 *   silent       a change is never answered: "still waiting", and nothing is said to have happened
 *   busy         your Sylo turns every change down for now
 *   moved        the setting changes on another device just before each change from here arrives
 *   arrives      a change arrives from another device every few seconds, also while a topic is being typed
 *   unreadable   your Sylo can't read the setting it keeps, and this device never read one: Set it again
 *   damaged      the setting was read, and then your Sylo can no longer read it: Set it again writes the one read
 *   outdated     the setting was read, and then your Sylo can't read a later one than was read here: Set it again writes the topics
 *                read, with "Remember new things" off
 *   offline      the connection drops for good a moment after the setting shows
 *   unread       a connection that never opens
 *   never        connected, and the setting never comes
 *   sealed       your Sylo is sealed, with no keys
 *   older        a Sylo from before the setting
 *   dreams       the nightly tidy proposes two cards in the sync, to keep or drop: your Sylo answers and tells the card again
 *   rebuild-recent | rebuild-spent | rebuild-unavailable   Rebuild Mepedia is answered with that reason (the others start, then say running)
 *   rebuild-running | rebuild-done   Rebuild Mepedia shows 38 of 120 pages rewritten with the rest over the nights, or all 120 done
 *
 * Press the screen's own controls to play any of them on. `globalThis.__syloKeepingDev` (dev) holds the pretend Sylo, to change the
 * setting from the console as another device would (`sylo.elsewhereSets({ remember: false })`), and `asked()`, the changes the app
 * has sent. Nothing here runs outside the sample-data build, which no shipped app is (api/config.ts).
 */

import { t } from "@lingui/core/macro";
import { DREAM_MINOR, KEEPING_MINOR, REBUILD_PROGRESS_MINOR } from "@sylo/protocol/client/frames";
import { ChatStore } from "@/core/chat/store";
import { newId } from "@/core/platform/random";
import { LiveDreams } from "../dreams/live";
import { devNotes } from "../noted/dev-notes";
import { handOver } from "../noted/hand-over";
import { LiveNoted } from "../noted/live";
import { type PretendOptions, PretendSylo } from "../noted/pretend";
import type { MepediaSource } from "../noted/source";
import { NotedPages } from "../pages/noted";
import { LiveRebuild } from "../rebuild/live";
import { LiveKeeping } from "./live";

export const KEEPING_DEV_STATES = [
  "set",
  "off",
  "quiet",
  "full",
  "long",
  "slow",
  "silent",
  "busy",
  "moved",
  "arrives",
  "unreadable",
  "damaged",
  "outdated",
  "offline",
  "unread",
  "never",
  "sealed",
  "older",
  "dreams",
  "rebuild-recent",
  "rebuild-spent",
  "rebuild-unavailable",
  "rebuild-running",
  "rebuild-done",
] as const;
export type KeepingDevState = (typeof KEEPING_DEV_STATES)[number];

const TWO = ["health", "work gossip"];
/** Eight topics: as many as the list holds. */
const EIGHT = ["health", "work gossip", "my ex", "salary", "the move", "therapy", "politics", "dieting"];
/** Four topics as long as a topic may be: the list has no room for a fifth. */
const LONG = ["what the doctor said last spring", "the argument over the house sale", "everything about my old employer", "my sister's plan for the wedding"];

function optionsOf(state: KeepingDevState): Partial<PretendOptions> {
  switch (state) {
    case "off":
      return { keeping: { remember: false, leaveOut: TWO } };
    case "quiet":
      return { keeping: { say: false } };
    case "full":
      return { keeping: { leaveOut: EIGHT } };
    case "long":
      return { keeping: { leaveOut: LONG } };
    case "slow":
      return { keeping: { leaveOut: TWO }, after: 1800 };
    case "unreadable":
      return { keeping: { unavailable: true, version: 3 } };
    case "never":
      return { withholdsKeeping: true };
    case "sealed":
      return { sealed: true };
    case "older":
      return { minor: KEEPING_MINOR - 1 };
    case "dreams":
      return {
        keeping: { leaveOut: TWO },
        minor: DREAM_MINOR,
        dreams: [
          { id: "dream-page", kind: "page", title: t`A page for Maple Street Clinic`, facts: 3, subject: { name: "Maple Street Clinic", kind: "place" } },
          { id: "dream-link", kind: "link", title: t`Link Dana Reyes and Northside Climbing`, facts: 4 },
        ],
      };
    case "rebuild-recent":
      return { keeping: { leaveOut: TWO }, rebuild: { why: "recent" } };
    case "rebuild-spent":
      return { keeping: { leaveOut: TWO }, rebuild: { why: "spent" } };
    case "rebuild-unavailable":
      return { keeping: { leaveOut: TWO }, rebuild: { why: "unavailable" } };
    case "rebuild-running":
      return { keeping: { leaveOut: TWO }, rebuild: { progress: { done: 38, total: 120 } } };
    case "rebuild-done":
      return { keeping: { leaveOut: TWO }, rebuild: { progress: { done: 120, total: 120 } } };
    case "set":
      return {};
    default:
      return { keeping: { leaveOut: TWO } };
  }
}

/** Stands a pretend session up for `state`: the live holder of the setting, and the live list beside it, with no pages. */
export function standInKeeping(state: KeepingDevState): MepediaSource {
  const sylo = new PretendSylo({ now: () => Date.now(), after: 250, notes: devNotes(), minor: REBUILD_PROGRESS_MINOR, ...optionsOf(state) });
  let opens = 0;
  if (state === "silent") sylo.mute = (frame) => frame.type === "keeping_set";
  if (state === "busy") sylo.refuse = (frame) => (frame.type === "keeping_set" ? "busy" : undefined);
  if (state === "moved") {
    // another device flips whether it says so, just before what was asked from here arrives
    sylo.refuse = (frame) => {
      if (frame.type === "keeping_set") sylo.elsewhereSets({ say: !(sylo.keeping.setting?.say ?? true) });
      return undefined;
    };
  }
  const chat = new ChatStore({
    url: "wss://stand-in.invalid/connect",
    token: () => Promise.resolve("stand-in"),
    socket: () => {
      const nth = opens++;
      const socket = sylo.socket();
      const opensAtAll = state !== "unread" && (state !== "offline" || nth === 0);
      // after the store has taken it: a connection opens a moment later, as a real one does (one that never opens fails every time)
      setTimeout(() => (opensAtAll ? socket.open() : socket.drop()), nth === 0 ? 30 : 300);
      if (state === "offline" && nth === 0) setTimeout(() => socket.drop(), 2500);
      return socket;
    },
  });
  if (state === "damaged") setTimeout(() => sylo.damagesKeeping(), 3000);
  // a record three versions on from the one this device read: changed elsewhere, unseen here, before it broke
  if (state === "outdated") setTimeout(() => sylo.damagesKeeping(sylo.keeping.version + 3), 3000);
  if (state === "arrives") {
    let n = 0;
    setInterval(() => {
      n += 1;
      const now = sylo.keeping.setting;
      if (now === undefined) return;
      if (n % 3 === 0) sylo.elsewhereSets({ remember: !now.remember });
      else if (now.leaveOut.includes("money")) sylo.elsewhereSets({ leaveOut: now.leaveOut.filter((topic) => topic !== "money") });
      else sylo.elsewhereSets({ leaveOut: [...now.leaveOut, "money"] });
    }, 5000);
  }
  const noted = new LiveNoted({ newId, handOver });
  noted.link(chat);
  const keeping = new LiveKeeping({ newId });
  keeping.link(chat);
  const rebuild = new LiveRebuild({ newId });
  rebuild.link(chat);
  const dreams = new LiveDreams({ newId });
  dreams.link(chat);
  chat.start();
  (globalThis as { __syloKeepingDev?: unknown }).__syloKeepingDev = { sylo, asked: () => sylo.askedKeeping };
  return { noted, hasPages: false, pages: new NotedPages(noted), brings: noted, keeping, rebuild, dreams };
}
