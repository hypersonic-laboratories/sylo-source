/**
 * What the pod app route needs of one installed app: its registry row, its files, its manifest, what the person has allowed it, and the bundle to open once the grant sheet is answered.
 * The phases are the screen's whole story: `loading`, `unavailable` (not found, broken or too slow), `needs_device` (a browser companion on an edge that did not name `pod_apps_any_client` cannot open pod apps), `sheet` (asks before the view loads), `declined` and `ready`.
 */

import type { AppManifest } from "@sylo/bundle/manifest";
import type { AppGrantFrame, AppGrantsFrame, BundlesFrame } from "@sylo/protocol/client/frames";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { onPodPack, podPackReady } from "@/design/glyphs/pod-glyph";
import { mintPodBundle, type VerifiedBundle } from "@/features/apps-host/bundle";

import { type GrantAnswerState, grantAnswer } from "./grant-answer";
import { allowedFor, fetchPodBundle, needsSheet, type PodItemInfo, type PodTransport, podArtOf, podManifestOf } from "./index";
import { type AppRoutineSigner, allowApp, shownSchedules, signSchedules } from "./schedules";
import { capabilitiesAfter } from "./update";

/** The part of the chat the hook reads: the transport and the registry the `bundles` frame told. */
export interface PodChat extends PodTransport {
  readonly bundles?: BundlesFrame | undefined;
  onBundles(listener: (frame: BundlesFrame) => void): () => void;
  /** A browser companion is refused every pod app frame unless the welcome named `pod_apps_any_client` (lab); then it is told at once instead of waited on. */
  readonly takesPodAppsAnyClient?: boolean | undefined;
  getSnapshot?(): { readonly isCompanion?: boolean | undefined; readonly isOpen?: boolean | undefined };
  /** Tells every change of the chat, the welcome among them: `takesPodAppsAnyClient` is false until it arrives. */
  subscribe?(listener: () => void): () => void;
}

const never = (): (() => void) => () => undefined;

/**
 * What a browser companion's connection says about pod apps: `yes` once the welcome named `pod_apps_any_client`, `waiting` while the connection is not open (a screen opened by its
 * address mounts before it, and every reconnect passes through it: neither is "this edge refuses"), and `no` only on an open connection without it. Follows the chat, not a one-time read.
 */
export function usePodAppsReach(chat: PodChat | undefined): "yes" | "waiting" | "no" {
  const subscribe = useCallback((listener: () => void) => chat?.subscribe?.(listener) ?? never(), [chat]);
  const read = useCallback((): "yes" | "waiting" | "no" => {
    if (chat?.takesPodAppsAnyClient === true) return "yes";
    return chat?.getSnapshot?.().isOpen === false ? "waiting" : "no";
  }, [chat]);
  const now = useSyncExternalStore(subscribe, read, read);
  // A drop and reconnect empties the capability for a moment: a view already open must not be taken down for it (that unmounts the app and drops the calls it is waiting on).
  const named = useRef(false);
  if (now === "yes") named.current = true;
  return heldReach(now, named.current);
}

/** The capability's answer for a view that has seen it named: a reconnect's "waiting" is no reason to take the app down. */
export function heldReach(now: "yes" | "waiting" | "no", seen: boolean): "yes" | "waiting" | "no" {
  return seen && now === "waiting" ? "yes" : now;
}

export type PodAppState =
  | { phase: "loading" }
  | { phase: "unavailable" }
  | { phase: "needs_device"; title?: string }
  | { phase: "declined"; item: PodItemInfo; review: () => void }
  | {
      /** A newer version waits because it asks for more: the person's Update installs it and allows what it adds; Not now opens the version that is installed. */
      phase: "update";
      item: PodItemInfo;
      update: NonNullable<PodItemInfo["update"]>;
      accept: () => void;
      notNow: () => void;
      saving: boolean;
      failed: boolean;
    }
  | {
      phase: "sheet";
      item: PodItemInfo;
      manifest: AppManifest;
      art: ReturnType<typeof podArtOf>;
      allow: (folders?: AppGrantFrame["folders"]) => void;
      notNow: () => void;
      /** An Allow is sent and not answered yet. */
      saving: boolean;
      /** The last Allow was not kept; the sheet says so and Allow tries again. */
      failed: boolean;
    }
  /** `chrome`: how the page wears Sylo's frame around the app (bundle rule 48), from its manifest. */
  | { phase: "ready"; item: PodItemInfo; bundle: VerifiedBundle; chrome?: AppManifest["app"]["chrome"] };

type Grant = AppGrantsFrame["apps"][number];

const itemOf = (frame: BundlesFrame | undefined, id: string): PodItemInfo | undefined => {
  const row = frame?.items.find((each) => each.kind === "app" && each.id === id);
  return row === undefined
    ? undefined
    : { id: row.id, title: row.title, label: row.label, version: row.version, hash: row.hash, ...(row.update === undefined ? {} : { update: row.update }) };
};

/**
 * `value` while `key` is what it was: a registry or grants frame says the same thing again on every reconnect and sync, and a new object for it would mint the bundle again,
 * which closes the view's bridge and drops the answers of the calls it is waiting on (its screen then waits for ever).
 */
function useStableBy<T>(value: T, key: string): T {
  const keeper = useRef<ReturnType<typeof stableBy<T>> | undefined>(undefined);
  keeper.current ??= stableBy<T>();
  return keeper.current(value, key);
}

/** The keeper behind `useStableBy`: it answers the first `value` it was given for each run of the same `key`. */
export function stableBy<T>(): (value: T, key: string) => T {
  let kept: { key: string; value: T } | undefined;
  return (value, key) => {
    if (kept?.key !== key) kept = { key, value };
    return kept.value;
  };
}

/** `registryId` is the id the registry names (no `a-`). `sign` signs one schedule entry of the app and sends it (client protocol, rule 1094); without one the grant stands and the schedules run while Sylo is open. */
export function usePodApp(chat: PodChat | undefined, registryId: string, sign?: AppRoutineSigner): PodAppState {
  const [frame, setFrame] = useState(chat?.bundles);
  const [grants, setGrants] = useState<readonly Grant[]>(chat?.appGrants?.apps ?? []);
  const [files, setFiles] = useState<Record<string, Uint8Array> | "unavailable" | undefined>(undefined);
  // the sheet's glyphs, made once per files and again when the glyph pack comes in (the web fetches it; asked for while this waits)
  const packIn = useSyncExternalStore(onPodPack, podPackReady, podPackReady);
  const art = useMemo(() => (files === undefined || files === "unavailable" ? undefined : podArtOf(files)), [files, packIn]);
  const [declined, setDeclined] = useState(false);
  /** The version of an update the person said Not now to: asked again only for a newer one, or when the app is opened again. */
  const [leftWaiting, setLeftWaiting] = useState<number | undefined>(undefined);
  const [answer, setAnswer] = useState<GrantAnswerState>({ saving: false, failed: false });
  const asking = useMemo(() => grantAnswer(setAnswer), []);
  /** The update the person pressed Update on, until the version it installs is here: its manifest, which its new schedules are signed from, comes only then. */
  const accepted = useRef<{ app: string; version: number; adds: NonNullable<PodItemInfo["update"]>["adds"]; granted: readonly string[] } | undefined>(
    undefined,
  );
  const signer = useRef(sign);
  signer.current = sign;
  useEffect(() => {
    if (chat === undefined) return undefined;
    setFrame(chat.bundles);
    setGrants(chat.appGrants?.apps ?? []);
    const offBundles = chat.onBundles(setFrame);
    const offGrants = chat.onPodApp((event) => {
      if (event.kind !== "grants") return;
      setGrants(event.grants.apps);
      asking.heard(registryId, event.grants.apps);
    });
    return () => {
      offBundles();
      offGrants();
      asking.clear();
    };
  }, [chat, registryId, asking]);
  const row = useMemo(() => itemOf(frame, registryId), [frame, registryId]);
  const item = useStableBy(row, row === undefined ? "" : JSON.stringify(row));
  const hash = item?.hash;
  // an older edge, or one outside lab, does not name the capability: a browser's companion is then refused every pod app frame
  const reach = usePodAppsReach(chat);
  const isCompanion = chat?.getSnapshot?.().isCompanion === true;
  const companion = isCompanion && reach === "no";
  const reconnecting = isCompanion && reach === "waiting";
  useEffect(() => {
    setDeclined(false);
    asking.clear();
    if (chat === undefined || companion || reconnecting || item === undefined || hash === undefined) return undefined;
    let live = true;
    setFiles(undefined);
    fetchPodBundle(chat, item).then((got) => {
      if (!live) return;
      setFiles("files" in got ? got.files : "unavailable");
      const update = accepted.current;
      if (!("files" in got) || update?.app !== registryId || update.version !== item.version) return;
      const installed = podManifestOf(got.files);
      if (installed === undefined) return;
      accepted.current = undefined;
      // what the person allowed of what this version declares: the set the pod checks the routine against
      const granted = installed.app.capabilities.map((each) => each.api as string).filter((api) => update.granted.includes(api));
      void signSchedules(signer.current, { id: registryId, version: item.version, manifest: shownSchedules(installed, update.adds), granted });
    });
    return () => {
      live = false;
    };
    // the item's hash names its files: a new version is a new fetch
  }, [chat, registryId, hash, asking, companion, reconnecting]);
  const manifest = useMemo(() => (typeof files === "object" ? podManifestOf(files) : undefined), [files]);
  const declared = useMemo(() => manifest?.app.capabilities.map((each) => each.api as string) ?? [], [manifest]);
  const heldNow = grants.find((each) => each.app === registryId);
  const held = useStableBy(heldNow, heldNow === undefined ? "" : JSON.stringify(heldNow));
  const asks = manifest !== undefined && needsSheet(declared, held);
  const bundle = useMemo(() => {
    if (item === undefined || typeof files !== "object" || manifest === undefined || asks) return undefined;
    try {
      return mintPodBundle(item, files, allowedFor(declared, held));
    } catch {
      return undefined;
    }
  }, [item, files, manifest, asks, declared, held]);
  const allow = useCallback(
    (folders?: AppGrantFrame["folders"]) => {
      if (chat === undefined || item === undefined || manifest === undefined) return;
      // the grant goes first, the sheet leaves on its confirmation; the schedules are signed and sent right after it was sent, and a signing that fails leaves the grant
      asking.begin(item.version, () => {
        const allowed = allowApp(chat, sign, {
          id: registryId,
          version: item.version,
          manifest,
          granted: declared,
          ...(folders === undefined ? {} : { folders }),
        });
        return allowed.granted;
      });
    },
    [chat, item, registryId, declared, manifest, sign, asking],
  );
  const notNow = useCallback(() => setDeclined(true), []);
  const waiting = item?.update;
  const accept = useCallback(() => {
    if (chat === undefined || item === undefined || waiting === undefined) return;
    // the version that waits is installed on this grant (the edge keeps nothing for a version it does not hold), and what the person had stays theirs
    const granted = capabilitiesAfter(heldNow, waiting.adds);
    accepted.current = { app: registryId, version: waiting.version, adds: waiting.adds, granted };
    asking.begin(waiting.version, () => chat.appGrant(registryId, waiting.version, granted, heldNow?.folders));
  }, [chat, item, waiting, registryId, heldNow, asking]);
  const leaveWaiting = useCallback(() => {
    accepted.current = undefined;
    setLeftWaiting(waiting?.version);
  }, [waiting]);
  const review = useCallback(() => setDeclined(false), []);

  if (chat === undefined) return { phase: "loading" };
  if (reconnecting) return { phase: "loading" };
  if (companion) return item === undefined ? { phase: "needs_device" } : { phase: "needs_device", title: item.title };
  if (frame === undefined) return { phase: "loading" };
  if (item === undefined) return { phase: "unavailable" };
  if (waiting !== undefined && leftWaiting !== waiting.version) return { phase: "update", item, update: waiting, accept, notNow: leaveWaiting, ...answer };
  if (files === "unavailable") return { phase: "unavailable" };
  if (files === undefined) return { phase: "loading" };
  if (manifest === undefined) return { phase: "unavailable" };
  if (asks) return declined ? { phase: "declined", item, review } : { phase: "sheet", item, manifest, art: art ?? podArtOf(files), allow, notNow, ...answer };
  if (bundle === undefined) return { phase: "unavailable" };
  return manifest.app.chrome === undefined ? { phase: "ready", item, bundle } : { phase: "ready", item, bundle, chrome: manifest.app.chrome };
}
