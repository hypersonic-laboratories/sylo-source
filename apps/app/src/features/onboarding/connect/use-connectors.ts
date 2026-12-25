/**
 * Which source the connect screens run on, and the hooks they read it with. This is the one place that knows there are two:
 *
 *   a build with a backend   the signed-in session's connect core, through ./live (the person's real accounts)
 *   the sample-data build    the sample store (./connectors), or one of its dev states (./fake-core)
 *
 *   const source = useConnectorsSource();
 *   const state = useConnectorsState(source);
 *   source.connect("gmail", "draft");
 *
 * It also holds what a row's press hands to the sheet it opens: which provider to connect (and which lapsed account again), or that it
 * is the person's email, whichever mailbox they pick in the sheet; and which account a disconnect is asked about. Those stay in memory,
 * never in a route's address.
 */
import { PROVIDERS as TABLE } from "@sylo/connectors/providers";
import { useEffect, useSyncExternalStore } from "react";

import { MOCK } from "@/api/config";
import type { ConnectCore } from "@/core/connect/connect-core";
import { announce, haptic } from "@/design";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { useSession } from "@/session/session";

import { useConnectors } from "./connectors";
import type { DevState } from "./fake-core";
import { LiveConnectors, type Telling, tableProviders } from "./live";
import { sampleProvider, sampleState } from "./sample";
import type { ConnectIntent, ConnectorsSource, ConnectorsState } from "./source";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const fake = __DEV__ && MOCK ? (require("./fake-core") as typeof import("./fake-core")) : undefined;

/** Said aloud (iOS; elsewhere the page's live line carries it) and felt, when a connection or a disconnect ends. */
function tell({ words, tone }: Telling): void {
  if (tone === "good") haptic("success");
  if (tone === "bad") haptic("error");
  announce(words, { assertive: tone === "bad" });
}

const BUILD_PROVIDERS = tableProviders(TABLE);
/** Where accounts can't be connected yet: no chat, no backend, or a device that can't open the account's records. */
const OFF = new LiveConnectors(undefined, BUILD_PROVIDERS);
const live = new WeakMap<ConnectCore, LiveConnectors>();

function liveSource(core: ConnectCore | undefined): ConnectorsSource {
  if (core === undefined) return OFF;
  let source = live.get(core);
  if (source === undefined) {
    source = new LiveConnectors(core, BUILD_PROVIDERS, tell);
    live.set(core, source);
  }
  return source;
}

let sampleFrom: unknown;
let sampleNow: ConnectorsState | undefined;

/** The sample store as a source. Its own store says what it did aloud (./connectors). */
const sample: ConnectorsSource = {
  subscribe: (listener) => useConnectors.subscribe(listener),
  getState: () => {
    const store = useConnectors.getState();
    if (sampleNow === undefined || store !== sampleFrom) {
      sampleFrom = store;
      sampleNow = sampleState(store);
    }
    return sampleNow;
  },
  connect: (provider, level) => {
    const known = sampleProvider(provider);
    if (!known) return;
    useConnectors.getState().begin(known);
    useConnectors.getState().signedIn(level);
  },
  cancel: () => {},
  disconnect: (account) => {
    const known = sampleProvider(account);
    if (known) useConnectors.getState().disconnect(known);
  },
  refresh: () => Promise.resolve(),
};

/** The sample store's source, for the sample-only onboarding step's sheet. */
export const sampleConnectors: ConnectorsSource = sample;

let dev: { state: DevState; source: ConnectorsSource } | undefined;
const devListeners = new Set<() => void>();
const subscribeDev = (listener: () => void) => {
  devListeners.add(listener);
  return () => devListeners.delete(listener);
};
const devSource = () => dev?.source;

/**
 * Dev, in the sample-data build only (/settings/connectors?state=…): one of the sample store's seeds (none, gmail, both, failed), or one
 * of the states that store can't show (lapsed, unavailable, two…), played by a stand-in core through the same live source a signed-in
 * build uses. Call it from a layout effect: it writes the store and tells the screens which source they're on.
 */
export function setDevConnectors(state: string | undefined): void {
  if (!fake) return;
  if (state === "none" || state === "gmail" || state === "both" || state === "failed") useConnectors.getState().seed(state);
  const known = fake.DEV_STATES.find((s) => s === state);
  if (known === dev?.state) return;
  if (known === undefined) {
    dev = undefined;
  } else {
    const { core, start } = fake.devCore(known);
    const source = new LiveConnectors(core, BUILD_PROVIDERS, tell);
    dev = { state: known, source };
    start?.(source);
  }
  for (const listener of [...devListeners]) listener();
}

/** The source this build's connect screens run on. */
export function useConnectorsSource(): ConnectorsSource {
  const core = useSession((s) => s.connect);
  const stood = useSyncExternalStore(subscribeDev, devSource, devSource);
  if (MOCK) return stood ?? sample;
  return liveSource(core);
}

export function useConnectorsState(source: ConnectorsSource): ConnectorsState {
  return useSyncExternalStore(source.subscribe, source.getState, source.getState);
}

const watching = () => {};

/**
 * Keeps the connect source watched while the screen a connect sheet was opened from is up. On a phone the sheet's connection waits for the
 * sheet to go down, and starts only if a screen still watches (./live). Over Settings → Connectors the page is that screen; opened from Chat
 * or a to-do, the sheet is all of Settings there is and goes with it, so the screen it was opened from must watch, or nothing ever starts.
 */
export function useConnectWatch(): void {
  const source = useConnectorsSource();
  useEffect(() => source.subscribe(watching), [source]);
}

/** `useConnectWatch` as an element, for a screen that opens the sheet only from some of what it draws: rendered beside that, it draws nothing. */
export function ConnectWatch(): null {
  useConnectWatch();
  return null;
}

/** What the next connect sheet is for: a provider (and the lapsed account being connected again if it is one), or the person's email (./source). */
let connecting: ConnectIntent | undefined;
/** The account the disconnect question is about. */
let disconnecting: string | undefined;
/** The connector whose permissions panel is open, the one account it is opened for (a press on that account's Permissions), and whether it opens at the pre-approval. */
let permitting: string | undefined;
let permittingFocus: "preapproval" | undefined;
let permittingAccount: string | undefined;

export const connectIntent = {
  set: (intent: ConnectIntent) => {
    connecting = intent;
  },
  get: () => connecting,
  clear: () => {
    connecting = undefined;
  },
};

export const permissionsIntent = {
  set: (provider: string, opts: { focus?: "preapproval"; account?: string } = {}) => {
    permitting = provider;
    permittingFocus = opts.focus;
    permittingAccount = opts.account;
  },
  get: () => permitting,
  /** The account whose Permissions was pressed: the panel opens on it alone. Absent when the panel is for the connector's accounts as a whole. */
  account: () => permittingAccount,
  /** The panel opens at the pre-approval of its accounts: from an approval card's Always approve, or the end of the connect flow. */
  focus: () => permittingFocus,
};

/**
 * Opens the permissions panel of the connector `connection` belongs to, at its accounts' pre-approval: an approval card's Always approve,
 * and the connect flow's offer. Nothing is pre-approved by it: the person sets one up there.
 */
export function openPreapproval(provider: string): void {
  permissionsIntent.set(provider, { focus: "preapproval" });
  openSettingsPage("connector-permissions");
}

export const disconnectIntent = {
  set: (account: string) => {
    disconnecting = account;
  },
  get: () => disconnecting,
  clear: () => {
    disconnecting = undefined;
  },
};
