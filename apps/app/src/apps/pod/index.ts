/**
 * The pod app runtime of a device: the files of an installed app fetched with `bundle_get` and checked against the registry's hash, what its grant sheet asks and sends, and the
 * forwarder that answers every non-`ui.*` call of an app's screen by `app_call` (client protocol, rules 1087 and 1088). The screen is `app/(app)/apps/[id].tsx`; the files become a
 * bundle only through `mintPodBundle` (features/apps-host/bundle.ts), which hashes them again.
 *
 *   const got = await fetchPodBundle(chat, item);          // { files } | { missing: true } | { timedOut: true }
 *   const forward = podForwarder(chat, "usage");           // { handlers, dispose }
 */

import { t } from "@lingui/core/macro";
import { API } from "@sylo/bundle/api";
import { type AppManifest, manifestSchema } from "@sylo/bundle/manifest";
import type { AppGrantFrame, AppGrantsFrame, AppResultFrame, BundleDataFrame } from "@sylo/protocol/client/frames";
import type { UpdateAdd } from "@sylo/protocol/client/pod-bundles";
import type { PodGlyphs } from "@/apps/registry";
import type { PodAppEvent } from "@/core/chat/store";
import { inferGlyphId } from "@/design/glyphs/infer-glyph";
import { hasPodGlyph, podPackGlyphs } from "@/design/glyphs/pod-glyph";
import type { BridgeHandler } from "@/features/apps-host/bridge";
import { podFilesHash } from "@/features/apps-host/bundle";
import { base64Of } from "@/features/apps-host/inline";
import type { SheetCapability } from "@/features/apps-host/manifest";
import { noteRefusal } from "./refusals";
import { scheduleWords } from "./schedules";

/** The part of the chat the runtime reads and drives; the real `ChatStore` is one. */
export interface PodTransport {
  bundleGet(id: string): boolean;
  appCall(app: string, call: string, method: string, args?: Readonly<Record<string, unknown>>): boolean;
  appGrant(app: string, version: number, capabilities: readonly string[], folders?: AppGrantFrame["folders"]): boolean;
  onPodApp(listener: (event: PodAppEvent) => void): () => void;
  readonly appGrants?: AppGrantsFrame | undefined;
  /** The chat's changes and its connection: a call left unanswered by a dropped connection is sent again once it reopens. The real store has both. */
  subscribe?(listener: () => void): () => void;
  getSnapshot?(): { readonly isOpen?: boolean | undefined };
}

/** What the registry says of an installed app (the `bundles` frame): the words, the version and the hash its files are checked against. */
export interface PodItemInfo {
  readonly id: string;
  readonly title: string;
  readonly label: string;
  readonly version: number;
  readonly hash: string;
  /** A newer version that waits for the person's OK because it asks for more (capability `pod_app_update`), and what it asks for. */
  readonly update?: { readonly version: number; readonly adds: readonly UpdateAdd[] };
}

export const FETCH_TIMEOUT_MS = 20_000;
export const CALL_TIMEOUT_MS = 60_000;

const URL_SAFE = /^[A-Za-z0-9_-]*$/u;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
/** Each character's six bits by its code: a lookup, as a search of the alphabet per character held a phone's thread for every part of a bundle. */
const SIXTH = new Uint8Array(128).fill(0);
for (let i = 0; i < ALPHABET.length; i++) SIXTH[ALPHABET.charCodeAt(i)] = i;

/** The bytes of base64url text with or without padding, or `undefined` when it is not that. */
export function decodeBase64Url(text: string): Uint8Array | undefined {
  if (!URL_SAFE.test(text) || text.length % 4 === 1) return undefined;
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let at = 0;
  let bits = 0;
  let held = 0;
  for (let i = 0; i < text.length; i++) {
    bits = ((bits << 6) | (SIXTH[text.charCodeAt(i)] as number)) & 0xffffff;
    held += 6;
    if (held >= 8) {
      held -= 8;
      out[at++] = (bits >> held) & 255;
    }
  }
  return out;
}

export type FetchedBundle =
  | { readonly files: Record<string, Uint8Array> }
  | { readonly missing: true }
  | { readonly timedOut: true }
  | { readonly broken: true };

interface Assembling {
  readonly size: number;
  readonly parts: number;
  readonly chunks: Uint8Array[];
}

/** Puts the parts of one item's `bundle_data` frames together, file by file; `done` once the frame marked `last` has come and every file is whole. */
class Assembler {
  readonly files: Record<string, Uint8Array> = {};
  readonly #open = new Map<string, Assembling>();
  #expected = 0;
  done = false;
  broken = false;
  hash: string | undefined;

  take(frame: BundleDataFrame): void {
    const { path, size, part, parts, files, data } = frame;
    if (
      frame.hash === undefined ||
      path === undefined ||
      size === undefined ||
      part === undefined ||
      parts === undefined ||
      files === undefined ||
      data === undefined
    ) {
      this.broken = true;
      return;
    }
    const bytes = decodeBase64Url(data);
    if (bytes === undefined || (this.hash !== undefined && this.hash !== frame.hash)) {
      this.broken = true;
      return;
    }
    this.hash = frame.hash;
    this.#expected = files;
    const open = this.#open.get(path) ?? { size, parts, chunks: [] };
    if (part !== open.chunks.length + 1) {
      this.broken = true;
      return;
    }
    open.chunks.push(bytes);
    this.#open.set(path, open);
    if (part !== parts) return;
    const whole = new Uint8Array(size);
    let at = 0;
    for (const chunk of open.chunks) {
      if (at + chunk.length > size) {
        this.broken = true;
        return;
      }
      whole.set(chunk, at);
      at += chunk.length;
    }
    if (at !== size) this.broken = true;
    this.files[path] = whole;
    this.#open.delete(path);
    if (frame.last === true) this.done = Object.keys(this.files).length === this.#expected && !this.broken;
  }
}

const inflight = new Map<string, Promise<FetchedBundle>>();
const kept = new Map<string, Record<string, Uint8Array>>();

/**
 * The files of the installed item, asked for once at a time per version of it and kept per hash. What comes back is checked against `item.hash` here, so files the pod got wrong are
 * `broken` and are never shown; `mintPodBundle` hashes them once more when a bundle is made.
 */
export function fetchPodBundle(chat: PodTransport, item: Pick<PodItemInfo, "id" | "hash">, timeoutMs = FETCH_TIMEOUT_MS): Promise<FetchedBundle> {
  const have = kept.get(item.hash);
  if (have !== undefined) return Promise.resolve({ files: have });
  // by version too: one still on its way for the version before is not this one's
  const key = `${item.id}/${item.hash}`;
  const running = inflight.get(key);
  if (running !== undefined) return running;
  const asked = new Promise<FetchedBundle>((resolve) => {
    const assembler = new Assembler();
    let off: (() => void) | undefined;
    const finish = (answer: FetchedBundle): void => {
      clearTimeout(timer);
      off?.();
      inflight.delete(key);
      resolve(answer);
    };
    const timer = setTimeout(() => finish({ timedOut: true }), timeoutMs);
    off = chat.onPodApp((event) => {
      if (event.kind !== "data" || event.data.id !== item.id) return;
      if (event.data.missing === true) return finish({ missing: true });
      // `bundle_get` names no version: what comes for another one is some other request's answer
      if (event.data.hash !== undefined && event.data.hash !== item.hash) return;
      assembler.take(event.data);
      if (assembler.broken) return finish({ broken: true });
      if (!assembler.done) return;
      if (podFilesHash(assembler.files) !== item.hash) return finish({ broken: true });
      kept.set(item.hash, assembler.files);
      finish({ files: assembler.files });
    });
    if (!chat.bundleGet(item.id)) finish({ timedOut: true });
  });
  inflight.set(key, asked);
  return asked;
}

/** Test seam: forget what was kept and what is being fetched. */
export function resetPodFetch(): void {
  kept.clear();
  inflight.clear();
}

/** The app's manifest as a bundle's `sylo.json` holds it, or `undefined` when it is not a readable app manifest. */
export function podManifestOf(files: Readonly<Record<string, Uint8Array>>): AppManifest | undefined {
  const bytes = files["sylo.json"];
  if (bytes === undefined) return undefined;
  try {
    const read = manifestSchema.safeParse(JSON.parse(new TextDecoder().decode(bytes)));
    return read.success && read.data.kind === "app" ? read.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The app's glyphs and its tile picture as a data URL when it has one. The glyphs are the pack's, named by `app.glyph` in the manifest (the bundle standard, rule 47): a
 * glyph file in the bundle, an unknown id and a missing one all draw the pack's default, so no drawing a bundle carries ever reaches the tab bar or the sidebar.
 */
export function podArtOf(files: Readonly<Record<string, Uint8Array>>): { glyphs: PodGlyphs; icon?: string } {
  const picture = (["icon.webp", "icon.png"] as const).find((name) => files[name] !== undefined);
  const icon = picture === undefined ? undefined : `data:image/${picture.endsWith("webp") ? "webp" : "png"};base64,${base64Of(files[picture] as Uint8Array)}`;
  const manifest = podManifestOf(files);
  const named = manifest?.app.glyph;
  // an app that names no glyph, or one the pack lacks, draws the pack's closest fit to what it is called and says, never the grid for all of them
  const glyph = named !== undefined && hasPodGlyph(named) ? named : manifest === undefined ? undefined : inferGlyphId(manifest.title, manifest.description);
  return { glyphs: podPackGlyphs(glyph), ...(icon === undefined ? {} : { icon }) };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------------------- grants

/** What an app reaching the person's own data, their Mac, the browser or their accounts is, shown first on the sheet and marked (the apps spec, the permission model). */
const SENSITIVE: readonly RegExp[] = [/^host\./u, /^memory\.read$/u, /^mepedia\./u, /^journal\./u, /^drive\./u, /^browser/u, /^connectors\./u, /^task$/u];

export const isSensitive = (capability: string): boolean => SENSITIVE.some((each) => each.test(capability));

/** The plain line for every capability that reaches the person's Mac (`host.*`). */
export const hostLine = (): string => t`Runs programs on your Mac as you, within what that Mac allows.`;

/** The sites a `net` grant covers, one each, as the sheet shows them: the grant is for these and no others. */
export const originSites = (origins: readonly string[]): string[] => origins.map((origin) => origin.replace(/^https:\/\//u, ""));

export const originsLine = (origins: readonly string[]): string => originSites(origins).join(", ");

/** The plain name of a capability, in the language on screen; one this build does not know keeps its own name. */
export function capabilityLabel(api: string): string {
  switch (api) {
    case "ai":
      return t`Ask the model`;
    case "ai.image":
      return t`Make pictures`;
    case "ai.video":
      return t`Make short clips`;
    case "ai.see":
      return t`Look at pictures`;
    case "ai.transcribe":
      return t`Turn speech into text`;
    case "ai.embed":
      return t`Search by meaning`;
    case "web.search":
      return t`Search the web`;
    case "web.news":
      return t`Read the news`;
    case "memory.read":
      return t`Read your memory`;
    case "memory.propose":
      return t`Suggest things to remember`;
    case "files":
      return t`Keep its own files`;
    case "notify":
      return t`Notify you`;
    case "net":
      return t`Reach listed websites`;
    case "host.files":
      return t`Read files on your Mac`;
    case "host.fetch":
      return t`Make web requests from your Mac`;
    case "host.exec":
      return t`Run programs on your Mac`;
    case "background":
      return t`Work while your phone is closed`;
    case "task":
      return t`Start tasks for you`;
    case "chat.post":
      return t`Post in your chat`;
    case "apps.call":
      return t`Use your other apps`;
    case "mepedia.read":
      return t`Read your Mepedia`;
    case "journal.read":
      return t`Read your journal`;
    case "journal.write":
      return t`Write in your journal`;
    case "drive.read":
      return t`Read your Drive`;
    case "drive.write":
      return t`Add files to your Drive`;
    default:
      return api;
  }
}

/** The app's capabilities as the sheet lists them: sensitive first, each in the manifest's order, with its `why`. */
export function sheetCapabilities(manifest: AppManifest): SheetCapability[] {
  const all = manifest.app.capabilities.map((each) => ({
    api: each.api as string,
    label: capabilityLabel(each.api),
    why: each.why,
    sensitive: isSensitive(each.api),
    ...(each.api.startsWith("host.") ? { note: hostLine() } : {}),
    ...(each.api === "net" && each.origins !== undefined ? { note: originsLine(each.origins), sites: originSites(each.origins) } : {}),
    ...(each.api === "background" && scheduleWords(manifest.app) !== undefined ? { note: scheduleWords(manifest.app) } : {}),
  }));
  return [...all.filter((each) => each.sensitive), ...all.filter((each) => !each.sensitive)];
}

/**
 * Whether the sheet is to be shown before the view loads: the app asks for a capability the person has not allowed at this version (the first open, or a version that asks for
 * more). An app that asks for nothing has nothing to allow, so it opens without one; a version that asks for no more than was allowed keeps what it had.
 */
export function needsSheet(declared: readonly string[], granted: AppGrantsFrame["apps"][number] | undefined): boolean {
  return declared.some((each) => granted === undefined || !granted.capabilities.includes(each));
}

/** What the person has allowed an app, intersected with what it declares: the set a bundle is made with. */
export function allowedFor(declared: readonly string[], granted: AppGrantsFrame["apps"][number] | undefined): string[] {
  return declared.filter((each) => granted?.capabilities.includes(each) === true);
}

// ------------------------------------------------------------------------------------------------------------------------------------------------------------- forwarder

/** The methods the device answers itself (`ui.*`); every other method of the table goes to the pod. */
const FORWARDED = API.filter((entry) => entry.need !== "ui").map((entry) => entry.method);

export interface PodForwarder {
  readonly handlers: Record<string, BridgeHandler>;
  /** The view is gone: every call still waiting is rejected. */
  dispose(): void;
}

let calls = 0;

/** The methods that only read what is the app's own or the person's, free of charge: a call of one that a drop left unanswered may be asked again, as the pod may already have run it once. */
const READS =
  /^(?:db\.(?:list|get|query)|kv\.(?:get|list)|secrets\.status|files\.(?:read|list)|memory\.(?:search|facts)|mepedia\.(?:list|get)|journal\.list|drive\.(?:list|search|read)|task\.status)$/u;

/**
 * The handlers of an app's bridge: one forwarder for every non-`ui.*` method of the app API, sent as `app_call {app, call, method, args}` and resolved by the `app_result` that
 * names the same `call`. A refusal or a failure rejects with the pod's fixed code as the error's message (the bridge answers the app with its own words, never the pod's).
 */
export function podForwarder(chat: PodTransport, app: string, timeoutMs = CALL_TIMEOUT_MS): PodForwarder {
  const waiting = new Map<
    string,
    {
      method: string;
      call: string;
      args: Readonly<Record<string, unknown>> | undefined;
      sent: boolean;
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  // unique among the forwarders of one run: a view that was closed and opened again must not take an answer meant for the one before
  const salt = Date.now().toString(36);
  const off = chat.onPodApp((event) => {
    if (event.kind !== "result") return;
    const result: AppResultFrame = event.result;
    const entry = waiting.get(result.call);
    if (entry === undefined) return;
    waiting.delete(result.call);
    clearTimeout(entry.timer);
    if (result.ok) entry.resolve(result.result ?? null);
    else {
      noteRefusal(app, entry.method, result.error?.code ?? "failed");
      entry.reject(new Error(result.error?.code ?? "failed"));
    }
  });
  // A call made while the connection is down never left: it goes out once it reopens. A call a drop left unanswered goes again only when it is a plain read: the pod may have run
  // it already and has no record of the call id, so a write, a paid call or a send must not run twice (its own timeout ends it).
  let down = false;
  const offConnection = chat.subscribe?.(() => {
    const open = chat.getSnapshot?.().isOpen;
    if (open === false) {
      down = true;
      for (const entry of waiting.values()) entry.sent = entry.sent && !READS.test(entry.method);
    } else if (open === true && down) {
      down = false;
      for (const entry of waiting.values()) entry.sent = entry.sent || chat.appCall(app, entry.call, entry.method, entry.args);
    }
  });
  const send =
    (method: string): BridgeHandler =>
    (args) =>
      new Promise((resolve, reject) => {
        if (args !== undefined && (typeof args !== "object" || args === null || Array.isArray(args))) return reject(new Error("invalid"));
        const call = `c${salt}-${++calls}`;
        const timer = setTimeout(() => {
          waiting.delete(call);
          noteRefusal(app, method, "unavailable");
          reject(new Error("unavailable"));
        }, timeoutMs);
        const asked = args as Readonly<Record<string, unknown>> | undefined;
        const entry = { method, call, args: asked, sent: false, resolve, reject, timer };
        waiting.set(call, entry);
        entry.sent = chat.appCall(app, call, method, asked);
        if (!entry.sent && chat.getSnapshot?.().isOpen === false) {
          down = true;
        } else if (!entry.sent) {
          waiting.delete(call);
          clearTimeout(timer);
          noteRefusal(app, method, "unavailable");
          reject(new Error("unavailable"));
        }
      });
  return {
    handlers: Object.fromEntries(FORWARDED.map((method) => [method, send(method)])),
    dispose() {
      off();
      offConnection?.();
      for (const [call, entry] of waiting) {
        clearTimeout(entry.timer);
        entry.reject(new Error("unavailable"));
        waiting.delete(call);
      }
    },
  };
}
