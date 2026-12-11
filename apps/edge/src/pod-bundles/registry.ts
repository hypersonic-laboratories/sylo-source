// The person's pod bundles (commands spec rules 242 and 243; client protocol rule 1087; apps spec rule 23): the apps, skills and souls installed on their Sylo, the drafts
// being made, and everything that happens when one is installed, replaced or taken out. It is the only model-facing writer of the apps record, and only of `a-` entries
// (invariant 4): it never moves a first-party app, never writes a grant, and writes `profile.personality` only for a soul, in lab, through the host's one function.
// Every change takes its turn in one queue, so two commands in flight never interleave a read and a write of the registry. Logs say counts, sizes and codes.
import { checkBundle, inLayout, LIMITS, type Problem } from "@sylo/bundle/check";
import { type Manifest, NAME } from "@sylo/bundle/manifest";
import { TEMPLATES } from "@sylo/bundle/templates";
import { MAX_INFLATED } from "@sylo/bundle/zip";
import { SKILL_PACK } from "@sylo/loop/skill-pack";
import { MAX_BUILTIN_SKILLS } from "@sylo/protocol/client/builtin-skills";
import type { PodItem, UpdateAdd } from "@sylo/protocol/client/pod-bundles";
import { MAX_POD_ITEMS } from "@sylo/protocol/client/pod-bundles";
import { type Log, logEvent } from "../log.ts";
import { labelOf } from "./fetch.ts";
import { type KeptDraft, type KeptItem, type KeptSource, type KeptVersion, PodLocked, type PodStore, PodUnreadable, type RegistryRecord } from "./store.ts";

/** The caps of the registry (spec 2.2). */
export const MAX_POD_BYTES = 16 * 1024 * 1024;
export const MAX_DRAFTS = 4;
export const DRAFT_DAYS = 7;
/** The most installs a day for an account (spec 2.3): a loop breaker, not a paid call. */
export const MAX_INSTALLS_A_DAY = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export type RefusalCode =
  | "exists"
  | "id_taken"
  | "limit_reached"
  | "rate_limited"
  | "locked"
  | "unreadable"
  | "not_found"
  | "bad_path"
  | "too_large"
  | "unavailable"
  | "no_soul"
  | "no_previous";

/** A refusal the command turns into fixed words for the model. */
export class PodRefusal extends Error {
  readonly code: RefusalCode;
  constructor(code: RefusalCode) {
    super(`pod bundles refused: ${code}`);
    this.name = "PodRefusal";
    this.code = code;
  }
}

/** Whether the apps record took an app's entry: `full` when it already lists as many as it may. */
export type AppEntryResult = "kept" | "full" | "unreadable";

/** Where an app's entry sits in the person's record: its place, and how many `tab` entries come before it. */
export interface AppSeat {
  readonly place: "tab" | "sidebar" | "hidden";
  readonly docked: number;
}

export interface PodRegistryHost {
  readonly store: PodStore;
  readonly now: () => number;
  /** The one writer of the apps record for a pod app: its `a-` entry only (`AppsDesk.podApp`). */
  readonly apps: {
    add(app: string, place: "tab" | "sidebar" | "hidden"): Promise<AppEntryResult>;
    remove(app: string): Promise<AppEntryResult>;
    /** The app's entry as the record holds it now (`AppsDesk.seat`), so what is said of where it is matches what each device draws; undefined where none is read. */
    seat(app: string): AppSeat | undefined;
  };
  /** The soul text in use (`null` the default), or undefined while the profile is not known; and the one function that changes it. */
  readonly soul: { current(): string | null | undefined; apply(text: string | null): Promise<boolean> };
  /** Clears what an app kept: its saved items, files and grants. */
  readonly wipeApp: (app: string) => Promise<void>;
  /** Tells every device the registry as it stands. */
  readonly announce: () => void;
  readonly failed: (error: unknown) => void;
  readonly log?: Log;
  /** The ids of the build's built-in skills; the skill pack's own when absent. */
  readonly builtinIds?: () => readonly string[];
}

/** What `install` takes besides the files. */
export interface InstallInput {
  readonly files: Readonly<Record<string, Uint8Array>>;
  readonly source: KeptSource;
  /** Whether the work read outside content or the files came from outside. */
  readonly outside: boolean;
  readonly replace: boolean;
  /** An update from the Hub: the version replaced is kept to go back to, and the item says it was moved. */
  readonly update?: boolean;
}

export type Installed =
  | { readonly ok: true; readonly item: KeptItem; readonly replaced: boolean; readonly soul?: { readonly tone: string; readonly hadPrevious: boolean } }
  | { readonly ok: false; readonly problems: readonly Problem[] };

const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);

/** The item as a device is told it. */
export function itemOf(item: KeptItem, inUse: boolean): PodItem {
  return {
    id: item.id,
    kind: item.kind,
    title: item.title,
    subtitle: item.subtitle,
    source: item.source.from,
    label: labelOf(item.source),
    version: item.version,
    hash: item.hash,
    outside: item.outside,
    ...(item.place === undefined ? {} : { place: item.place }),
    ...(inUse ? { active: true as const } : {}),
    ...(item.waiting === undefined ? {} : { update: { version: item.waiting.version, adds: [...item.waiting.adds] } }),
  };
}

/** The id `sylo bundle use --id` takes for the voice Sylo had before any soul. */
export const DEFAULT_SOUL_ID = "default";

/** The soul's text: its `SOUL.md` as the standard reads it. */
function soulText(files: Readonly<Record<string, Uint8Array>>): string {
  return new TextDecoder().decode(files["SOUL.md"]);
}

export class PodRegistry {
  readonly #host: PodRegistryHost;
  readonly #log: Log;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(host: PodRegistryHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** Runs `work` after every change before it, whether those succeeded or not. */
  #serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(work, work);
    this.#queue = next.catch(() => undefined);
    return next;
  }

  /** The registry as it stands, with drafts left unused for `DRAFT_DAYS` dropped. Throws `PodRefusal` `locked` or `unreadable`. */
  #read(): RegistryRecord {
    try {
      const record = this.#host.store.registry();
      const cutoff = this.#host.now() - DRAFT_DAYS * DAY_MS;
      if (record.drafts.every((draft) => draft.updated >= cutoff)) {
        return record;
      }
      const kept = record.drafts.filter((draft) => draft.updated >= cutoff);
      const next = { ...record, drafts: kept };
      this.#write(next);
      for (const draft of record.drafts.filter((each) => each.updated < cutoff)) {
        this.#host.store.dropFiles(`d.${draft.id}`);
      }
      return next;
    } catch (error) {
      throw this.#refusalOf(error);
    }
  }

  #refusalOf(error: unknown): unknown {
    if (error instanceof PodLocked) {
      return new PodRefusal("locked");
    }
    if (error instanceof PodUnreadable) {
      this.#log("podb.unreadable", {});
      return new PodRefusal("unreadable");
    }
    return error;
  }

  #write(record: RegistryRecord): void {
    try {
      this.#host.store.keepRegistry(record);
    } catch (error) {
      throw this.#refusalOf(error);
    }
  }

  /** The items, in the order installed. */
  list(): readonly KeptItem[] {
    return this.#read().items;
  }

  /** The registry frame's items. */
  frameItems(): PodItem[] {
    const record = this.#read();
    return record.items.map((item) => itemOf(item, item.kind === "soul" && record.soulInUse === item.id));
  }

  item(id: string): KeptItem | undefined {
    return this.#read().items.find((each) => each.id === id);
  }

  /** The files of an installed item, with its hash; undefined when the registry holds none of that id. */
  filesOf(id: string): { readonly item: KeptItem; readonly files: Record<string, Uint8Array> } | undefined {
    const item = this.item(id);
    if (item === undefined) {
      return undefined;
    }
    try {
      const files = this.#host.store.files(`b.${item.hash}`, item.chunks);
      return files === undefined ? undefined : { item, files };
    } catch (error) {
      throw this.#refusalOf(error);
    }
  }

  drafts(): readonly KeptDraft[] {
    return this.#read().drafts;
  }

  /** The files of a draft; undefined when there is none. */
  draftFiles(id: string): Record<string, Uint8Array> | undefined {
    const draft = this.#read().drafts.find((each) => each.id === id);
    if (draft === undefined) {
      return undefined;
    }
    try {
      return this.#host.store.files(`d.${id}`, draft.chunks);
    } catch (error) {
      throw this.#refusalOf(error);
    }
  }

  template(kind: PodItem["kind"]): readonly { readonly path: string; readonly text: string }[] {
    return Object.entries(TEMPLATES[kind]).map(([path, text]) => ({ path, text }));
  }

  /** The built-in skill ids the person turned off that this build still has; throws `PodRefusal` `locked` or `unreadable`. */
  builtinOff(): readonly string[] {
    const known = new Set(this.#builtinIds());
    return (this.#read().builtinOff ?? []).filter((id) => known.has(id));
  }

  #builtinIds(): readonly string[] {
    return this.#host.builtinIds?.() ?? SKILL_PACK.map((skill) => skill.id);
  }

  /**
   * Turns a built-in skill off or back on. Refuses an id the build does not have (`not_found`); ids the build no longer has are dropped as it writes. Nothing is written
   * when the list does not change.
   */
  setBuiltin(id: string, on: boolean): Promise<void> {
    return this.#serial(async () => {
      const known = new Set(this.#builtinIds());
      if (!known.has(id)) {
        throw new PodRefusal("not_found");
      }
      const record = this.#read();
      const off = new Set((record.builtinOff ?? []).filter((each) => known.has(each)));
      if (on) {
        off.delete(id);
      } else {
        off.add(id);
      }
      const next = [...off].sort().slice(0, MAX_BUILTIN_SKILLS);
      const { builtinOff: _was, ...rest } = record;
      this.#write(next.length === 0 ? rest : { ...rest, builtinOff: next });
      this.#log("podb.builtin", { off: next.length });
    });
  }

  /** The soul item in use now, if the registry applied one. */
  soulInUse(): string | undefined {
    return this.#read().soulInUse;
  }

  /** Whether a previous soul is kept. */
  hasPreviousSoul(): boolean {
    return this.#read().previousSoul !== undefined;
  }

  /** Starts a draft from the kind's template with `id` set. */
  draft(kind: PodItem["kind"], id: string, outside: boolean): Promise<readonly string[]> {
    return this.#serial(async () => {
      if (!NAME.test(id) || id.length > 22) {
        throw new PodRefusal("bad_path");
      }
      const record = this.#read();
      if (record.drafts.some((each) => each.id === id)) {
        throw new PodRefusal("exists");
      }
      if (record.drafts.length >= MAX_DRAFTS) {
        throw new PodRefusal("limit_reached");
      }
      const files: Record<string, Uint8Array> = {};
      for (const [path, text] of Object.entries(TEMPLATES[kind])) {
        files[path] = new TextEncoder().encode(path === "sylo.json" ? withId(text, id) : text);
      }
      const { chunks, bytes } = this.#putFiles(`d.${id}`, files);
      this.#write({ ...record, drafts: [...record.drafts, { id, kind, updated: this.#host.now(), chunks, bytes, outside }] });
      this.#log("podb.draft", { op: "start", files: Object.keys(files).length });
      return Object.keys(files).sort();
    });
  }

  /** Writes one file of a draft: whole, or added to the end of the file. */
  put(id: string, path: string, input: { readonly bytes: Uint8Array; readonly append: boolean }, outside: boolean): Promise<number> {
    return this.#serial(async () => {
      const record = this.#read();
      const draft = record.drafts.find((each) => each.id === id);
      if (draft === undefined) {
        throw new PodRefusal("not_found");
      }
      if (!inLayout(path)) {
        throw new PodRefusal("bad_path");
      }
      if (input.bytes.length > LIMITS.put && !/^icon\./u.test(path)) {
        throw new PodRefusal("too_large");
      }
      const files = this.draftFiles(id) ?? {};
      const before = files[path];
      const next = input.append && before !== undefined ? concat(before, input.bytes) : input.bytes;
      const total = Object.entries(files).reduce((sum, [name, kept]) => sum + (name === path ? 0 : kept.length), 0) + next.length;
      if (total > MAX_INFLATED || next.length > MAX_INFLATED) {
        throw new PodRefusal("too_large");
      }
      files[path] = next;
      const { chunks, bytes } = this.#putFiles(`d.${id}`, files);
      const drafts = record.drafts.map((each) =>
        each.id === id ? { ...each, updated: this.#host.now(), chunks, bytes, outside: each.outside || outside } : each,
      );
      this.#write({ ...record, drafts });
      this.#log("podb.draft", { op: "put", size: next.length });
      return next.length;
    });
  }

  /** Checks a draft against the standard. */
  async checkDraft(
    id: string,
  ): Promise<{ readonly ok: true; readonly manifest: Manifest; readonly files: number } | { readonly ok: false; readonly problems: readonly Problem[] }> {
    const files = this.draftFiles(id);
    if (files === undefined) {
      throw new PodRefusal("not_found");
    }
    const result = await checkBundle(files);
    return result.ok ? { ok: true, manifest: result.manifest, files: Object.keys(result.files).length } : { ok: false, problems: result.problems };
  }

  /** The kind of a draft, or undefined where there is none by that id. */
  draftKind(id: string): PodItem["kind"] | undefined {
    return this.#read().drafts.find((each) => each.id === id)?.kind;
  }

  /** Whether a draft's words are outside content: a draft made or changed in work that had read some. */
  draftOutside(id: string): boolean {
    return this.#read().drafts.find((each) => each.id === id)?.outside === true;
  }

  /** Installs a checked bundle: stores it, lists it, adds an app's entry, applies a soul. Nothing is stored if a rule is broken or a cap is past. */
  install(input: InstallInput, fromDraft?: string): Promise<Installed> {
    return this.#serial(() => this.#installNow(input, fromDraft));
  }

  /** `install` inside the queue, for the changes that are themselves in it. */
  async #installNow(input: InstallInput, fromDraft?: string): Promise<Installed> {
    const checked = await checkBundle(input.files);
    if (!checked.ok) {
      return { ok: false, problems: checked.problems };
    }
    const { manifest } = checked;
    const record = this.#read();
    const now = this.#host.now();
    const was = record.items.find((each) => each.id === manifest.id);
    this.#admit(record, manifest, was, input.replace, now);
    const ref = `b.${checked.hash}`;
    const stored = this.#store(ref, checked.files, record);
    const next: KeptItem = {
      kind: manifest.kind,
      id: manifest.id,
      version: manifest.version,
      title: manifest.title,
      subtitle: manifest.subtitle,
      source: input.source,
      hash: checked.hash,
      installed: was?.installed ?? now,
      updated: now,
      outside: input.outside || input.source.from !== "made",
      ...(manifest.kind === "app" ? { place: was?.place ?? manifest.app.place } : {}),
      chunks: stored.chunks,
      bytes: stored.bytes,
      ...carriedOver(was, input.update === true, manifest.version, now),
    };
    const done = await this.#settle(record, next, was, manifest, checked.files, fromDraft, now);
    this.#log("podb.install", { kind: manifest.kind, files: Object.keys(checked.files).length, bytes: stored.bytes, replaced: was !== undefined });
    return done;
  }

  /** The hash of the Hub index the updates last looked at in full. */
  hubSeen(): string | undefined {
    return this.#read().hubSeen;
  }

  /** Remembers the Hub index the updates have now looked at in full, so no build looks again until another is carried. */
  markHubSeen(index: string): Promise<void> {
    return this.#serial(async () => {
      const record = this.#read();
      if (record.hubSeen !== index) {
        this.#write({ ...record, hubSeen: index });
      }
    });
  }

  /**
   * Keeps a newer version of an app from the Hub apart, named by what it asks for beyond the installed one (`adds`): its files are stored and not run. One is kept: a newer one
   * replaces it. The installed version keeps running until `promote`.
   */
  stage(id: string, files: Readonly<Record<string, Uint8Array>>, adds: readonly UpdateAdd[]): Promise<KeptItem> {
    return this.#serial(async () => {
      const checked = await checkBundle(files);
      const record = this.#read();
      const was = record.items.find((each) => each.id === id && each.kind === "app");
      if (was === undefined) {
        throw new PodRefusal("not_found");
      }
      if (!checked.ok || checked.manifest.id !== id || checked.manifest.version <= was.version) {
        throw new PodRefusal("unavailable");
      }
      const stored = this.#store(`b.${checked.hash}`, checked.files, record);
      const waiting = { ...versionOf(checked.manifest, checked.hash, stored), adds: [...adds] };
      const item: KeptItem = { ...was, waiting };
      const written: RegistryRecord = { ...record, items: record.items.map((each) => (each.id === id ? item : each)) };
      this.#write(written);
      this.#sweep(written);
      this.#host.announce();
      return item;
    });
  }

  /** Installs the version of `id` that waits, when it is the one named: the person's OK. Undefined when nothing waits under that version. */
  promote(id: string, version: number): Promise<Installed | undefined> {
    return this.#serial(async () => {
      const was = this.#read().items.find((each) => each.id === id && each.kind === "app");
      const waiting = was?.waiting;
      if (was === undefined || waiting === undefined || waiting.version !== version) {
        return undefined;
      }
      const files = this.#filesOfRef(waiting);
      return files === undefined ? undefined : this.#installNow({ files, source: was.source, outside: true, replace: true, update: true });
    });
  }

  /** Swaps the installed version of an app with the one an update replaced, and leaves the Hub's updates alone up to the version it left. */
  back(id: string): Promise<KeptItem> {
    return this.#serial(async () => {
      const record = this.#read();
      const item = record.items.find((each) => each.id === id && each.kind === "app");
      if (item === undefined) {
        throw new PodRefusal("not_found");
      }
      const previous = item.previous;
      if (previous === undefined) {
        throw new PodRefusal("no_previous");
      }
      if (this.#filesOfRef(previous) === undefined) {
        throw new PodRefusal("not_found");
      }
      const now = this.#host.now();
      const { waiting: _waiting, ...rest } = item;
      const back: KeptItem = {
        ...rest,
        ...previous,
        updated: now,
        previous: { version: item.version, hash: item.hash, title: item.title, subtitle: item.subtitle, chunks: item.chunks, bytes: item.bytes },
        declined: Math.max(item.declined ?? 0, item.version),
        moved: { how: "back", from: item.version, at: now },
      };
      const written: RegistryRecord = { ...record, items: record.items.map((each) => (each.id === id ? back : each)) };
      this.#write(written);
      this.#sweep(written);
      this.#log("podb.back", { from: item.version, to: back.version });
      this.#host.announce();
      return back;
    });
  }

  #filesOfRef(kept: KeptVersion): Record<string, Uint8Array> | undefined {
    try {
      return this.#host.store.files(`b.${kept.hash}`, kept.chunks);
    } catch (error) {
      throw this.#refusalOf(error);
    }
  }

  /** The caps and the clashes of an install, as refusals. */
  #admit(record: RegistryRecord, manifest: Manifest, was: KeptItem | undefined, replace: boolean, now: number): void {
    // `default` names the built-in voice in `use` and in the list, so no soul can take it.
    if ((was !== undefined && was.kind !== manifest.kind) || (manifest.kind === "soul" && manifest.id === DEFAULT_SOUL_ID)) {
      throw new PodRefusal("id_taken");
    }
    if (was !== undefined && !replace) {
      throw new PodRefusal("exists");
    }
    if (was === undefined && record.items.length >= MAX_POD_ITEMS) {
      throw new PodRefusal("limit_reached");
    }
    const today = dayOf(now);
    if (record.installs?.day === today && record.installs.count >= MAX_INSTALLS_A_DAY) {
      throw new PodRefusal("rate_limited");
    }
  }

  /** Stores the files unless an item already holds this very set, and refuses past the account's room. */
  #store(ref: string, files: Readonly<Record<string, Uint8Array>>, record: RegistryRecord): { readonly chunks: number; readonly bytes: number } {
    const held = record.items.flatMap(keptSets).find((each) => `b.${each.hash}` === ref);
    if (held !== undefined) {
      return { chunks: held.chunks, bytes: held.bytes };
    }
    const used = record.items.flatMap(keptSets).reduce((sum, each) => sum + each.bytes, 0) + record.drafts.reduce((sum, each) => sum + each.bytes, 0);
    const size = Object.values(files).reduce((sum, bytes) => sum + bytes.length, 0);
    if (used + size > MAX_POD_BYTES) {
      throw new PodRefusal("limit_reached");
    }
    return this.#putFiles(ref, files);
  }

  #putFiles(ref: string, files: Readonly<Record<string, Uint8Array>>): { readonly chunks: number; readonly bytes: number } {
    try {
      return this.#host.store.putFiles(ref, files);
    } catch (error) {
      throw this.#refusalOf(error);
    }
  }

  /** The effects of an install after its files are kept, undone if the apps record or the soul refuses. */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the effects of an install in order, each undone by the same sweep
  async #settle(
    record: RegistryRecord,
    next: KeptItem,
    was: KeptItem | undefined,
    manifest: Manifest,
    files: Readonly<Record<string, Uint8Array>>,
    fromDraft: string | undefined,
    now: number,
  ): Promise<Installed> {
    // The files stored for this install are named by no record yet: sweeping drops them, and keeps those of the item replaced.
    const undo = (): void => this.#sweep(record);
    let soul: { readonly tone: string; readonly hadPrevious: boolean } | undefined;
    let previousSoul = record.previousSoul;
    let soulInUse = record.soulInUse;
    let defaultSoul = record.defaultSoul;
    if (manifest.kind === "app") {
      const result = await this.#host.apps.add(`a-${manifest.id}`, next.place ?? "sidebar");
      if (result !== "kept") {
        undo();
        throw new PodRefusal(result === "full" ? "limit_reached" : "locked");
      }
    }
    if (manifest.kind === "soul") {
      const applied = await this.#applySoul(record, soulText(files));
      if (applied === undefined) {
        undo();
        throw new PodRefusal("unavailable");
      }
      previousSoul = applied.previousSoul;
      defaultSoul = applied.defaultSoul;
      soulInUse = next.id;
      soul = { tone: manifest.soul.tone, hadPrevious: applied.previousSoul !== undefined };
    }
    const today = dayOf(now);
    const installs = { day: today, count: (record.installs?.day === today ? record.installs.count : 0) + 1 };
    const items = was === undefined ? [...record.items, next] : record.items.map((each) => (each.id === next.id ? next : each));
    const drafts = fromDraft === undefined ? record.drafts : record.drafts.filter((each) => each.id !== fromDraft);
    const after: RegistryRecord = {
      ...record,
      items,
      drafts,
      installs,
      ...(previousSoul === undefined ? {} : { previousSoul }),
      ...(defaultSoul === undefined ? {} : { defaultSoul }),
      ...(soulInUse === undefined ? {} : { soulInUse }),
    };
    this.#write(after);
    this.#sweep(after);
    this.#host.announce();
    return { ok: true, item: next, replaced: was !== undefined, ...(soul === undefined ? {} : { soul }) };
  }

  /** Applies a soul text and says what was in use before: the previous soul only changes when the text does. */
  async #applySoul(
    record: RegistryRecord,
    text: string,
  ): Promise<{ readonly previousSoul: RegistryRecord["previousSoul"]; readonly defaultSoul: RegistryRecord["defaultSoul"] } | undefined> {
    const current = this.#host.soul.current();
    if (current === undefined) {
      return undefined;
    }
    // The voice in use before the registry ever applied one is the default, kept for good.
    const defaultSoul = record.defaultSoul ?? (record.soulInUse === undefined && record.previousSoul === undefined ? { text: current } : undefined);
    if (current === text) {
      return { previousSoul: record.previousSoul, defaultSoul };
    }
    if (!(await this.#host.soul.apply(text))) {
      return undefined;
    }
    this.#log("podb.soul", { op: "apply" });
    return { previousSoul: { text: current }, defaultSoul };
  }

  /** Puts an installed soul in use, the one before the last change, or the default voice (`{id: "default"}`), which is always there to return to. */
  use(
    target: { readonly id: string } | "previous",
  ): Promise<{ readonly item?: KeptItem; readonly tone?: string; readonly restored: boolean; readonly isDefault?: true }> {
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the previous soul, the default and an installed one are three paths of one command
    return this.#serial(async () => {
      const record = this.#read();
      const toDefault = target !== "previous" && target.id === DEFAULT_SOUL_ID;
      if (target === "previous" || toDefault) {
        const back = toDefault ? (record.defaultSoul ?? { text: null }) : record.previousSoul;
        if (back === undefined) {
          throw new PodRefusal("no_soul");
        }
        const current = this.#host.soul.current();
        if (current === undefined || !(await this.#host.soul.apply(back.text))) {
          throw new PodRefusal("unavailable");
        }
        const { soulInUse: _gone, ...rest } = record;
        this.#write({ ...rest, previousSoul: { text: current } });
        this.#log("podb.soul", { op: toDefault ? "default" : "previous" });
        this.#host.announce();
        return { restored: true, ...(toDefault ? { isDefault: true as const } : {}) };
      }
      const item = record.items.find((each) => each.id === target.id && each.kind === "soul");
      const held = item === undefined ? undefined : this.filesOf(item.id);
      if (item === undefined || held === undefined) {
        throw new PodRefusal("not_found");
      }
      const applied = await this.#applySoul(record, soulText(held.files));
      if (applied === undefined) {
        throw new PodRefusal("unavailable");
      }
      this.#write({
        ...record,
        soulInUse: item.id,
        ...(applied.previousSoul === undefined ? {} : { previousSoul: applied.previousSoul }),
        ...(applied.defaultSoul === undefined ? {} : { defaultSoul: applied.defaultSoul }),
      });
      this.#host.announce();
      const manifest = JSON.parse(new TextDecoder().decode(held.files["sylo.json"])) as { soul?: { tone?: string } };
      return { item, ...(manifest.soul?.tone === undefined ? {} : { tone: manifest.soul.tone }), restored: false };
    });
  }

  /** Takes an item out: its files, an app's entry and what it kept; a soul in use goes back to the one before. */
  remove(id: string): Promise<KeptItem> {
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: an item, an app and a soul each leave in their own way
    return this.#serial(async () => {
      const record = this.#read();
      const item = record.items.find((each) => each.id === id);
      if (item === undefined) {
        throw new PodRefusal("not_found");
      }
      let previousSoul = record.previousSoul;
      let soulInUse = record.soulInUse;
      if (item.kind === "app") {
        if ((await this.#host.apps.remove(`a-${item.id}`)) === "unreadable") {
          throw new PodRefusal("locked");
        }
        await this.#host.wipeApp(`a-${item.id}`);
      }
      if (item.kind === "soul" && soulInUse === item.id) {
        const back = (record.defaultSoul ?? previousSoul)?.text ?? null;
        if (this.#host.soul.current() !== undefined && (await this.#host.soul.apply(back))) {
          this.#log("podb.soul", { op: "restore" });
        }
        previousSoul = undefined;
        soulInUse = undefined;
      }
      const { soulInUse: _kept, previousSoul: _before, ...rest } = record;
      const written: RegistryRecord = {
        ...rest,
        items: record.items.filter((each) => each.id !== id),
        ...(previousSoul === undefined ? {} : { previousSoul }),
        ...(soulInUse === undefined ? {} : { soulInUse }),
      };
      this.#write(written);
      this.#sweep(written);
      this.#log("podb.remove", { kind: item.kind });
      this.#host.announce();
      return item;
    });
  }

  /** Drops every file set no item and no draft names, so a refused install or a removed item leaves nothing behind. */
  #sweep(record: RegistryRecord): void {
    const named = new Set([...record.items.flatMap(keptSets).map((each) => `b.${each.hash}`), ...record.drafts.map((each) => `d.${each.id}`)]);
    for (const ref of this.#host.store.refs()) {
      if (!named.has(ref)) {
        this.#host.store.dropFiles(ref);
      }
    }
  }

  /** The person's data was erased with the account's keys. */
  erase(): void {
    this.#host.store.erase();
  }
}

/** The file sets an item holds: the installed version, the one to go back to and the one that waits. */
function keptSets(item: KeptItem): readonly { readonly hash: string; readonly chunks: number; readonly bytes: number }[] {
  return [item, ...(item.previous === undefined ? [] : [item.previous]), ...(item.waiting === undefined ? [] : [item.waiting])];
}

function versionOf(manifest: Manifest, hash: string, stored: { readonly chunks: number; readonly bytes: number }): KeptVersion {
  return { version: manifest.version, hash, title: manifest.title, subtitle: manifest.subtitle, chunks: stored.chunks, bytes: stored.bytes };
}

/**
 * What an install of an app over `was` carries from it: the version to go back to (an update from the Hub replaces it with the one it replaced), the version the person went back from,
 * and a waiting version that is still newer than the one installed. An update says how the item came to be as it is.
 */
function carriedOver(was: KeptItem | undefined, update: boolean, version: number, now: number): Partial<KeptItem> {
  if (was === undefined) {
    return {};
  }
  return {
    ...(update && was.kind === "app"
      ? {
          previous: { version: was.version, hash: was.hash, title: was.title, subtitle: was.subtitle, chunks: was.chunks, bytes: was.bytes },
          moved: { how: "updated" as const, from: was.version, at: now },
        }
      : { ...(was.previous === undefined ? {} : { previous: was.previous }), ...(was.moved === undefined ? {} : { moved: was.moved }) }),
    ...(was.declined === undefined ? {} : { declined: was.declined }),
    ...(was.waiting !== undefined && was.waiting.version > version ? { waiting: was.waiting } : {}),
  };
}

function concat(first: Uint8Array, second: Uint8Array): Uint8Array {
  const out = new Uint8Array(first.length + second.length);
  out.set(first);
  out.set(second, first.length);
  return out;
}

/** A template's manifest with its id set. */
function withId(text: string, id: string): string {
  const manifest = JSON.parse(text) as Record<string, unknown>;
  return `${JSON.stringify({ ...manifest, id }, null, 2)}\n`;
}
