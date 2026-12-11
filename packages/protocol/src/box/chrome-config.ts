// The settings the edge sends a paired Chrome extension in its `box_admitted` frame, so a change to them ships from the server and needs no new store
// version. Data only: numbers inside bounds, a colour from Chrome's own set, and short lines of text a page draws with `textContent`. Nothing in it is code,
// an address or a pattern, and a member the extension does not know is dropped. The extension keeps its own limits of safety (which addresses it
// visits, which keys it sends, the pairing and its proof) and uses a member here only when it tightens a limit or sets a matter of taste: see the
// extension's remote-config.ts for which is which.

/** The colours Chrome gives a tab group. */
export const GROUP_COLORS = ["grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"] as const;
export type GroupColor = (typeof GROUP_COLORS)[number];

/**
 * The lines of the extension's popup the server may word. Not among them: the words that ask the person to approve a pairing, the line that says whether
 * Sylo is connected to this Chrome, and the Disconnect and Undo buttons. Those are the person's own and stay in the extension.
 */
export const COPY_KEYS = [
  "tagline",
  "connected.title",
  "connected.body",
  "undo.title",
  "undo.body",
  "undo.hint",
  "leaving.title",
  "leaving.body",
  "leaving.hint",
] as const;
export type CopyKey = (typeof COPY_KEYS)[number];

export interface ChromeConfig {
  /** The most tabs Sylo holds, the most it opens in a minute, and how long an unused one lasts: each can only be lowered from the extension's own. */
  readonly tabs?: { readonly max?: number; readonly opensPerMinute?: number; readonly idleCloseMs?: number };
  /** The name and colour of the tab group Sylo works in. The name starts with "Sylo", so it is always how the person tells Sylo's tabs from their own. */
  readonly group?: { readonly title?: string; readonly color?: GroupColor };
  /** How long the debugger (and the bar Chrome shows for it) stays on an idle tab, how long a step of waking a tab may take, how long a loading page holds it, and a command's wait. */
  readonly debugger?: {
    readonly idleDetachMs?: number;
    readonly wakeStepMs?: number;
    readonly loadHoldMs?: number;
    readonly commandTimeoutMs?: number;
  };
  /** The live view's pictures: JPEG quality, the longest side in pixels, and the least time between two. */
  readonly view?: { readonly quality?: number; readonly maxEdge?: number; readonly frameGapMs?: number };
  /** Words for the popup, by line. */
  readonly copy?: Readonly<Partial<Record<CopyKey, string>>>;
}

/** The bounds a number or a line may take: a value outside them is dropped, not clamped, so a typo is never half-applied. */
export const CHROME_CONFIG_BOUNDS = {
  tabs: { max: [1, 10], opensPerMinute: [1, 20], idleCloseMs: [60_000, 20 * 60_000] },
  debugger: { idleDetachMs: [1000, 6000], wakeStepMs: [1000, 30_000], loadHoldMs: [5000, 120_000], commandTimeoutMs: [3000, 60_000] },
  view: { quality: [20, 90], maxEdge: [320, 1024], frameGapMs: [50, 2000] },
  groupTitle: [1, 24],
  copyLine: [1, 160],
} as const;

const CONTROL = /[\p{Cc}\u2028\u2029]/u;
/** Words the product's copy never uses, and the em dash: text that does not pass through a pull request is held to the same rule. */
const NOT_OURS = /\u2014|\b(agent|assistant|bot)s?\b/i;

function whole(value: unknown, [low, high]: readonly [number, number] | readonly number[]): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= (low as number) && value <= (high as number) ? value : undefined;
}

function line(value: unknown, [low, high]: readonly [number, number] | readonly number[]): string | undefined {
  if (typeof value !== "string" || CONTROL.test(value) || NOT_OURS.test(value)) {
    return undefined;
  }
  const length = [...value].length;
  return length >= (low as number) && length <= (high as number) && value.trim() === value ? value : undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** Keeps the members of `raw` that are numbers inside `bounds`. */
function numbers<K extends string>(raw: unknown, bounds: Readonly<Record<K, readonly number[]>>): Partial<Record<K, number>> | undefined {
  const source = record(raw);
  if (source === undefined) {
    return undefined;
  }
  const kept: Partial<Record<K, number>> = {};
  for (const name of Object.keys(bounds) as K[]) {
    const value = whole(source[name], bounds[name]);
    if (value !== undefined) {
      kept[name] = value;
    }
  }
  return Object.keys(kept).length === 0 ? undefined : kept;
}

/**
 * What a frame's `config` is: every member that is well formed and in bounds, and nothing else. Never throws; anything that is not an object is an empty
 * config. Both the edge (before it sends) and the extension (before it uses) read it through here.
 */
export function readChromeConfig(raw: unknown): ChromeConfig {
  const source = record(raw);
  if (source === undefined) {
    return {};
  }
  const tabs = numbers(source.tabs, CHROME_CONFIG_BOUNDS.tabs);
  const debuggerTimes = numbers(source.debugger, CHROME_CONFIG_BOUNDS.debugger);
  const view = numbers(source.view, CHROME_CONFIG_BOUNDS.view);
  const groupSource = record(source.group);
  const named = line(groupSource?.title, CHROME_CONFIG_BOUNDS.groupTitle);
  const title = named?.startsWith("Sylo") === true ? named : undefined;
  const color = GROUP_COLORS.find((each) => each === groupSource?.color);
  const group = { ...(title === undefined ? {} : { title }), ...(color === undefined ? {} : { color }) };
  const copySource = record(source.copy);
  const copy: Partial<Record<CopyKey, string>> = {};
  for (const key of COPY_KEYS) {
    const text = line(copySource?.[key], CHROME_CONFIG_BOUNDS.copyLine);
    if (text !== undefined) {
      copy[key] = text;
    }
  }
  return {
    ...(tabs === undefined ? {} : { tabs }),
    ...(Object.keys(group).length === 0 ? {} : { group }),
    ...(debuggerTimes === undefined ? {} : { debugger: debuggerTimes }),
    ...(view === undefined ? {} : { view }),
    ...(Object.keys(copy).length === 0 ? {} : { copy }),
  };
}
