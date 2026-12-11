// The web app's one key page, as React sees it: a controller (./controller) over a client of the frame (./key-frame), built once for the page's life
// where the build names a key page origin, and the hook the Devices screen, the host of the frame and the vault step read it through.
// The sample-data build (MOCK) has no key page to frame: it speaks to a stand-in (./fake-key-page) that starts as `?keypage=empty|locked|unlocked` says.
import { useSyncExternalStore } from "react";

import { MOCK } from "@/api/config";
import { deviceLabel } from "@/core/pairing/label";
import { KeyPageController, type KeyPageView } from "./controller.ts";
import { type FakeKeyPage, sampleKeyPage } from "./fake-key-page.ts";
import { browserHub, KeyFrameClient, type KeyState } from "./key-frame.ts";
import { readPlatformFacts } from "./offer.ts";
import { keyPageOrigin, keyPageSettings } from "./origins.ts";

/** Everything the app holds of the key page. */
export interface KeyPageRuntime {
  readonly origin: string;
  readonly client: KeyFrameClient;
  readonly controller: KeyPageController;
  /** The sample-data build's stand-in, which has no iframe: the host attaches it as the frame's window. */
  readonly stand: FakeKeyPage | undefined;
  /** Sets what the chat holds, for the key page's `holds_run` ask. */
  holds(held: (run: string) => boolean): void;
}

const SAMPLE_ORIGIN = "https://keys.sample.invalid";
let runtime: KeyPageRuntime | undefined | null;
let heldRun: (run: string) => boolean = () => false;

/** The sample build's starting state, from `?keypage=`; empty where it is not given. */
function sampleState(): KeyState {
  const asked = typeof location === "undefined" ? null : new URLSearchParams(location.search).get("keypage");
  return asked === "locked" || asked === "unlocked" || asked === "joining" ? asked : "empty";
}

function build(): KeyPageRuntime | undefined {
  if (typeof window === "undefined" || typeof document === "undefined") return undefined;
  const origin = MOCK ? SAMPLE_ORIGIN : keyPageOrigin(keyPageSettings());
  if (origin === undefined) return undefined;
  const stand = MOCK ? sampleKeyPage(origin, sampleState()) : undefined;
  const client = new KeyFrameClient({ origin, hub: stand?.hub ?? browserHub(), heldRun: (run) => heldRun(run) });
  if (stand !== undefined) client.attach(stand.window);
  const controller = new KeyPageController({
    client,
    label: deviceLabel,
    // the sample build is a computer that can do it
    platform: MOCK ? async () => ({ platformAuthenticator: true, prf: undefined }) : readPlatformFacts,
  });
  return { origin, client, controller, stand, holds: (held) => void (heldRun = held) };
}

/** The key page of this page, or undefined where the build has none (a phone, the desktop app, a build that names no origin). */
export function keyPage(): KeyPageRuntime | undefined {
  if (runtime === undefined) runtime = build() ?? null;
  return runtime ?? undefined;
}

const NONE: KeyPageView = { state: undefined, offer: false, panel: undefined, problem: undefined, outdated: false };
const noop = () => () => {};

/** What the screens draw from, kept current; with no key page it is `NONE` (nothing offered, nothing shown). */
export function useKeyPageView(): KeyPageView {
  const page = keyPage();
  return useSyncExternalStore(page?.controller.subscribe ?? noop, page?.controller.getView ?? (() => NONE), () => NONE);
}

/** The view and what a press does, for the Devices row. */
export function useKeyPage() {
  const view = useKeyPageView();
  const page = keyPage();
  return {
    ...view,
    join: () => void page?.controller.join(),
    unlock: () => void page?.controller.unlock(),
    lock: () => void page?.controller.lock(),
    cancel: () => void page?.controller.cancel(),
  };
}

/**
 * Signs this computer out of the key page before the companion's sign-out: the page wipes and sends its retire on. Waits for its answer for 3 s at
 * most, and never throws, so signing out is never held by it. Nothing happens where there is no key page or no device on it.
 */
export async function retireKeyPage(): Promise<void> {
  const page = runtime ?? undefined;
  if (page === undefined) return;
  await page.controller.retire().catch(() => undefined);
}
