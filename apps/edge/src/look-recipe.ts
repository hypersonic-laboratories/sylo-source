// "Let Sylo enhance this" (client protocol rule 1116): what your Sylo is asked about the picture a person chose as the app's background, and how its answer
// is read. Pure: the question is built from the device's measurements alone, and the answer is read into a recipe of whole numbers or nothing. The model
// is given the picture's small copy with the question (model/app-see.ts) and nothing of the person besides.
//
// A recipe is advice: the device holds every number to the picture's readable minimum whatever is answered here (apps/app design/backdrop/edit.ts), so the
// reader below only makes sure the wire's own bounds hold and that nothing but the known fields goes back.
import { LOOK_NOTE_MAX, type LookBrief, type LookRecipe, lookRecipeSchema } from "@sylo/protocol/client/look-recipe";

/** The most characters of an answer that are read: a recipe is a few dozen. */
export const MAX_LOOK_ANSWER = 4000;

/** The question: what the picture is for, what may be changed and within what, and the one shape of answer taken. */
export function lookRecipeQuestion(brief: LookBrief): string {
  return [
    "This picture is a person's own photo, used as the background behind an app's screens. Words and buttons sit over it.",
    "Choose how it is treated so that it looks its best and the words over it stay easy to read: a tasteful, restrained result, like a well-set wallpaper. Keep what makes the picture itself: its colours, its light, its subject.",
    "",
    "What you can set (every number is a whole number of thousandths, 0 to 1000):",
    "- blur: softening, as a share of the picture's shorter side. Busy detail behind words is tiring: soften a busy picture a little more, leave a calm one sharp.",
    "- dark: how strongly the picture is dimmed toward black when the app's words are white. The least in its range already keeps every word readable, and a picture looks most itself there. Go past the least only for a picture that is still glaring or distracting behind text, and then by as little as does it.",
    "- light: how strongly it is washed toward white when the app's words are dark (only where the ranges give one). The same: the least, unless the picture needs more.",
    "- grain: a fine film grain over it. A little (10 to 40) hides banding in smooth skies and gradients; leave it out on a detailed picture.",
    "- dither: a retro pattern of dots. Leave at 0 unless the picture clearly suits it.",
    '- tint: a wash of one colour, {"color":"#RRGGBB","strength":N}, or null for none. Most pictures are best with none. Use one only where it clearly helps (a muddy or mixed light, colours that fight the highlight colour), in a colour taken from the picture itself, at a low strength.',
    '- focal: the point of the picture to keep in view when it is cropped, {"x":N,"y":N} from its top-left: the subject (a face, the sun, the main shape), not the middle by habit.',
    "- note: one short plain sentence saying what you changed and why, for the person. No more than 100 characters.",
    "",
    "Each control has a range, given below as [least, most]. A value under the least is raised to it.",
    "Change only what improves this picture, and leave out every key that should stay as it is: a good answer often changes two or three things. Different pictures should get different answers.",
    "",
    "The picture's measurements, its ranges, what is set now, and the person's highlight colour:",
    JSON.stringify(brief),
    "",
    // The shape is given with letters, not numbers: given numbers, a model hands the same ones back for every picture (a real one answered "dark":620
    // for three pictures of five when the example said 640).
    'Answer with one JSON object and nothing else, in this shape, where each capital letter stands for a whole number of your own choosing and any key but "v" may be left out: {"v":1,"blur":B,"dark":D,"light":L,"grain":G,"dither":T,"tint":{"color":"#RRGGBB","strength":S},"focal":{"x":X,"y":Y},"note":"what you changed and why"}',
  ].join("\n");
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/u;

/** A share an answer gave, as the wire's whole thousandths: a number (times `scale`), brought inside 0 to 1000. Anything else is no value. */
function share(value: unknown, scale: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return undefined;
  }
  return Math.min(1000, Math.max(0, Math.round(value * scale)));
}

/**
 * What an answer's numbers are multiplied by to be thousandths: 1 as asked, or 1000 for an answer written as shares of one ("dark": 0.64), which a
 * model sometimes writes whatever it is asked. It is taken as shares only when every number in it is 0 to 1 and one of them is not whole: read as
 * thousandths, such an answer would set everything to nothing.
 */
function scaleOf(raw: Record<string, unknown>): number {
  const tint = isObject(raw.tint) ? raw.tint.strength : undefined;
  const focal = isObject(raw.focal) ? [raw.focal.x, raw.focal.y] : [];
  const numbers = [raw.blur, raw.dark, raw.light, raw.grain, raw.dither, tint, ...focal].filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v),
  );
  return numbers.length > 0 && numbers.every((v) => v >= 0 && v <= 1) && numbers.some((v) => !Number.isInteger(v)) ? 1000 : 1;
}

/** The JSON object in an answer: the answer itself, or what lies between its first `{` and its last `}` (a fence, a word before or after). */
function objectIn(text: string): unknown {
  const from = text.indexOf("{");
  const to = text.lastIndexOf("}");
  if (from < 0 || to <= from) {
    return undefined;
  }
  try {
    return JSON.parse(text.slice(from, to + 1));
  } catch {
    return undefined;
  }
}

/** One line of at most `LOOK_NOTE_MAX` code points with no control characters, or nothing. */
function noteOf(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.isWellFormed()) {
    return undefined;
  }
  const line = [
    ...value
      .replace(/\p{Cc}/gu, " ")
      // the marks that turn a line's direction or hide in it (the bidirectional controls, the zero-width space, the byte-order mark)
      .replace(/[\u061C\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/gu, "")
      .replace(/\s+/gu, " ")
      .trim(),
  ]
    .slice(0, LOOK_NOTE_MAX)
    .join("")
    .trim();
  return line === "" ? undefined : line;
}

/** An answer's tint: none (`null`), a plain hex colour with a strength, or no value at all. */
function tintOf(value: unknown, scale: number): LookRecipe["tint"] {
  if (value === null) {
    return null;
  }
  if (!isObject(value) || typeof value.color !== "string" || !HEX_COLOR.test(value.color)) {
    return undefined;
  }
  const strength = share(value.strength, scale);
  return strength === undefined ? undefined : { color: value.color.toUpperCase(), strength };
}

/** An answer's point to keep in view: both of its places, or no value. */
function focalOf(value: unknown, scale: number): LookRecipe["focal"] {
  if (!isObject(value)) {
    return undefined;
  }
  const x = share(value.x, scale);
  const y = share(value.y, scale);
  return x === undefined || y === undefined ? undefined : { x, y };
}

/**
 * A model's answer read as a recipe, or undefined when it is none: not JSON, not an object, or nothing in it a recipe has. Only the known fields are
 * taken, each inside the wire's bounds; the result always passes the frame's own schema.
 */
export function readLookRecipe(text: string): LookRecipe | undefined {
  if (text.length > MAX_LOOK_ANSWER) {
    return undefined;
  }
  const raw = objectIn(text);
  if (!isObject(raw)) {
    return undefined;
  }
  const scale = scaleOf(raw);
  const blur = share(raw.blur, scale);
  const dark = share(raw.dark, scale);
  const light = share(raw.light, scale);
  const grain = share(raw.grain, scale);
  const dither = share(raw.dither, scale);
  const tint = tintOf(raw.tint, scale);
  const focal = focalOf(raw.focal, scale);
  const note = noteOf(raw.note);
  const recipe: LookRecipe = {
    v: 1,
    ...(blur === undefined ? {} : { blur }),
    ...(dark === undefined ? {} : { dark }),
    ...(light === undefined ? {} : { light }),
    ...(grain === undefined ? {} : { grain }),
    ...(dither === undefined ? {} : { dither }),
    ...(tint === undefined ? {} : { tint }),
    ...(focal === undefined ? {} : { focal }),
    ...(note === undefined ? {} : { note }),
  };
  // a version and nothing else changes nothing: that is no recipe
  if (Object.keys(recipe).length < 2) {
    return undefined;
  }
  return lookRecipeSchema.safeParse(recipe).success ? recipe : undefined;
}
