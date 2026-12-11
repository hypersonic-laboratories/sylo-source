/**
 * What an app's detail page and its Keys sheet read of one installed pod app: the registry row, the manifest of the files the pod holds (checked against the registry's hash), the
 * grant the person gave, what the app did lately, and which of its keys are set. A key's value is in none of it: the pod tells only whether it is set, when, and the last four characters.
 */
import type { AppManifest } from "@sylo/bundle/manifest";
import type { AppActivityFrame, AppGrantsFrame, AppRoutinesFrame, AppSecretsFrame, BundlesFrame } from "@sylo/protocol/client/frames";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { onPodPack, podPackReady } from "@/design/glyphs/pod-glyph";

import { fetchPodBundle, type PodItemInfo, type PodTransport, podArtOf, podManifestOf } from "./index";

export interface PodInfoChat extends PodTransport {
  readonly bundles?: BundlesFrame | undefined;
  onBundles(listener: (frame: BundlesFrame) => void): () => void;
  appActivityList(app: string): boolean;
  appSecrets(app: string): AppSecretsFrame | undefined;
  /** Where each signed schedule entry of an app stands, as this connection was told last (capability `pod_app_routines`). */
  appRoutines?(app: string): AppRoutinesFrame | undefined;
  appSecretSet(app: string, name: string, value: string): boolean;
  appSecretClear(app: string, name: string): boolean;
  readonly takesAppKeys: boolean;
}

type Grant = AppGrantsFrame["apps"][number];
export type KeyItem = AppSecretsFrame["items"][number];

export interface PodInfo {
  readonly phase: "loading" | "unavailable" | "ready";
  readonly item?: PodItemInfo;
  readonly manifest?: AppManifest;
  readonly art?: ReturnType<typeof podArtOf>;
  readonly held?: Grant;
  /** Oldest first, as the pod lists it; undefined until it answers. */
  readonly activity?: AppActivityFrame["items"];
  readonly keys: Readonly<Record<string, KeyItem>>;
  readonly takesKeys: boolean;
  /** Where each signed schedule entry stands; undefined until the pod says. */
  readonly routines?: AppRoutinesFrame;
}

const rowOf = (frame: BundlesFrame | undefined, id: string): PodItemInfo | undefined => {
  const row = frame?.items.find((each) => each.kind === "app" && each.id === id);
  return row === undefined ? undefined : { id: row.id, title: row.title, label: row.label, version: row.version, hash: row.hash };
};

const keysOf = (frame: AppSecretsFrame | undefined): Record<string, KeyItem> => Object.fromEntries((frame?.items ?? []).map((each) => [each.name, each]));

/** `registryId` is the id the registry names (no `a-`). */
export function usePodInfo(chat: PodInfoChat | undefined, registryId: string): PodInfo {
  const [frame, setFrame] = useState(chat?.bundles);
  const [grants, setGrants] = useState<readonly Grant[]>(chat?.appGrants?.apps ?? []);
  const [files, setFiles] = useState<Record<string, Uint8Array> | "unavailable" | undefined>(undefined);
  const [activity, setActivity] = useState<AppActivityFrame["items"] | undefined>(undefined);
  const [keys, setKeys] = useState<Record<string, KeyItem>>(() => keysOf(chat?.appSecrets(registryId)));
  const [routines, setRoutines] = useState<AppRoutinesFrame | undefined>(() => chat?.appRoutines?.(registryId));
  useEffect(() => {
    if (chat === undefined) return undefined;
    setFrame(chat.bundles);
    setGrants(chat.appGrants?.apps ?? []);
    setKeys(keysOf(chat.appSecrets(registryId)));
    setRoutines(chat.appRoutines?.(registryId));
    const offBundles = chat.onBundles(setFrame);
    const offEvents = chat.onPodApp((event) => {
      if (event.kind === "grants") setGrants(event.grants.apps);
      else if (event.kind === "activity" && event.activity.app === registryId) setActivity(event.activity.items);
      else if (event.kind === "secrets" && event.secrets.app === registryId) setKeys(keysOf(event.secrets));
      else if (event.kind === "routines" && event.routines.app === registryId) setRoutines(event.routines);
    });
    chat.appActivityList(registryId);
    return () => {
      offBundles();
      offEvents();
    };
  }, [chat, registryId]);
  const item = useMemo(() => rowOf(frame, registryId), [frame, registryId]);
  const hash = item?.hash;
  useEffect(() => {
    if (chat === undefined || item === undefined || hash === undefined) return undefined;
    let live = true;
    fetchPodBundle(chat, item).then((got) => {
      if (live) setFiles("files" in got ? got.files : "unavailable");
    });
    return () => {
      live = false;
    };
    // the item's hash names its files: a new version is a new fetch
  }, [chat, registryId, hash]);
  const manifest = useMemo(() => (typeof files === "object" ? podManifestOf(files) : undefined), [files]);
  // the glyphs are made again once the pack is in (the web fetches it): glyphs made before it would stay empty boxes
  const packIn = useSyncExternalStore(onPodPack, podPackReady, podPackReady);
  const art = useMemo(() => (typeof files === "object" ? podArtOf(files) : undefined), [files, packIn]);
  const held = grants.find((each) => each.app === registryId);
  const takesKeys = chat?.takesAppKeys === true;
  if (chat === undefined || frame === undefined) return { phase: "loading", keys, takesKeys };
  if (item === undefined || files === "unavailable" || (typeof files === "object" && manifest === undefined)) return { phase: "unavailable", keys, takesKeys };
  if (manifest === undefined || art === undefined) return { phase: "loading", keys, takesKeys };
  return {
    phase: "ready",
    item,
    manifest,
    art,
    ...(held === undefined ? {} : { held }),
    ...(activity === undefined ? {} : { activity }),
    ...(routines === undefined ? {} : { routines }),
    keys,
    takesKeys,
  };
}

/** How a key's save ended: still waiting for the pod's word, or refused (it kept nothing). */
export type KeyOutcome = "saving" | "clearing" | "failed";
const WAIT_MS = 8000;

/**
 * Save and Clear for one app's keys. Both ask the pod and are done when its `app_secrets` shows the key changed; a pod that tells no change in 8 s did not keep it. The typed value
 * goes straight to the frame and is held nowhere here.
 */
export function useKeyActions(chat: PodInfoChat | undefined, registryId: string, keys: Readonly<Record<string, KeyItem>>) {
  const [outcome, setOutcome] = useState<Record<string, KeyOutcome | undefined>>({});
  const before = useRef<Record<string, string>>({});
  const stamp = (name: string) => `${keys[name]?.set === true}:${keys[name]?.at ?? 0}`;
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const start = useCallback(
    (name: string, kind: "saving" | "clearing", send: () => boolean) => {
      before.current[name] = stamp(name);
      if (!send()) {
        setOutcome((now) => ({ ...now, [name]: "failed" }));
        return;
      }
      setOutcome((now) => ({ ...now, [name]: kind }));
      clearTimeout(timers.current[name]);
      timers.current[name] = setTimeout(() => setOutcome((now) => (now[name] === kind ? { ...now, [name]: "failed" } : now)), WAIT_MS);
    },
    // `stamp` reads the keys of this render
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [keys],
  );
  useEffect(() => {
    for (const name of Object.keys(before.current)) {
      if (outcome[name] !== undefined && outcome[name] !== "failed" && before.current[name] !== stamp(name)) {
        clearTimeout(timers.current[name]);
        delete before.current[name];
        setOutcome((now) => ({ ...now, [name]: undefined }));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys]);
  useEffect(
    () => () => {
      for (const timer of Object.values(timers.current)) clearTimeout(timer);
    },
    [],
  );
  return {
    outcome,
    save: (name: string, value: string) => start(name, "saving", () => chat?.appSecretSet(registryId, name, value) === true),
    clear: (name: string) => start(name, "clearing", () => chat?.appSecretClear(registryId, name) === true),
  };
}
