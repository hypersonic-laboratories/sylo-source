// Looking at the page and pointing at it (the commands spec, rules 83 and 85; the browser-box spec, rules 183 to 185): `sylo browser look` shows the page's
// visible area as a picture, and `click --x --y` and `drag` take points in that picture's pixels, for what the accessibility tree lists nothing of: a
// puzzle drawn on a canvas, a grid of pictures, a slider inside a frame of another site. The coordinates are the latest picture's, turned here into the
// page's own before they reach the box, so the task never does that arithmetic.

import { decodeBase64url } from "@sylo/protocol/base64url";
import type { BrowserFlags } from "@sylo/protocol/box/checkout";
import { type BoxLook, lookFromParts, OLDER_BROWSER, readBoxLook, readBoxLookKept } from "@sylo/protocol/box/ops";
import { type Call, CommandError } from "../command.ts";
import { type Browser, type BrowserAnswer, CommandMemory, type HostArg, type SyloContext } from "../context.ts";
import type { ModelError } from "../output.ts";

/** What the latest picture showed: the region of the page's visible area it covers, in the page's pixels, and its own size. */
type Looked = NonNullable<CommandMemory["look"]>;

/** What each browser's commands keep between them where the browser keeps nothing for its run (`Browser.remembered`): it lasts as long as that object. */
const ownMemory = new WeakMap<object, CommandMemory>();

/**
 * What `browser`'s commands keep between them: the run's, which a launch that builds the browser again keeps (`Browser.remembered`), or else the object's own.
 * The latest picture is one of them, so a point is in its pixels whichever launch of the task looked.
 */
export function memoryOf(browser: Browser): CommandMemory {
  if (browser.remembered !== undefined) {
    return browser.remembered;
  }
  const kept = ownMemory.get(browser) ?? new CommandMemory();
  ownMemory.set(browser, kept);
  return kept;
}

export const OUTSIDE_PICTURE: ModelError = Object.freeze({
  code: "invalid_flag_value",
  message: "That point is outside the latest picture.",
  hint: "The picture's pixels run from 0 at its top left to its width and height; sylo browser look shows it again.",
});

export const POINT_ON_CONTROL: ModelError = Object.freeze({
  code: "invalid_flag_value",
  message: "Nothing was pressed: the page changed under that point, or the point is outside the page.",
  hint: "Look at the page again with sylo browser look, and point at what it shows now.",
});

export const NO_POINTING: ModelError = Object.freeze({
  code: "unavailable",
  message: "This browser can't look at a page or point at it yet.",
  hint: "Use the refs sylo browser observe lists; ask them to take over with sylo task ask --takeover.",
});

export const PAGE_HAS_A_SECRET: ModelError = Object.freeze({
  code: "not_allowed",
  message: "That page has a password, card or code field, so it isn't shown as a picture.",
  hint: "Use sylo browser observe for what the page lists.",
});

const BAD_PICTURE: ModelError = Object.freeze({
  code: "unavailable",
  message: "The browser couldn't show the page just now.",
  hint: "Try once more; if it fails again, tell them.",
});

/** Whether `flags` of `action` are a point or a drag, which take the latest picture's pixels. */
export function isPointing(action: string, flags: BrowserFlags): boolean {
  return (action === "click" && (flags.x !== undefined || flags.y !== undefined)) || action === "drag";
}

const REGION = ["x", "y", "width", "height"] as const;

/** Whether `flags` of a `look` name a whole region of the latest picture. */
function isRegion(action: string, flags: BrowserFlags): boolean {
  return action === "look" && REGION.every((name) => flags[name] !== undefined);
}

/** Whether every coordinate flag given is a point of the picture. */
function inPicture(flags: BrowserFlags, last: Looked): boolean {
  const limits: readonly (readonly [string, number])[] = [
    ["x", last.w],
    ["y", last.h],
    ["to-x", last.w],
    ["to-y", last.h],
  ];
  return limits.every(([name, limit]) => flags[name] === undefined || (typeof flags[name] === "number" && flags[name] <= limit));
}

/** The page's coordinates for the picture's, by the region the picture showed and its size; a region's width and height are not points, so they have no origin. */
function scaled(flags: BrowserFlags, last: Looked, region: boolean): BrowserFlags {
  const [across, down] = [last.region.width / last.w, last.region.height / last.h];
  const out: Record<string, number> = {};
  const put = (name: string, origin: number, scale: number, least: number): void => {
    if (flags[name] !== undefined) {
      out[name] = Math.max(least, Math.round(origin + Number(flags[name]) * scale));
    }
  };
  put("x", last.region.x, across, 0);
  put("y", last.region.y, down, 0);
  put("to-x", last.region.x, across, 0);
  put("to-y", last.region.y, down, 0);
  if (region) {
    put("width", 0, across, 1);
    put("height", 0, down, 1);
  }
  return out;
}

/**
 * `flags` with the picture's pixels turned into the page's, once a picture was looked at; a `look` of a part of the picture turned the same way. Without a
 * picture the points are the page's own. Any other flags are returned as they came.
 */
export function pageFlags(action: string, flags: BrowserFlags, browser: Browser): BrowserFlags {
  const region = isRegion(action, flags);
  const last = memoryOf(browser).look;
  if ((!isPointing(action, flags) && !region) || last === undefined) {
    return flags;
  }
  if (!inPicture(flags, last)) {
    throw new CommandError(OUTSIDE_PICTURE);
  }
  return { ...flags, ...scaled(flags, last, region) };
}

/** What a `look` the box refused is, in our own words: thrown. */
export function checkedLook(answer: BrowserAnswer): void {
  if (answer.outcome !== "refused") {
    return;
  }
  const refusal = LOOK_REFUSALS[answer.code];
  if (refusal !== undefined) {
    throw new CommandError(refusal);
  }
}

/** A look of one element that has no part in the page's visible area: a look does not scroll. */
export const ELEMENT_OUT_OF_VIEW: ModelError = Object.freeze({
  code: "invalid_flag_value",
  message: "That element has no part in view, so there is nothing to picture.",
  hint: "Bring it into view with sylo browser scroll --ref, then look again.",
});

const LOOK_REFUSALS: Readonly<Record<string, ModelError>> = {
  secret_field: PAGE_HAS_A_SECRET,
  unsupported: NO_POINTING,
  changed: BAD_PICTURE,
  obscured: ELEMENT_OUT_OF_VIEW,
};

const POINT_REFUSALS: Readonly<Record<string, ModelError>> = { wrong_kind: POINT_ON_CONTROL, changed: POINT_ON_CONTROL, unsupported: NO_POINTING };

/** A press held down (`--hold`) for a browser of an earlier minor than the one that holds (the browser-box spec, rule 184): nothing was pressed. */
export const NO_HOLDING: ModelError = Object.freeze({
  code: "unavailable",
  message: "This browser can't hold a press yet. Nothing was pressed.",
  hint: "If the page wants a press and hold, ask them to do it with sylo task ask --takeover.",
});

/** What a click at a point or a drag the box refused is, in our own words: thrown. `held` says the click asked for `--hold`. */
export function checkedPoint(answer: BrowserAnswer, held = false): void {
  if (held && answer.outcome === "refused" && answer.code === "unsupported" && answer.detail === OLDER_BROWSER) {
    throw new CommandError(NO_HOLDING);
  }
  const refusal = answer.outcome === "refused" ? POINT_REFUSALS[answer.code] : undefined;
  if (refusal !== undefined) {
    throw new CommandError(refusal);
  }
}

/** What a look answers with: what the picture is of, its size, and how its pixels are used. `of` is the ref of the one element it shows, when it shows one. */
function lookWords(picture: BoxLook, part: boolean, of?: string): string {
  const shows = of === undefined ? `${part ? "A picture of part of" : "A picture of"} the page's visible area` : `A picture of element ${of}`;
  return `${shows}, ${picture.w} by ${picture.h} pixels (attached). Point with sylo browser click --x --y or sylo browser drag --x --y --to-x --to-y, in this picture's pixels from its top left; to see a part of it sharper, sylo browser look --x --y --width --height in the same pixels.`;
}

const BASE64_CHUNK = 0x8000;

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += BASE64_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(at, at + BASE64_CHUNK));
  }
  return btoa(binary);
}

/**
 * Keeps what a `look` answered with and attaches its picture to the call; the words that say how to use it. The answer either holds the picture (rule 183) or
 * says how it is taken in parts (the browser-box spec, rule 203): the parts are then taken in order and put together, and bytes that are not exactly the JPEG
 * the browser said are no picture.
 */
export async function keepLook(text: string, browser: Browser, call: Call<SyloContext>, part: boolean, of?: string): Promise<string> {
  const picture = readBoxLook(text) ?? (await takenInParts(text, browser, call));
  if (picture === undefined) {
    throw new CommandError(BAD_PICTURE);
  }
  memoryOf(browser).look = { region: picture.region, w: picture.w, h: picture.h };
  call.pictures?.push({ mimeType: "image/jpeg", data: base64(picture.data) });
  return lookWords(picture, part, of);
}

/** The picture a look kept in the browser, taken part by part; none when the answer is not such a look's, a part is not had, or the bytes are not its picture. */
async function takenInParts(text: string, browser: Browser, call: Call<SyloContext>): Promise<BoxLook | undefined> {
  const kept = readBoxLookKept(text);
  if (kept === undefined) {
    return undefined;
  }
  const parts: Uint8Array[] = [];
  for (let part = 1; part <= kept.parts; part++) {
    const answer = await browser.call(
      { op: "look_part", args: { look: kept.look, part } },
      { signal: call.signal, key: call.key === undefined ? undefined : `${call.key}:part${part}` },
    );
    const bytes = answer.outcome === "done" ? decodeBase64url(answer.text) : undefined;
    if (bytes === undefined) {
      return undefined;
    }
    parts.push(bytes);
  }
  return lookFromParts(kept, parts);
}

/** Whether a look asked in parts was answered, unsent, as something the browser does not have: the look is then asked again as every browser takes it. */
export function partsNotThere(answer: BrowserAnswer): boolean {
  return answer.outcome === "refused" && answer.code === "unsupported" && answer.detail === OLDER_BROWSER;
}

/**
 * The control the box finds under a point, as an observation would write its role and name; none when the point is on no control (rule 184). `end` names
 * which point of the command it is (`probe` for a click's point and a drag's start, `probe-to` for a drag's end): the box answers a repeated key with its
 * first result whatever the point (the browser-box spec, rule 18), so each point has a key of its own, the same every time the command is run again.
 */
export async function controlAt(
  browser: Browser,
  point: { readonly x: HostArg; readonly y: HostArg },
  call: Call<SyloContext>,
  end: "probe" | "probe-to" = "probe",
): Promise<{ readonly role: string; readonly name: string } | undefined> {
  const answer = await browser.call(
    { op: "click_at", args: { ...point, probe: true } },
    { signal: call.signal, key: call.key === undefined ? undefined : `${call.key}:${end}` },
  );
  if (answer.outcome !== "done") {
    checkedPoint(answer);
    throw new CommandError(BAD_PICTURE);
  }
  const first = answer.text.split("\n", 1)[0] ?? "";
  if (/^No control at /u.test(first)) {
    return undefined;
  }
  // The line may say more after the control (a page that died, a dialog the page opened): the control is the box's own first words of it. From minor
  // 44 the box names the dialog or alert the point is inside before the full stop (rule 184): it is no part of the control's name.
  const parts = first.match(/^Control at \d+,\d+: (\S+) ("(?:[^"\\]|\\.)*")(?:, inside (?:dialog|alert) "(?:[^"\\]|\\.)*")?\./u);
  const [, role, quoted] = parts ?? [];
  if (role === undefined || quoted === undefined) {
    throw new CommandError(BAD_PICTURE);
  }
  return { role, name: JSON.parse(quoted) as string };
}
