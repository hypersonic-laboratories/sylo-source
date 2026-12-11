// A routine's allowances (client protocol, rules 793 to 796, minor 78; crypto objects spec, rules 216 to 219): the consequential actions a
// routine may take without an approval card. A routine card and the routine list carry them as the bytes of their crypto object, which a
// device decodes and shows; the command line and the server work with them as the values here, member for member the object's. This file
// holds what they share: the spellings, the bounds and the schema of one allowance as a value.
//
// An allowance is the person's content: its commands, accounts, recipients and fields go only to the person's own connections and sealed
// stores, never into a log line, an error report or diagnostics.
import * as z from "zod";

/** The minor that added a routine's allowances (rules 793 to 796). */
export const ROUTINE_ALLOW_MINOR = 78;

/** The action kinds a routine allowance may cover: never a purchase or a call (crypto objects spec, rule 216). */
export const allowanceKinds = ["send", "event", "delete", "share", "app"] as const;
export type AllowanceKind = (typeof allowanceKinds)[number];

/** The most allowances a routine names, recipients an allowance lists and fields it pins (rule 216). */
export const MAX_ALLOWANCES = 4;
export const MAX_ALLOWANCE_TO = 20;
export const MAX_ALLOWANCE_FIELDS = 16;
/** The most actions an allowance covers in one run, and in a day (rule 216). */
export const MAX_PER_RUN = 20;
export const MAX_PER_DAY = 50;
/** The most bytes a routine's allowances object takes (crypto objects spec, rules 49 and 216), and its base64url text on a card (rule 793). */
export const MAX_ALLOW_OBJECT = 4096;
export const MAX_ALLOW_TEXT = 5462;

const NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const CONTROL = /\p{Cc}/u;
const MAX_SAFE = Number.MAX_SAFE_INTEGER;

/** Two names of at most 32 characters joined by `separator`: a command (`mail send`) or a tool (`github.comment`). */
export function isNamePair(text: string, separator: " " | "."): boolean {
  const parts = text.split(separator);
  return parts.length === 2 && parts.every((part) => part.length <= 32 && NAME.test(part));
}

const name = z.string().max(32).regex(NAME);
const handle = z
  .string()
  .min(1)
  .max(640)
  .refine((text) => text.isWellFormed() && !CONTROL.test(text) && Array.from(text).length <= 320, "a handle: 1 to 320 code points, no control character");
const fieldValue = z.union([
  z
    .string()
    .min(1)
    .max(40_000)
    .refine((text) => text.isWellFormed() && Array.from(text).length <= 20_000),
  z.int().min(-MAX_SAFE).max(MAX_SAFE),
  z.boolean(),
]);
const allowanceField = z.strictObject({ name, value: fieldValue });

/** One routine allowance (crypto objects spec, rule 216; client protocol, rule 793). */
export const routineAllowanceSchema = z
  .strictObject({
    command: z
      .string()
      .max(65)
      .refine((text) => isNamePair(text, " "), "a namespace and an action"),
    kind: z.enum(allowanceKinds),
    connection: z.string().regex(ID),
    tool: z
      .string()
      .max(65)
      .refine((text) => isNamePair(text, "."), "an app's tool")
      .exactOptional(),
    what: name.exactOptional(),
    to: z
      .array(handle)
      .min(1)
      .max(MAX_ALLOWANCE_TO)
      .refine((to) => new Set(to).size === to.length, "no recipient twice")
      .exactOptional(),
    fields: z
      .array(allowanceField)
      .min(1)
      .max(MAX_ALLOWANCE_FIELDS)
      .refine((fields) => new Set(fields.map((field) => field.name)).size === fields.length, "no field twice")
      .exactOptional(),
    perRun: z.int().min(1).max(MAX_PER_RUN),
    perDay: z.int().min(1).max(MAX_PER_DAY),
  })
  .refine((allowance) => (allowance.tool !== undefined) === (allowance.kind === "app"), { message: "a tool exactly for an app action" })
  .refine((allowance) => (allowance.what !== undefined) === (allowance.kind === "delete"), { message: "what exactly for a delete" })
  .refine((allowance) => allowance.fields === undefined || allowance.kind === "app", { message: "fields only for an app action" })
  .refine((allowance) => allowance.perDay >= allowance.perRun, { message: "perDay is perRun or more" });
export type RoutineAllowance = z.infer<typeof routineAllowanceSchema>;

/** A routine's allowances: 1 to 4, none the same as another (rule 216). */
export const routineAllowSchema = z
  .array(routineAllowanceSchema)
  .min(1)
  .max(MAX_ALLOWANCES)
  .refine((allow) => new Set(allow.map(allowanceKey)).size === allow.length, "no allowance twice");

/** An allowance's members in a fixed order, so two that hold the same are the same text. */
export function allowanceKey(allowance: RoutineAllowance): string {
  return JSON.stringify([
    allowance.command,
    allowance.kind,
    allowance.connection,
    allowance.tool ?? null,
    allowance.what ?? null,
    allowance.to ?? null,
    allowance.fields?.map((field) => [field.name, field.value]) ?? null,
    allowance.perRun,
    allowance.perDay,
  ]);
}

/** Whether two lists of allowances are the same, allowance for allowance and member for member, in order (rule 795). */
export function sameAllowances(a: readonly RoutineAllowance[] | undefined, b: readonly RoutineAllowance[] | undefined): boolean {
  const left = a ?? [];
  const right = b ?? [];
  return left.length === right.length && left.every((allowance, index) => right[index] !== undefined && allowanceKey(allowance) === allowanceKey(right[index]));
}
