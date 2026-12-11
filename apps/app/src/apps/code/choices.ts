/**
 * What the person chose last for a new session (the computer, the folder, the model), kept on this device so the next one starts where the
 * last left off, as Sylo RS remembers a model and a folder. Never anything of what was said.
 *
 *   useStarting.getState().set({ model: "sonnet" })
 *
 * And what they picked for a session that is open (the model their next words switch it to), which lives only as long as the app does: what the
 * session runs on is the host's to say (its started line and the `now:` lines after it), so a pick is only ever the next change, and it stays until the host
 * says the session is so.
 */
import { create } from "zustand";

import { kv } from "@/state/storage";

import { type Harness, harnessOf, isModelPick, type Model, type SessionSettings, settingsOf } from "./harness";
import { readMoved } from "./kv-moved";
import { canResume, type Session, splitBlocks } from "./model";

const KEY = "sylo.code.starting";

export interface Starting {
  readonly hostId?: string | undefined;
  readonly folder?: string | undefined;
  readonly model?: Model | "";
}

function stored(): Starting {
  try {
    const raw = readMoved(KEY, "sylo.remote.starting");
    const value: unknown = raw === undefined ? undefined : JSON.parse(raw);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    const v = value as Record<string, unknown>;
    return {
      ...(typeof v.hostId === "string" ? { hostId: v.hostId } : {}),
      ...(typeof v.folder === "string" ? { folder: v.folder } : {}),
      // a name the computer listed (rule 1044) or one of the fixed three; anything else is dropped
      ...(isModelPick(v.model) ? { model: v.model } : {}),
    };
  } catch {
    return {};
  }
}

interface StartingState extends Starting {
  set: (next: Starting) => void;
}

export const useStarting = create<StartingState>((set, get) => ({
  ...stored(),
  set: (next) => {
    set(next);
    const { hostId, folder, model } = get();
    kv.set(KEY, JSON.stringify({ ...(hostId ? { hostId } : {}), ...(folder ? { folder } : {}), ...(model !== undefined ? { model } : {}) }));
  },
}));

/** The model picked for the words that go next to one session. */
export interface Pick {
  readonly model?: Model;
}

interface PicksState {
  readonly by: Readonly<Record<string, Pick>>;
  pick: (key: string, next: Pick) => void;
  /** The words went to a session that carried on as a run of its own, or the pick is moot: nothing is pending for this key. */
  clear: (key: string) => void;
  /** The person took a pick back (the model chip's Default): the session is left as the host says it is. */
  drop: (key: string, what: "model") => void;
  /**
   * The host said how the session is set: a pick it now matches has been applied and is dropped, one it does not match stays. `same` says whether two model words
   * are one model (./models.ts `sameModel`, an alias `opus` and the id `claude-opus-5-5` the host reports are); without it they are the same only when equal.
   */
  settle: (key: string, reported: { readonly model?: Model }, same?: (pick: Model, reported: Model | undefined) => boolean) => void;
}

export const usePicks = create<PicksState>((set) => ({
  by: {},
  pick: (key, next) => set((s) => ({ by: { ...s.by, [key]: { ...s.by[key], ...next } } })),
  clear: (key) =>
    set((s) => {
      const { [key]: _gone, ...rest } = s.by;
      return { by: rest };
    }),
  drop: (key, what) =>
    set((s) => {
      const held = s.by[key];
      if (!held || held[what] === undefined) return s;
      const { [what]: _gone, ...left } = held;
      const { [key]: _all, ...rest } = s.by;
      return { by: Object.keys(left).length === 0 ? rest : { ...rest, [key]: left } };
    }),
  settle: (key, reported, same = (pick, host) => pick === host) =>
    set((s) => {
      const held = s.by[key];
      if (!held) return s;
      const left: Pick = {
        ...(held.model !== undefined && !same(held.model, reported.model) ? { model: held.model } : {}),
      };
      if (left.model === held.model) return s;
      const { [key]: _gone, ...rest } = s.by;
      return { by: Object.keys(left).length === 0 ? rest : { ...rest, [key]: left } };
    }),
}));

/**
 * What a session is set to now, from the host's own lines (device-host spec, rule 45): its `started` line, and a `now:` line each time its program applied a
 * change, the newest of each word winning. A word the host has not said is not here: nothing is guessed from a pick.
 */
export function runningOf(lines: readonly string[], parse: Harness["parse"]): { readonly model?: Model } {
  const was = looked;
  // the lines only grew at their end since the last look (the header's circle, the composer and the settle all ask of the same lines, and a thread gains a line at a
  // time): the older lines are what the last look already read, so only the newest one it held and the lines after it are read now
  const end = Math.max(0, lines.length - 1);
  if (was !== undefined && was.parse === parse && lines === was.lines) return was.found;
  const base =
    was !== undefined && was.parse === parse && was.lines.length > 0 && lines.length >= was.lines.length && sameBefore(lines, was.lines) ? was : undefined;
  const older = base ? mergeRunning(scanRunning(lines, base.lines.length - 1, end, parse), base.older) : scanRunning(lines, 0, end, parse);
  const found = mergeRunning(scanRunning(lines, end, lines.length, parse), older);
  looked = { lines, parse, older, found };
  return found;
}

/** Whether `lines` holds every line of `was` but the last, as they were. */
function sameBefore(lines: readonly string[], was: readonly string[]): boolean {
  for (let i = 0; i < was.length - 1; i += 1) if (lines[i] !== was[i]) return false;
  return true;
}

type Running = { readonly model?: Model };
/** The last look of `runningOf`: what the lines before the newest said (`older`) and all of them (`found`). */
let looked: { lines: readonly string[]; parse: Harness["parse"]; older: Running; found: Running } | undefined;

/** `newer` with what only `older` said filled in. */
function mergeRunning(newer: Running, older: Running): Running {
  const model = newer.model ?? older.model;
  return model ? { model } : {};
}

/** What lines `from` up to `to` (not including it) say, the newest of each word winning. */
function scanRunning(lines: readonly string[], from: number, to: number, parse: Harness["parse"]): Running {
  let model: Model | undefined;
  for (let i = to - 1; i >= from && model === undefined; i--) {
    const blocks = splitBlocks(lines[i] ?? "");
    for (let j = blocks.length - 1; j >= 0; j--) {
      const piece = parse(blocks[j] ?? "");
      if (piece?.kind === "started") {
        // the started line names the model in full (`claude-opus-5-5`): kept as it came, and named for the person where it is shown (./models.ts `modelName`)
        if (piece.model !== "") model ??= piece.model;
      } else if (piece?.kind === "now") {
        // a change the program applied names the model as the person picked it (`opus[1m]`)
        if (piece.model !== undefined && piece.model !== "") model ??= piece.model;
      }
    }
  }
  return model ? { model } : {};
}

/**
 * The model the computer says a session last answered with (the `model` of its read, capability `remote_model`), where the session's own lines name none: a
 * session started at the computer has no `started` line to read it from. The lines win, as they say what a pick applied; the computer's word is kept as it came
 * (a full id), and named for the person where it is shown (./models.ts `modelName`).
 */
function withHostModel<T extends { readonly model?: Model }>(reported: T, hostModel: string | undefined): T {
  if (reported.model !== undefined || hostModel === undefined || hostModel === "" || !isModelPick(hostModel)) return reported;
  return { ...reported, model: hostModel };
}

/**
 * How a session is set, what its chips say and what its next words carry (./harness.ts `settingsOf`), from the session, the lines the host gave for it and
 * what the person picked. The screen that draws the chips and the store that sends the words ask the same function, so what is shown is what goes.
 */
export function settingsFor(session: Session, lines: readonly string[], picked: Pick | undefined, hostModel?: string, forks?: boolean): SessionSettings {
  const harness = harnessOf(session.harness);
  const closed = session.state === "offline" || (session.state === "ended" && !canResume(session));
  return settingsOf({
    harness,
    // a session of Sylo's own goes on as the same session on the model it ran on, so its chip says what the host reported from its one thread, ended or
    // not; only a session started at the computer is carried on as a copy that starts on the model picked here
    state: closed ? "closed" : session.state === "ended" && session.run === undefined ? "ended" : "live",
    run: session.run !== undefined,
    reported: withHostModel(runningOf(lines, harness.parse), hostModel),
    picked,
    ...(forks === true ? { forks: true } : {}),
  });
}

/**
 * The header's choice of computer: the folder that stands is the saved computer's, else the one on screen's (a screen with none saved shows the first
 * computer that is on, with whatever folder is kept). So choosing the computer already shown keeps its folder, and choosing another leaves it behind.
 */
export function chooseFromHeader(saved: { readonly hostId?: string | undefined }, shown: string | undefined, hostId: string): Starting {
  return chooseComputer({ hostId: saved.hostId ?? shown }, hostId);
}

/** The computer chosen to start on: a folder is one computer's, so choosing another leaves the folder behind and choosing the same keeps it. */
export function chooseComputer(current: { readonly hostId?: string | undefined }, hostId: string): Starting {
  return current.hostId === hostId ? { hostId } : { hostId, folder: undefined };
}
