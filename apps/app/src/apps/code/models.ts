/**
 * The models each computer's Claude Code offers (client protocol, rule 1044), as the New session sheet reads them: kept per computer for the session
 * and, through ./modelsKept.ts, in the app's sealed cache, so the picker shows a computer's list at once on the next launch and brings a fresh one
 * a moment later. The wire is ./live.ts's; this holds the answer, turns it into the picker's choices, and falls back to the fixed three when a
 * computer has told none (an older Sylo or Mac, a program not signed in).
 */
import { t } from "@lingui/core/macro";
import { MODEL_VALUE } from "@sylo/protocol/client/remote-models";
import { useEffect, useMemo, useState } from "react";
import { create } from "zustand";

import type { Choice, Harness, Model } from "./harness";

export { isModelPick } from "./harness";

import type { ModelChoice } from "./source";
import { useCode } from "./store";

export const MODELS_SLOT = "code-models";
/** A computer's list is asked again after this long, and whenever the computer comes online. */
export const MODELS_STALE_MS = 10 * 60_000;
/** The computers kept, newest first. */
export const KEEP_HOSTS = 8;
/** A computer that told no list is asked again after this long (a little over the 30 seconds the app waits after a miss, ./live.ts). */
export const MODELS_AGAIN_MS = 31_000;

export interface HostModels {
  /** When it was told (ms). */
  readonly at: number;
  readonly models: readonly ModelChoice[];
}

export interface KeptModels {
  readonly v: 1;
  readonly hosts: Readonly<Record<string, HostModels>>;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isModel = (value: unknown): value is ModelChoice =>
  isRecord(value) &&
  typeof value.value === "string" &&
  value.value.length <= 64 &&
  MODEL_VALUE.test(value.value) &&
  typeof value.name === "string" &&
  value.name !== "" &&
  (value.description === undefined || typeof value.description === "string");
const isHostModels = (value: unknown): value is HostModels =>
  isRecord(value) && typeof value.at === "number" && Array.isArray(value.models) && value.models.length <= 20 && value.models.every(isModel);

export function isKeptModels(value: unknown): value is KeptModels {
  return isRecord(value) && value.v === 1 && isRecord(value.hosts) && Object.values(value.hosts).every(isHostModels);
}

/** The newest `KEEP_HOSTS` computers' lists. */
export function bounded(hosts: Readonly<Record<string, HostModels>>): Record<string, HostModels> {
  return Object.fromEntries(
    Object.entries(hosts)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, KEEP_HOSTS),
  );
}

interface ModelsState {
  hosts: Readonly<Record<string, HostModels>>;
  /** Keeps what a computer told, at `at`. */
  keep: (hostId: string, models: readonly ModelChoice[], at: number) => void;
  /** Forgets one computer's list (it does not offer the op any more). */
  drop: (hostId: string) => void;
  clear: () => void;
}

export const useModels = create<ModelsState>((set) => ({
  hosts: {},
  keep: (hostId, models, at) => set((s) => ({ hosts: bounded({ ...s.hosts, [hostId]: { at, models } }) })),
  drop: (hostId) =>
    set((s) => {
      const { [hostId]: _gone, ...rest } = s.hosts;
      return { hosts: rest };
    }),
  clear: () => set({ hosts: {} }),
}));

/** Whether a computer's list is still fresh at `now`. */
export const fresh = (held: HostModels | undefined, now: number): boolean => held !== undefined && now - held.at < MODELS_STALE_MS;

const titled = (word: string): string => `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
/** A version as it reads: `5-5` is 5.5, `4` is 4, `4.5` is 4.5. */
const versionOf = (major: string, minor: string | undefined): string => (minor === undefined ? major : `${major}.${minor}`);

/** The family and version a full model id names (`claude-opus-5-5`, `anthropic/claude-haiku-4.5`, `claude-3-5-sonnet-20241022`), or none for any other value. */
function fullId(value: string): { readonly family: string; readonly version: string } | undefined {
  const at = /(?:^|[/.])claude-([a-z0-9.-]+)/i.exec(value.replace(/\[\d+m\]$/i, ""));
  const tail = (at?.[1] ?? "")
    .toLowerCase()
    .replace(/-v\d+(?::\d+)?$/, "")
    .replace(/-(?:\d{8}|latest)$/, "");
  const named = /^([a-z]+)-(\d+)(?:[-.](\d+))?$/.exec(tail);
  if (named) return { family: titled(named[1] as string), version: versionOf(named[2] as string, named[3]) };
  const old = /^(\d+)(?:[-.](\d+))?-([a-z]+)$/.exec(tail);
  return old ? { family: titled(old[3] as string), version: versionOf(old[1] as string, old[2]) } : undefined;
}

/**
 * What a model is called to the person: "Family Version", such as Opus 5.5, Sonnet 4.6 or Fable 5, with " (1M context)" after a one-million-token variant, as Claude Code's own picker says it. A full id
 * (`claude-opus-5-5`, a gateway's `anthropic/claude-haiku-4.5`) names itself. An alias (`opus`) takes the version the computer's listed description names for
 * that family ("Opus 5.5 · Best for everyday, complex tasks"), and the program's own pick (`""` or `default`) the model its description says it resolves to
 * ("currently Opus 5.5"). Undefined where nothing names it (the caller then says only what it knows, such as Default).
 */
export function modelName(value: string, listed?: readonly ModelChoice[]): string | undefined {
  const full = fullId(value);
  const own = value === "" || value === "default";
  const window = (entry: ModelChoice | undefined) =>
    /\[1m\]$/i.test(value) || /\b1m\b/i.test(entry?.name ?? "") || (own && /\b1m\b/i.test(entry?.description ?? "")) ? " (1M context)" : "";
  if (full) return `${full.family} ${full.version}${window(undefined)}`;
  // an alias with a window the list does not hold (`sonnet[1m]` where only `sonnet` is listed) takes the version of its family's own row
  const entry = listed?.find((model) => model.value === (own ? "default" : value)) ?? listed?.find((model) => model.value === value.replace(/\[\d+m\]$/i, ""));
  // an alias is one word (`opus`, `sonnet[1m]`): any other id (`gpt-5-codex`) is no family of ours and is named by nobody here
  // (`claude-sonnet`, the family's own id with no version in it, is the alias: "Sonnet", never the raw id)
  const family = own ? undefined : /^(?:claude-)?([a-z]+)(?:\[\d+m\])?$/i.exec(value)?.[1];
  const said = entry?.description ?? "";
  const match = family ? new RegExp(`\\b(${family})\\s+(\\d+(?:\\.\\d+)?)\\b`, "i").exec(said) : /\b([A-Z][a-z]+)\s+(\d+(?:\.\d+)?)\b/.exec(said);
  if (match) return `${titled((match[1] as string).toLowerCase())} ${match[2]}${window(entry)}`;
  return family ? `${titled(family.toLowerCase())}${window(entry)}` : undefined;
}

/** A value that names a family and no version: `opus`, `claude-sonnet`, `haiku[1m]`. */
const ALIAS = /^(?:claude-)?[a-z]+(?:\[\d+m\])?$/i;

/** A row that says a family or the program's own pick and not which model (`Default`, `Opus`): no version in its name, and its id is an alias. */
function isGeneric(id: string, label: string): boolean {
  return !/\d/.test(label) && (id === "" || ALIAS.test(id));
}

/**
 * The picker's choices, one to a model and each only its exact name (./models.ts `modelName`): no description lines, no prices. An alias is read as the model it
 * resolves to, and rows that resolve to the same model are one row: the explicit pick (it means the model) stands in the Default's place and answers to "" as well
 * (`also`). The program's own pick leads: where no explicit row is its model it reads "Default (Opus 5.5)". With no list, Default and the fixed models `fallback` names.
 * A row that names a family or Default and no version is `generic`: the New session screen offers it where nothing is running, the sheet of a running session never.
 */
export function modelChoices(listed: readonly ModelChoice[] | undefined, fallback: readonly Choice<string>[]): readonly Choice<string>[] {
  const mark = (row: Choice<string>): Choice<string> => (isGeneric(row.id, row.label) ? { ...row, generic: true } : row);
  if (listed === undefined || listed.length === 0) {
    return [{ id: "", label: t`Default` }, ...fallback].map(mark);
  }
  const explicit: Choice<string>[] = [];
  for (const model of listed) {
    if (model.value === "default") continue;
    const label = modelName(model.value, listed) ?? model.name;
    if (!explicit.some((kept) => kept.label === label)) explicit.push({ id: model.value, label });
  }
  const named = listed.some((model) => model.value === "default") ? modelName("default", listed) : undefined;
  const at = named === undefined ? -1 : explicit.findIndex((row) => row.label === named);
  const rows: Choice<string>[] =
    named === undefined
      ? [{ id: "", label: t`Default` }, ...explicit]
      : at >= 0
        ? // the Default and an explicit row of the same model are one: the explicit id, in the Default's place, which "" also names
          [{ ...(explicit[at] as Choice<string>), also: "" }, ...explicit.filter((_, i) => i !== at)]
        : [{ id: "", label: t`Default (${named})`, exact: named }, ...explicit];
  return rows.map(mark);
}

/**
 * The picker's rows with the standing model marked: when the model the session is on is none of the listed choices (a model a computer runs that its list does
 * not hold, a family id with no version), it is a marked row at the top named by `name`, so the picker never shows a chip's model as nothing chosen.
 */
export function withStanding<T extends { readonly on: boolean }>(rows: readonly T[], standing: string | undefined, row: (id: string) => T): readonly T[] {
  if (standing === undefined || standing === "" || rows.some((r) => r.on)) return rows;
  return [row(standing), ...rows];
}

/** The model a new session is started on: the pick, or for the program's own pick (`""`) the explicit row that is the model it resolves to (`also: ""`), else `""` (the program chooses). */
export function startModelOf(choices: readonly Choice<string>[], pick: string): string {
  return pick !== "" ? pick : (choices.find((row) => row.also === "")?.id ?? "");
}

/** What `choices` call the model `id` stands for: its row's label, else the name its own full id gives. Undefined where nothing names it. */
export function choiceName(choices: readonly Choice<string>[], id: string): string | undefined {
  const row = choices.find((m) => m.id === id || m.also === id);
  if (row !== undefined) return row.exact ?? row.label;
  if (id === "") return undefined;
  // a window the list does not hold (`sonnet[1m]`, its family `sonnet` listed): the family row's version, with the window
  const plain = /^(?:claude-)?[a-z]+(?=\[\d+m\]$)/i.exec(id)?.[0];
  const family = plain === undefined ? undefined : choices.find((m) => m.id === plain && /\d/.test(m.label));
  return family === undefined ? modelName(id) : `${family.label.replace(/ \(1M context\)$/, "")} (1M context)`;
}

/** Whether `a` and `b` are the same model to the person, whatever names them (Default, an alias, the full id the host reports). */
export function sameModel(choices: readonly Choice<string>[], a: string, b: string | undefined): boolean {
  if (b === undefined) return false;
  if (a === b) return true;
  const name = choiceName(choices, a);
  return name !== undefined && name === choiceName(choices, b);
}

/**
 * When a computer is asked again for its list, after `tries` asks that told none: `MODELS_AGAIN_MS`, doubling each time up to the ten minutes a list is kept (each ask
 * starts the program on that computer), while it is online; never once it has told one.
 */
export const askAgainIn = (told: boolean, online: boolean, tries = 0): number | undefined =>
  told || !online ? undefined : Math.min(MODELS_AGAIN_MS * 2 ** Math.min(tries, 5), MODELS_STALE_MS);

/**
 * The models `hostId` offers, as far as they are known: what was kept comes at once, and the source's answer replaces it when it comes (the source asks
 * only when the kept list is stale). Undefined while nothing is known, and for a computer that lists none.
 */
export function useHostModels(hostId: string | undefined): readonly ModelChoice[] | undefined {
  const source = useCode((s) => s.source);
  const online = useCode((s) => hostId !== undefined && s.snapshot.hosts.some((h) => h.id === hostId && h.online));
  const kept = useModels((s) => (hostId === undefined ? undefined : s.hosts[hostId]?.models));
  const [told, setTold] = useState<{ readonly hostId: string; readonly models: readonly ModelChoice[] } | undefined>();
  // a computer that has told none is asked again: when it comes online, and every `MODELS_AGAIN_MS` after a miss (the first ask is often made while it is still
  // connecting), so a session's sheet does not stay on "no list" for as long as the screen is open
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (source === undefined || hostId === undefined) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void source.models(hostId).then((models) => {
      if (!current) return;
      if (models !== undefined) setTold({ hostId, models });
      const wait = askAgainIn(models !== undefined, online, again);
      if (wait !== undefined) timer = setTimeout(() => setAgain((n) => n + 1), wait);
    });
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [source, hostId, online, again]);
  return told !== undefined && told.hostId === hostId ? told.models : kept;
}

/**
 * The model choices the composer's chip offers for `harness` on `hostId`, a new session's and a running one's alike: Default first, then what that
 * computer's Claude Code offers, or the fixed models until it has said. None for a program that names no model (the chip then shows nothing).
 */
export function useModelChoices(harness: Harness, hostId: string | undefined): readonly Choice<Model>[] {
  const listed = useHostModels(harness.id === "claude" ? hostId : undefined);
  return useMemo(() => (harness.models.length === 0 ? [] : modelChoices(listed, harness.models)), [listed, harness.models]);
}
