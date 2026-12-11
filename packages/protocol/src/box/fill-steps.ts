// Where a sign-in fill stopped, in the fixed words the browser box answers with and your Sylo keeps (the browser-box spec, rule 80). The box's
// `detail` of a failed fill is one of these and nothing else: never a value, a field's words, an address or an account.

/**
 * The steps a fill may say it stopped at, the only `detail` words the log keeps of one (`focus` is the word one box version said for `focus_ready`).
 * `look_top` is the look a fill makes before its first key at what is on top where the field sits, when Chrome gave an error and not an answer, twice.
 */
export const FILL_STEPS = Object.freeze([
  "nodes",
  "focus",
  "focus_ready",
  "focus_insert",
  "focus_after",
  "stale",
  "document",
  "address",
  "value",
  "gate",
  "look_top",
] as const);

/**
 * What holds the focus when a field could not be made ready (`focus_ready`), a closed set: the box reads it once, after the last try, and nothing
 * but the word leaves it. `page`: another element of the field's own document; `closed_shadow`: an element in a closed shadow root there, or a
 * host whose root can't be read (where a password manager's menu lives); `frame_same` and `frame_cross`: a frame of the field's origin, or of
 * another origin the box can read; `frame_unreachable`: a frame the box holds no session for and can't read; `none`: no element has it; `refused`:
 * Chrome refused to focus the field; `unreadable`: where the focus is could not be read; `script`: the box's own empty or select script, or a
 * key it sent, failed.
 */
export const FOCUS_HOLDERS = Object.freeze([
  "page",
  "closed_shadow",
  "frame_same",
  "frame_cross",
  "frame_unreachable",
  "none",
  "refused",
  "unreadable",
  "script",
] as const);
export type FocusHolder = (typeof FOCUS_HOLDERS)[number];

/** The holders that are another app in the person's browser holding the field, not the page: a password manager's menu or frame. */
export const THIEF_HOLDERS: readonly FocusHolder[] = Object.freeze(["closed_shadow", "frame_unreachable"] as const);

const HOLDER_PREFIX = "focus_ready.";

/**
 * The word to keep of a fill's `detail`: a `FILL_STEPS` word, or exactly `focus_ready.` and a `FOCUS_HOLDERS` word; undefined for anything else,
 * so a detail that is not one of the box's fixed words is never kept.
 */
export function fillStepWord(detail: unknown): string | undefined {
  if (typeof detail !== "string") {
    return undefined;
  }
  if ((FILL_STEPS as readonly string[]).includes(detail)) {
    return detail;
  }
  return detail.startsWith(HOLDER_PREFIX) && (FOCUS_HOLDERS as readonly string[]).includes(detail.slice(HOLDER_PREFIX.length)) ? detail : undefined;
}

/** The holder a kept step word names, when it is `focus_ready.<holder>`. */
export function holderOfStep(step: string | undefined): FocusHolder | undefined {
  const word = fillStepWord(step);
  return word?.startsWith(HOLDER_PREFIX) === true ? (word.slice(HOLDER_PREFIX.length) as FocusHolder) : undefined;
}
