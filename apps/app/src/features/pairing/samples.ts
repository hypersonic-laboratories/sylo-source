/**
 * Dev only, in the sample-data build: the pairing screens in each state, from `?state=`, for looking at them without two phones and a
 * backend. Every sentence is the core's own (src/core/pairing/words.ts). `ended-<code>` shows the ending a code gives.
 *
 *   /pairing/join?state=idle|starting|showing|typing|typing-half|typing-typo|finding|waiting|joining|joined|ended-<code>|unavailable
 *   /pairing/add?state=idle|showing|typing|typing-typo|waiting|asking|asking-unknown|asking-<cancelled|unavailable|keys_moving>|approving|adding|added|
 *     ended-<code>|unavailable
 *   /pairing/add?state=web-asking|web-mine|web-named|web-cancelled|web-shared|web-approving|web-adding|web-added|web-declined|web-expired: a browser asking to log in
 *   /pairing/add?state=computer-asking|computer-bound|computer-approving|computer-limit: a computer asking to sign in for you, its passkey synced or kept on it
 *   /pairing/add?state=chrome-asking|chrome-here|chrome-approving|chrome-added: Sylo in Chrome asking, from another computer or from this Mac
 *   /pairing/add?camera=0&state=showing|typing: the same on a device with no camera, as the desktop app on a Mac (Type a code, not Scan instead)
 *   /pairing/here?state=showing|showing-code|starting|waiting|joining|joined|ended-<code>|unavailable: a new computer's first screen
 *   /pairing/add?state=scan|scan-stray|scan-denied|scan-asking, and the same on /pairing/join: the scanner's page, the camera a stand-in
 */

import { t } from "@lingui/core/macro";
import type { ApprovePairingState, JoinPairingState } from "@/core/pairing/use-pairing";
import { askingProblem, askingWords, ended, handsAskingWords, typedLine, webAskingWords, webDeviceAskingWords } from "@/core/pairing/words";
import type { HereView } from "./HereScreen";
import type { ScanStatus } from "./scan-parts";

const CODE = "K7MPQ-9WX4J";
const LINK = "https://link.staging.sylo.im/p#K7MPQ9WX4J";
const PLACE = { country: "MX", region: "CDMX", city: "Mexico City" } as const;
const LABEL = "Pixel 9 on Android 17";
const BROWSER = "Chrome on macOS";
const none = () => undefined;
const CALLS = { show: none, type: none, setTyped: none, submit: none, retry: none, takeHanded: none };

/** The ending codes a sample can show, each a sentence of its own. */
export const JOIN_ENDINGS = [
  "declined",
  "expired",
  "not_found",
  "wrong_role",
  "pairing_taken",
  "wrong_kind",
  "open_failed",
  "head_missing",
  "wrong_account",
  "network",
  "rate_limited",
  "no_check",
  "keys",
  "no_device",
  "stale_request",
  "unexpected",
] as const;

export const ADD_ENDINGS = [
  "declined",
  "expired",
  "not_found",
  "wrong_role",
  "pairing_taken",
  "wrong_code",
  "wrong_kind",
  "wrong_pairing",
  "head_conflict",
  "claim_lapsed",
  "network",
  "rate_limited",
  "no_device",
  "stale_request",
  "unexpected",
] as const;

export function sampleJoin(state: string | undefined): JoinPairingState {
  const base: JoinPairingState = { ...CALLS, step: "idle", typed: "", secondsLeft: undefined, isAvailable: true };
  switch (state) {
    case "starting":
      return { ...base, role: "show", step: "starting" };
    case "showing":
      return { ...base, role: "show", step: "showing", code: CODE, link: LINK, expires: 0, secondsLeft: 42 };
    case "typing":
      return { ...base, role: "type", step: "typing" };
    case "typing-half":
      return { ...base, role: "type", step: "typing", typed: "K7MPQ-9W" };
    case "typing-typo":
      return { ...base, role: "type", step: "typing", typed: "K7MPQ-9WX4K", typedProblem: typedLine("bad_check") };
    case "finding":
      return { ...base, role: "type", step: "finding", typed: CODE };
    case "waiting":
      return { ...base, role: "show", step: "waiting" };
    case "joining":
      return { ...base, role: "show", step: "joining" };
    case "joined":
      return { ...base, role: "show", step: "joined" };
    case "unavailable":
      return { ...base, isAvailable: false };
    default:
      if (state?.startsWith("ended-")) {
        return { ...base, role: "show", step: "ended", ended: ended(state.slice("ended-".length), "joiner") };
      }
      return base;
  }
}

export function sampleAdd(state: string | undefined): ApprovePairingState {
  const base: ApprovePairingState = {
    ...CALLS,
    approve: none,
    decline: none,
    choose: none,
    nameComputer: none,
    chooseTalk: none,
    stop: none,
    step: "idle",
    typed: "",
    secondsLeft: undefined,
    isAvailable: true,
  };
  const asking = { kind: "device" as const, label: LABEL, place: PLACE };
  const browser = { role: "type" as const, asking: { kind: "browser" as const, label: BROWSER, place: PLACE }, words: webAskingWords(BROWSER, PLACE) };
  const chrome = (onThisComputer: boolean) => ({
    role: "type" as const,
    asking: {
      kind: "browser" as const,
      label: t`Studio Mac`,
      place: PLACE,
      hands: true as const,
      ...(onThisComputer ? { onThisComputer: true as const } : {}),
    },
    words: handsAskingWords("Studio Mac", PLACE, onThisComputer),
  });
  const computer = (be: boolean, bs: boolean) => {
    const web = { scopes: ["connectors", "conversation", "core", "files", "profile", "vault"], be, bs, until: 0 };
    return {
      role: "type" as const,
      asking: { kind: "device" as const, label: t`Chrome on MacBook Pro`, place: PLACE, web },
      words: webDeviceAskingWords("Chrome on MacBook Pro", PLACE, web),
    };
  };
  switch (state) {
    case "computer-asking":
      return { ...base, ...computer(true, true), step: "asking" };
    case "computer-bound":
      return { ...base, ...computer(false, false), step: "asking" };
    case "computer-approving":
      return { ...base, ...computer(true, true), step: "approving" };
    case "computer-limit":
      return { ...base, role: "type", step: "ended", ended: ended("web_limit", "approver") };
    case "chrome-asking":
      return { ...base, ...chrome(false), step: "asking" };
    case "chrome-here":
      return { ...base, ...chrome(true), step: "asking" };
    case "chrome-approving":
      return { ...base, ...chrome(true), step: "approving" };
    case "chrome-added":
      return { ...base, ...chrome(true), step: "added" };
    case "web-asking":
    case "web-mine":
      return { ...base, ...browser, step: "asking", length: "mine" };
    case "web-named":
      return { ...base, ...browser, step: "asking", length: "mine", computer: "Studio Mac" };
    case "web-shared":
      return { ...base, ...browser, step: "asking", length: "shared" };
    case "web-cancelled":
      return { ...base, ...browser, step: "asking", length: "mine", problem: askingProblem("cancelled") };
    case "web-expired":
      return { ...base, ...browser, step: "ended", ended: ended("expired", "web-approver") };
    case "web-approving":
      return { ...base, ...browser, step: "approving", length: "mine" };
    case "web-adding":
      return { ...base, ...browser, step: "adding", length: "mine" };
    case "web-added":
      return { ...base, ...browser, step: "added" };
    case "web-declined":
      return { ...base, ...browser, step: "ended", ended: ended("declined", "web-approver") };
    case "showing":
      return { ...base, role: "show", step: "showing", code: CODE, link: LINK, expires: 0, secondsLeft: 42 };
    case "typing":
      return { ...base, role: "type", step: "typing" };
    case "typing-typo":
      return { ...base, role: "type", step: "typing", typed: "K7MPQ-9WX4K", typedProblem: typedLine("bad_check") };
    case "waiting":
      return { ...base, role: "type", step: "waiting" };
    case "asking":
      return { ...base, role: "type", step: "asking", asking, words: askingWords(LABEL, PLACE) };
    case "asking-unknown":
      return { ...base, role: "type", step: "asking", asking: { kind: "device", label: LABEL }, words: askingWords(LABEL, undefined) };
    case "approving":
      return { ...base, role: "type", step: "approving", asking, words: askingWords(LABEL, PLACE) };
    case "adding":
      return { ...base, role: "type", step: "adding" };
    case "added":
      return { ...base, role: "type", step: "added" };
    case "unavailable":
      return { ...base, isAvailable: false };
    default: {
      const problem = state?.startsWith("asking-") === true ? askingProblem(state.slice("asking-".length)) : undefined;
      if (problem !== undefined) {
        return { ...base, role: "type", step: "asking", asking, words: askingWords(LABEL, PLACE), problem };
      }
      if (state?.startsWith("ended-")) {
        return { ...base, role: "type", step: "ended", ended: ended(state.slice("ended-".length), "approver") };
      }
      return base;
    }
  }
}

/** The first screen of a new computer, in each state of its pairing (HereScreen). */
export function sampleHere(state: string | undefined): HereView {
  const base: HereView = { step: "showing", code: CODE, link: LINK, isAvailable: true };
  switch (state) {
    case "showing-code":
      return { step: "showing", code: CODE, isAvailable: true };
    case "starting":
      return { step: "starting", isAvailable: true };
    case "waiting":
      return { step: "waiting", isAvailable: true };
    case "joining":
      return { step: "joining", isAvailable: true };
    case "joined":
      return { step: "joined", isAvailable: true };
    case "unavailable":
      return { step: "idle", isAvailable: false };
    default:
      return state?.startsWith("ended-") ? { step: "ended", ended: ended(state.slice("ended-".length), "browser"), isAvailable: true } : base;
  }
}

/** The scanner's page for a `scan` state, or undefined for any other. */
export function sampleScan(state: string | undefined): { readonly status: ScanStatus; readonly isStray: boolean } | undefined {
  switch (state) {
    case "scan":
      return { status: "scanning", isStray: false };
    case "scan-stray":
      return { status: "scanning", isStray: true };
    case "scan-denied":
      return { status: "denied", isStray: false };
    case "scan-asking":
      return { status: "asking", isStray: false };
    default:
      return undefined;
  }
}
