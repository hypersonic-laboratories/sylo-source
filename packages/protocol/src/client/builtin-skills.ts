// The skills built into a person's Sylo, and the switch that turns one off (client protocol rule 1096, capability `builtin_skills`): `builtin_skills` lists them whole to
// every device that said the capability, and a device turns one off or back on with `builtin_skill_set`. Lab only: an account whose mode offers no bundles is told
// `on: false` and no items, and its `builtin_skill_set` changes nothing. Turning one off only narrows what your Sylo reads; the frames carry names and words, never a skill's text.
import * as z from "zod";

export const BUILTIN_SKILLS_CLIENT_TYPES = ["builtin_skill_set"] as const;
export const BUILTIN_SKILLS_SERVER_TYPES = ["builtin_skills"] as const;

/** The most built-in skills listed: the registry's own cap on skills the person may turn off. */
export const MAX_BUILTIN_SKILLS = 64;

const ITEM_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const NEEDS = /^(?:browser|mail|calendar|remote|app:[a-z][a-z0-9]*(?:-[a-z0-9]+)*)$/u;

const length = (text: string): number => [...text].length;
const line = (max: number): z.ZodString =>
  z
    .string()
    .min(1)
    .refine((text) => text.isWellFormed() && length(text) <= max && !/\p{Cc}/u.test(text), `1 to ${max} code points on one line`);
const builtinSkillId = z.string().max(22).regex(ITEM_ID);

/** One built-in skill as a device is told it: the words it shows, what it asks of the person, what it needs, and whether it is off or replaced by an installed skill. */
export const builtinSkillItemSchema = z.strictObject({
  id: builtinSkillId,
  title: line(40),
  subtitle: line(80),
  asks: z.array(line(120)).min(1).max(6),
  needs: z.array(z.string().max(40).regex(NEEDS)).max(4),
  /** The person turned it off. */
  off: z.literal(true).exactOptional(),
  /** An installed skill with this id is used instead. */
  replaced: z.literal(true).exactOptional(),
});
export type BuiltinSkillItem = z.infer<typeof builtinSkillItemSchema>;

/** The built-in skills, whole (rule 1096). `on` is false where the account's mode offers no bundles, with no items; `refused` answers a `builtin_skill_set` that kept nothing, to its sender alone. */
export const builtinSkillsFrameSchema = z
  .strictObject({
    type: z.literal("builtin_skills"),
    on: z.boolean(),
    items: z.array(builtinSkillItemSchema).max(MAX_BUILTIN_SKILLS),
    refused: z.literal(true).exactOptional(),
  })
  .refine((frame) => new Set(frame.items.map((item) => item.id)).size === frame.items.length, { message: "each item once" })
  .refine((frame) => frame.on || frame.items.length === 0, { message: "an account without bundles has none" });

/** Turns the built-in skill `id` off (`on: false`) or back on. */
export const builtinSkillSetFrameSchema = z.strictObject({ type: z.literal("builtin_skill_set"), id: builtinSkillId, on: z.boolean() });

export type BuiltinSkillsFrame = z.infer<typeof builtinSkillsFrameSchema>;
export type BuiltinSkillSetFrame = z.infer<typeof builtinSkillSetFrameSchema>;
