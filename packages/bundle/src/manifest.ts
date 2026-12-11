// The manifest `sylo.json` of the bundle standard (docs/specs/bundle/v1.md, rules 4 to 15, 24 and 27) as zod schemas, and the rule each member answers to.
import { z } from "zod";
import { CAPABILITIES } from "./api.ts";

export const KINDS = ["app", "skill", "soul"] as const;
export type Kind = (typeof KINDS)[number];
export const MANIFEST_MAX = 16 * 1024;

/** The commands spec's name grammar. */
export const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const FIELD_NAME = /^[a-z][a-z0-9_]{0,23}$/;

const length = (value: string): number => [...value].length;

/** Text of `min` to `max` code points, well formed, with no control character (a description may hold line feeds). */
function text(min: number, max: number, lines = false): z.ZodString {
  return z
    .string()
    .refine((value) => length(value) >= min && length(value) <= max, { message: `${min} to ${max} code points` })
    .refine((value) => value.isWellFormed() && !(lines ? /[^\P{Cc}\n]/u : /\p{Cc}/u).test(value), {
      message: "well-formed text with no control character",
    }) as z.ZodString;
}

const texts = (itemMax: number, max: number): z.ZodArray<z.ZodString> => z.array(text(1, itemMax)).min(1).max(max);

const httpsUrl = text(1, 2048).refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}, "an https address");

const httpsOrigin = text(1, 255).refine((value) => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.origin === value && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}, "an https origin with no path");

const field = z.object({
  type: z.enum(["text", "number", "boolean", "time"]),
  max: z.number().int().min(1).max(8000).optional(),
  required: z.boolean().optional(),
});

const capability = z.object({
  api: z.enum(CAPABILITIES),
  why: text(1, 120),
  origins: z.array(httpsOrigin).min(1).max(8).optional(),
});

/** The generated table actions every declared table has; a custom action may not take one of these names (rule 35). */
export const AUTO_ACTIONS = ["list", "get", "add", "update", "remove", "search"] as const;
const ACTION_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

const action = z.object({
  says: text(1, 120),
  kind: z.enum(["read", "write"]),
  args: z
    .record(z.string().regex(FIELD_NAME), field)
    .refine((args) => Object.keys(args).length <= 8)
    .default({}),
  result: text(1, 120).optional(),
});

/** The functions a `server/index.js` may export for a run, and the intervals of a schedule (docs/specs/bundle/v1.md, rules 40 and 41). */
const FUNCTION_NAME = /^[a-z][a-zA-Z0-9]{0,31}$/;
export const EVERY = ["15m", "30m", "1h", "2h", "3h", "4h", "6h", "8h", "12h", "24h"] as const;
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);

const schedule = z.union([
  z.strictObject({ run: z.string().regex(FUNCTION_NAME), every: z.enum(EVERY) }),
  z.strictObject({
    run: z.string().regex(FUNCTION_NAME),
    at: z.array(clock).min(1).max(8),
    days: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional(),
  }),
]);

const server = z.object({
  entry: z.literal("server/index.js"),
  functions: z.array(z.string().regex(FUNCTION_NAME)).min(1).max(16),
  schedule: z.array(schedule).max(4).optional(),
});

/** A key the person types in on their device for the app to use (rule 42). */
export const SECRET_NAME = /^[a-z0-9_]{1,32}$/;
const secret = z.object({
  name: z.string().regex(SECRET_NAME),
  label: text(1, 40),
  help: text(1, 240).optional(),
  origins: z.array(httpsOrigin).min(1).max(4),
  body: z.boolean().optional(),
  json: z.boolean().optional(),
});

const appPart = z.object({
  view: z.literal("view/index.html"),
  capabilities: z.array(capability).max(12).default([]),
  tables: z
    .record(
      z.string().regex(FIELD_NAME),
      z.object({ fields: z.record(z.string().regex(FIELD_NAME), field).refine((fields) => Object.keys(fields).length <= 16) }),
    )
    .refine((tables) => Object.keys(tables).length <= 8)
    .default({}),
  actions: z
    .record(z.string().regex(ACTION_NAME).max(24), action)
    .refine((actions) => Object.keys(actions).length <= 16)
    .default({}),
  kv: z
    .object({
      uiOnly: z
        .array(z.object({ prefix: z.string().regex(/^[a-z0-9][a-z0-9._:-]{0,39}$/), why: text(1, 120) }))
        .min(1)
        .max(8),
    })
    .optional(),
  server: server.optional(),
  secrets: z.array(secret).max(8).optional(),
  place: z.enum(["tab", "sidebar", "hidden"]).default("sidebar"),
  /** An id of the nav glyph pack (rule 47); whether the pack holds it is the checker's to say, so an older bundle with another id still reads. */
  glyph: z
    .string()
    .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
    .max(40)
    .optional(),
  tint: z.enum(["app", "skill"]).optional(),
  /**
   * How the app's page wears Sylo's frame on a device (rule 48): `background` is the colour behind Sylo's header and under its bottom bar, so the page reads as one
   * surface with the app (a device that is told the screen's own background by the frame uses that first); `nav: "own"` says the app draws its own bottom navigation,
   * and the device then draws no bar of its own over it (the person leaves by the header's sidebar button). Absent: the device's canvas and its bar.
   */
  chrome: z
    .object({
      background: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/)
        .optional(),
      nav: z.enum(["sylo", "own"]).optional(),
    })
    .optional(),
});

const skillPart = z.object({
  asks: texts(120, 6),
  words: z
    .array(z.string().regex(/^[a-z0-9][a-z0-9 '-]{0,39}$/))
    .max(24)
    .default([]),
  uses: z
    .array(z.string().regex(/^[a-z][a-z0-9-]* [a-z][a-z0-9-]*$/))
    .max(16)
    .optional(),
  covers: z.array(text(1, 40).regex(NAME)).max(8).optional(),
  needs: z
    .array(z.string().regex(/^(?:browser|mail|calendar|remote|app:[a-z][a-z0-9]*(?:-[a-z0-9]+)*)$/))
    .max(4)
    .optional(),
  aliases: z.array(text(1, 40).regex(NAME)).max(4).optional(),
  tasks: z.array(text(1, 64)).max(16).optional(),
});

const soulPart = z.object({
  tone: text(1, 24),
  sample: z
    .array(z.object({ from: z.enum(["person", "sylo"]), text: text(1, 280) }))
    .min(1)
    .max(10),
});

const head = {
  sylo: z.literal(1),
  id: text(1, 22).regex(NAME),
  version: z
    .number()
    .int()
    .min(1)
    .max(2 ** 31 - 1),
  title: text(1, 40),
  subtitle: text(1, 80),
  description: text(1, 1200, true),
  by: text(1, 60),
  can: texts(120, 8),
  cannot: texts(120, 8),
  source: httpsUrl.optional(),
};

export const appManifest = z.object({ ...head, kind: z.literal("app"), app: appPart });
export const skillManifest = z.object({ ...head, kind: z.literal("skill"), skill: skillPart });
export const soulManifest = z.object({ ...head, kind: z.literal("soul"), soul: soulPart });
export const manifestSchema = z.discriminatedUnion("kind", [appManifest, skillManifest, soulManifest]);

export type AppManifest = z.infer<typeof appManifest>;
export type SkillManifest = z.infer<typeof skillManifest>;
export type SoulManifest = z.infer<typeof soulManifest>;
export type Manifest = z.infer<typeof manifestSchema>;

function appRule(path: readonly string[]): number {
  const [, second, third] = path;
  switch (second) {
    case "capabilities":
      return third !== undefined && path.length > 3 && path[3] === "origins" ? 13 : 12;
    case "tables":
      return 14;
    case "actions":
      return 34;
    case "kv":
      return 37;
    case "server":
      return path[2] === "schedule" ? 41 : 40;
    case "secrets":
      return 42;
    case "place":
    case "tint":
      return 15;
    case "glyph":
      return 47;
    case "chrome":
      return 48;
    default:
      return 11;
  }
}

/** The rule (docs/specs/bundle/v1.md) a manifest member answers to. */
export function ruleOfMember(path: readonly PropertyKey[]): number {
  const [first] = path.map(String);
  switch (first) {
    case "sylo":
    case "kind":
      return 5;
    case "id":
      return 6;
    case "version":
      return 7;
    case "title":
    case "subtitle":
    case "description":
    case "by":
      return 8;
    case "can":
    case "cannot":
      return 9;
    case "source":
      return 10;
    case "app":
      return appRule(path.map(String));
    case "skill":
      return 24;
    case "soul":
      return 27;
    default:
      return 4;
  }
}
