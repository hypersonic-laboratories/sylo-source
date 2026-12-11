/**
 * Dev states of the signed-in Keys step on the sample-data build (`/keys?state=real-…`), on a stand-in report: no device is made, nothing
 * is posted. Each names the custody a platform really reports (core/device/app-device.ts `Custody`) and where the app would run, so the
 * receipt's sentences can be seen for each without the device. Dev only: screens/(onboarding)/keys.tsx opens them under `__DEV__ && MOCK`.
 */
import type { Custody } from "../../../core/device/app-device";
import type { DeviceMaking, EnrollFailure, MadeHow } from "../../../core/device/making";
import type { KeysKept, KeysPhase, KeysSource } from "./flow";
import type { KeysPlace } from "./receipt";

const IPHONE: KeysPlace = { os: "ios", family: "iPhone", desktop: false, biometry: "Face ID" };
const ANDROID: KeysPlace = { os: "android", family: "phone", desktop: false, biometry: null };
const BROWSER: KeysPlace = { os: "web", family: "browser", desktop: false, biometry: null };
const DESKTOP: KeysPlace = { os: "web", family: "browser", desktop: true, biometry: null };

const ENCLAVE: Custody = { keys: { kind: "platform", level: "secure-enclave" }, approvals: "biometric", movable: false };
const ENCLAVE_PASSCODE: Custody = { keys: { kind: "platform", level: "secure-enclave" }, approvals: "passcode", movable: false };
const STRONGBOX: Custody = { keys: { kind: "platform", level: "strongbox" }, approvals: "biometric", movable: false };
const TEE_LOCK: Custody = { keys: { kind: "platform", level: "tee" }, approvals: "passcode", movable: false };
const SIMULATOR: Custody = { keys: { kind: "platform", level: "software" }, approvals: "passcode", movable: false };
const WEB: Custody = { keys: { kind: "dev" }, approvals: "none", movable: false };

const AT = Date.UTC(2026, 9, 14, 9, 30);

interface DevState {
  readonly label: string;
  readonly place: KeysPlace;
  readonly making: DeviceMaking;
  /** The device as the app last saw it (a device kept from before this launch). */
  readonly custody?: Custody;
  /** What this device kept of the step from an earlier run (a quit at Keys). */
  readonly kept?: KeysKept;
  /** The core's retry can't be asked now (no chat yet). */
  readonly noChat?: boolean;
  /** Where it opens, where that isn't where the flow would open it. */
  readonly phase?: KeysPhase;
  /** The report changes to this after `afterMs`: the forge waiting on it, then fusing. */
  readonly later?: { readonly afterMs: number; readonly making: DeviceMaking };
}

const made = (custody: Custody, how: MadeHow = "start", keysMs: number | undefined = 340): DeviceMaking => ({
  kind: "made",
  how,
  custody,
  at: AT,
  tookMs: how === "join" ? 1240 : how === "pair" ? 0 : 610,
  ...(keysMs === undefined || how !== "start" ? {} : { keysMs }),
});
const failed = (failure: EnrollFailure): DeviceMaking => ({ kind: "failed", how: "start", failure, at: AT });
const MAKING: DeviceMaking = { kind: "making", how: "start", since: AT };

export const KEYS_DEV_STATES = {
  "real-explain": { label: "the explainer, on an iPhone (Face ID)", place: IPHONE, making: made(ENCLAVE) },
  "real-forge": { label: "the forge, its result in (it fuses once the ring closes)", place: IPHONE, making: made(ENCLAVE), phase: "forge" },
  "real-forging": { label: "the forge, still enrolling (waits, then Still making…)", place: IPHONE, making: MAKING, phase: "forge" },
  "real-arrives": {
    label: "the forge waiting 2.5 s on the result, then fusing",
    place: IPHONE,
    making: MAKING,
    phase: "forge",
    later: { afterMs: 2500, making: made(ENCLAVE) },
  },
  "real-iphone": { label: "receipt: iPhone, Secure Enclave, Face ID", place: IPHONE, making: made(ENCLAVE), phase: "done" },
  "real-touch": {
    label: "receipt: iPhone, Secure Enclave, Touch ID",
    place: { ...IPHONE, biometry: "Touch ID" },
    making: made(ENCLAVE),
    phase: "done",
  },
  "real-passcode": { label: "receipt: iPhone with no Face ID set up (passcode)", place: IPHONE, making: made(ENCLAVE_PASSCODE), phase: "done" },
  "real-android": { label: "receipt: Android, StrongBox, fingerprint or face", place: ANDROID, making: made(STRONGBOX), phase: "done" },
  "real-android-tee": { label: "receipt: Android, secure hardware (TEE), screen lock", place: ANDROID, making: made(TEE_LOCK), phase: "done" },
  "real-simulator": { label: "receipt: a simulator's software keys", place: IPHONE, making: made(SIMULATOR), phase: "done" },
  "real-web": { label: "receipt: the web, in this browser, no extra check", place: BROWSER, making: made(WEB, "start", 12), phase: "done" },
  "real-web-explain": { label: "the explainer on the web", place: BROWSER, making: made(WEB, "start", 12) },
  "real-desktop": { label: "receipt: the desktop window, in this app's storage", place: DESKTOP, making: made(WEB, "start", 12), phase: "done" },
  "real-joined": { label: "receipt: a second iPhone that joined with the words", place: IPHONE, making: made(ENCLAVE, "join"), phase: "done" },
  "real-paired": { label: "receipt: a second iPhone your other device added", place: IPHONE, making: made(ENCLAVE, "pair"), phase: "done" },
  "real-paired-explain": { label: "the explainer on a second iPhone your other device added", place: IPHONE, making: made(ENCLAVE, "pair") },
  "real-kept": {
    label: "a quit at Keys: the device kept from before, its receipt at once",
    place: IPHONE,
    making: { kind: "none" },
    custody: ENCLAVE,
    kept: { at: AT, how: "start" },
  },
  "real-kept-joined": {
    label: "a quit at Keys after Join: the joined device's receipt at once",
    place: IPHONE,
    making: { kind: "none" },
    custody: ENCLAVE,
    kept: { at: AT, how: "join" },
  },
  "real-not-ready": {
    label: "a relaunch after a failure, the core silent so far: not ready, Continue and Try again",
    place: IPHONE,
    making: { kind: "none" },
    custody: ENCLAVE,
    kept: { at: null, how: "start" },
  },
  "real-failed-no-chat": {
    label: "failed (network) with no chat to ask yet: no Try again",
    place: IPHONE,
    making: failed({ ok: false, problem: "network" }),
    noChat: true,
  },
  "real-failed-network": {
    label: "failed: the enrolment couldn't reach the backend (Try again)",
    place: IPHONE,
    making: failed({ ok: false, problem: "network" }),
  },
  "real-failed-lock": {
    label: "failed: a phone with no screen lock",
    place: ANDROID,
    making: failed({ ok: false, problem: "no_device", code: "no_check" }),
  },
  "real-failed-keys": {
    label: "failed: the phone couldn't make its keys",
    place: IPHONE,
    making: failed({ ok: false, problem: "no_device", code: "keys:presence:ERR_KEY_FAILURE" }),
  },
} satisfies Record<string, DevState>;

export type KeysDevState = keyof typeof KEYS_DEV_STATES;

export function isKeysDevState(state: unknown): state is KeysDevState {
  return typeof state === "string" && Object.hasOwn(KEYS_DEV_STATES, state);
}

/** The stand-in report for a dev state: it says what the state says, and changes once if the state says so. */
export function sampleKeysSource(state: KeysDevState): { source: KeysSource; place: KeysPlace; phase: KeysPhase | undefined } {
  const dev: DevState = KEYS_DEV_STATES[state];
  let now = dev.making;
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const source: KeysSource = {
    making: () => now,
    custody: () => dev.custody,
    kept: () => dev.kept ?? null,
    canRetry: () => dev.noChat !== true,
    watch: (listener) => {
      listeners.add(listener);
      if (dev.later !== undefined && timer === undefined) {
        const later = dev.later;
        timer = setTimeout(() => {
          now = later.making;
          for (const each of listeners) each();
        }, later.afterMs);
      }
      return () => {
        listeners.delete(listener);
      };
    },
    // the stand-in's retry: under way, then made, as the core's would go when the network is back
    retry: () => {
      now = MAKING;
      for (const each of listeners) each();
      setTimeout(() => {
        now = made(ENCLAVE);
        for (const each of listeners) each();
      }, 1800);
      return true;
    },
  };
  return { source, place: dev.place, phase: dev.phase };
}

/** The lab's list of the dev states. */
export const KEYS_LIVE_ROUTES: { href: string; label: string }[] = Object.entries(KEYS_DEV_STATES).map(([state, dev]) => ({
  href: `/keys?state=${state}`,
  label: `Keys (real) · ${dev.label}`,
}));
