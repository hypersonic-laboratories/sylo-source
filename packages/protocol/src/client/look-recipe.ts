// "Let Sylo enhance this" (client protocol rule 1116, capability `look_recipe`): a device asks the person's Sylo to look at a small copy of the picture they
// chose as the app's background and answer with a recipe for it: a few numbers and colours, never a picture. `look_recipe_ask` carries the picture's
// measurements and the copy; `look_recipe_result` answers it, to the asking connection alone, with the recipe or one fixed code.
//
// The recipe changes nothing by itself. The device reads it by its own rules and holds every number to the picture's readable minimum, exactly as it holds the
// person's own sliders, so no answer can make the app hard to read. The copy is the person's content: it travels in this one frame, is given to the model
// for this one answer, and is kept nowhere; logs hold counts and codes.
import * as z from "zod";

export const LOOK_RECIPE_CLIENT_TYPES = ["look_recipe_ask"] as const;
export const LOOK_RECIPE_SERVER_TYPES = ["look_recipe_result"] as const;

/** The recipe's version: a device reads the fields it knows of a version it knows. */
export const LOOK_RECIPE_VERSION = 1;
/** The most bytes of the copy, decoded: with the measurements it fits a frame. */
export const LOOK_PICTURE_MAX_BYTES = 61_440;
/** The most code points of the recipe's note: one line under a button. */
export const LOOK_NOTE_MAX = 120;
/** How many `look_recipe_ask` a connection may send in a minute. */
export const LOOK_ASKS_PER_MINUTE = 6;
/** How long your Sylo may take over one ask before it answers `failed`. */
export const LOOK_ANSWER_MS = 18_000;

/** What the copy is. */
export const lookPictureMimes = ["image/jpeg", "image/png"] as const;
/**
 * Why an ask has no recipe: `busy` (the connection's minute is spent), `no_keys` (your Sylo is sealed), `unavailable` (no model to ask),
 * `out_of_sparks` (the day's Sparks are spent), `failed` (the model could not be reached, or answered late or with nothing a recipe could be read from).
 */
export const lookRecipeCodes = ["busy", "no_keys", "unavailable", "out_of_sparks", "failed"] as const;
export type LookRecipeCode = (typeof lookRecipeCodes)[number];

const BASE64URL = /^[A-Za-z0-9_-]+$/;
const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;
const ASK_ID = /^[A-Za-z0-9_-]{1,32}$/;
/** A share from none to all, in thousandths: every number in these frames is a whole number, as everywhere on this wire. */
const unit = z.int().min(0).max(1000);
const color = z.string().regex(HEX_COLOR);
const span = z.tuple([unit, unit]);
const side = z.int().min(1).max(20_000);
const band = z.strictObject({ mean: unit, lo: unit, hi: unit, color });
const tint = z.strictObject({ color, strength: unit });
const point = z.strictObject({ x: unit, y: unit });
const length = (text: string): number => [...text].length;

/**
 * What the device tells of the picture: its shape, how light, dark and busy it measured, its own colours, each control's range now (its least is the
 * readable minimum), what is set now, and the person's highlight colour. Numbers and colours only; every share is in thousandths.
 */
export const lookBriefSchema = z.strictObject({
  v: z.literal(LOOK_RECIPE_VERSION),
  shape: z.enum(["phone", "wide"]),
  size: z.strictObject({ width: side, height: side }),
  measured: z.strictObject({ whole: band, top: band, middle: band, bottom: band, busy: unit, colors: z.array(color).max(4) }),
  ranges: z.strictObject({ blur: span, dark: span, light: span.nullable(), grain: span, dither: span, tint: span }),
  now: z.strictObject({ blur: unit, dark: unit, light: unit.nullable(), grain: unit, dither: unit, tint: tint.nullable(), focal: point }),
  highlight: color,
});
export type LookBrief = z.infer<typeof lookBriefSchema>;

/** A recipe: every field optional, each number 0 to 1000 thousandths (the device holds it to its own range), a tint or none, the point kept in view, a note of one line. */
export const lookRecipeSchema = z.strictObject({
  v: z.literal(LOOK_RECIPE_VERSION),
  blur: unit.exactOptional(),
  dark: unit.exactOptional(),
  light: unit.exactOptional(),
  grain: unit.exactOptional(),
  dither: unit.exactOptional(),
  tint: tint.nullable().exactOptional(),
  focal: point.exactOptional(),
  note: z
    .string()
    .min(1)
    .refine((text) => text.isWellFormed() && length(text) <= LOOK_NOTE_MAX && !/\p{Cc}/u.test(text), `1 to ${LOOK_NOTE_MAX} code points on one line`)
    .exactOptional(),
});
export type LookRecipe = z.infer<typeof lookRecipeSchema>;

/** A device asks for a recipe for the picture (rule 1116). Answered by one `look_recipe_result` with the same `ask`, to this connection alone. */
export const lookRecipeAskFrameSchema = z.strictObject({
  type: z.literal("look_recipe_ask"),
  ask: z.string().regex(ASK_ID),
  brief: lookBriefSchema,
  picture: z.strictObject({
    mime: z.enum(lookPictureMimes),
    /** The copy's bytes, base64url without padding. */
    data: z
      .string()
      .regex(BASE64URL)
      .max(Math.ceil((LOOK_PICTURE_MAX_BYTES * 4) / 3)),
  }),
});

/** The answer to a `look_recipe_ask`, by its `ask` (rule 1116): the recipe, or one fixed code. */
export const lookRecipeResultFrameSchema = z
  .strictObject({
    type: z.literal("look_recipe_result"),
    ask: z.string().regex(ASK_ID),
    ok: z.boolean(),
    recipe: lookRecipeSchema.exactOptional(),
    code: z.enum(lookRecipeCodes).exactOptional(),
  })
  .refine((frame) => (frame.ok ? frame.recipe !== undefined && frame.code === undefined : frame.code !== undefined && frame.recipe === undefined), {
    message: "a recipe, or a code",
  });

export type LookRecipeAskFrame = z.infer<typeof lookRecipeAskFrameSchema>;
export type LookRecipeResultFrame = z.infer<typeof lookRecipeResultFrameSchema>;
