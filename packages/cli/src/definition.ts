// Command definitions: the data every help page, JSON Schema and check is made from (docs/specs/commands/v1.md, rules 1 to 7).
import * as z from "zod";
import { NAME, TEXT, VALUE_TOKEN } from "./text.ts";

export const GATES = ["read", "write", "consequential"] as const;
export type Gate = (typeof GATES)[number];

export const RESERVED_NAMESPACES: readonly string[] = ["help"];
export const RESERVED_FLAGS: readonly string[] = ["help", "offset"];

function nameSchema(max: number, reserved: readonly string[]) {
  return z
    .string()
    .max(max)
    .regex(NAME)
    .refine((value) => !reserved.includes(value));
}

function textSchema(max: number) {
  return z
    .string()
    .max(max)
    .regex(TEXT)
    .refine((value) => value.isWellFormed());
}

const valueTokenSchema = z.string().max(32).regex(VALUE_TOKEN);
const flagName = nameSchema(32, RESERVED_FLAGS);
const flagDescription = textSchema(200);
/** The most times a repeated flag may be given: the most a definition may name (rule 3). */
export const MAX_FLAG_ITEMS = 100;
const maxItems = z.int().min(2).max(MAX_FLAG_ITEMS).exactOptional();

/** `hidden`: a flag only the host's own commands pass (the intake writes `--page`, the page extraction `--rows`). It parses as any flag does, but no manual, usage line, tool schema or approval card shows it. */
const hiddenSchema = z.literal(true).exactOptional();

/** `bareWords`: on a repeatable text flag, unquoted words that follow no flag are its text, the way a single text flag takes them (the action's one flag, or more of a value just given). */
const bareWordsSchema = z.literal(true).exactOptional();

const stringFlagSchema = z.strictObject({
  name: flagName,
  type: z.literal("string"),
  description: flagDescription,
  required: z.boolean().exactOptional(),
  maxLength: z.int().min(1).max(20000).exactOptional(),
  values: z.array(valueTokenSchema).min(2).max(20).exactOptional(),
  default: valueTokenSchema.exactOptional(),
  maxItems,
  hidden: hiddenSchema,
  bareWords: bareWordsSchema,
});

/** `clamp`: a number outside `min`..`max` is read as the nearest bound, so a guessed `--limit 100` answers with the most there is instead of an error. */
const clampSchema = z.literal(true).exactOptional();

const integerFlagSchema = z.strictObject({
  name: flagName,
  type: z.literal("integer"),
  description: flagDescription,
  required: z.boolean().exactOptional(),
  min: z.int().exactOptional(),
  max: z.int().exactOptional(),
  default: z.int().exactOptional(),
  maxItems,
  hidden: hiddenSchema,
  clamp: clampSchema,
});

const booleanFlagSchema = z.strictObject({ name: flagName, type: z.literal("boolean"), description: flagDescription, hidden: hiddenSchema });

export const flagDefinitionSchema = z.discriminatedUnion("type", [stringFlagSchema, integerFlagSchema, booleanFlagSchema]);
export type FlagDefinition = z.infer<typeof flagDefinitionSchema>;

export const outputLimitsSchema = z.strictObject({ maxChars: z.int().min(1).max(20000), paged: z.boolean().exactOptional() });
export type OutputLimits = z.infer<typeof outputLimitsSchema>;

export const exampleSchema = z.strictObject({ command: textSchema(500), description: textSchema(200) });
export type Example = z.infer<typeof exampleSchema>;

export const actionDefinitionSchema = z.strictObject({
  namespace: nameSchema(24, RESERVED_NAMESPACES),
  action: nameSchema(24, []),
  summary: textSchema(120),
  description: textSchema(600).exactOptional(),
  gate: z.enum(GATES),
  // The action only takes power away from work already running (it ends a coding run's turn or the run, or says no to a tool it asks for): it starts, sends and changes
  // nothing else, so provoked work, which is held to reads, may still make it (`syloAgentTool`, `onlyReadsOrStops`). Never set it for an action that gives anything power.
  stops: z.boolean().exactOptional(),
  flags: z.array(flagDefinitionSchema).max(16).exactOptional(),
  output: outputLimitsSchema,
  examples: z.array(exampleSchema).min(1).max(5),
  // For the person, never the model: no help page, index line or schema holds it (rule 170).
  says: textSchema(80).exactOptional(),
  // A read whose problems are corrected instead of refused (`readFlags`): a repeated flag takes its last value, extra items are cut, a number is clamped, an unknown value or flag is dropped.
  lenient: z.literal(true).exactOptional(),
  // Left out of a namespace's page and of the typed tools, so a build that does not offer it reads and sends the same bytes; its own manual (`sylo help <namespace> <action>`) is still printed.
  hidden: hiddenSchema,
});
export type ActionDefinition = z.infer<typeof actionDefinitionSchema>;

export const namespaceDefinitionSchema = z.strictObject({ name: nameSchema(24, RESERVED_NAMESPACES), summary: textSchema(120) });
export type NamespaceDefinition = z.infer<typeof namespaceDefinitionSchema>;

export const catalogSchema = z.strictObject({
  namespaces: z.array(namespaceDefinitionSchema).min(1).max(64),
  actions: z.array(actionDefinitionSchema).min(1).max(1024),
});
export type Catalog = z.infer<typeof catalogSchema>;

/** The flag a paged action gets besides its own (rule 34). */
export const OFFSET_FLAG: FlagDefinition = {
  name: "offset",
  type: "integer",
  description: "Where to start reading the output, in characters.",
  min: 0,
  default: 0,
};

/** The action's flags as the command line reads them: its own, then `offset` if it's paged. */
export function effectiveFlags(definition: ActionDefinition): readonly FlagDefinition[] {
  const flags = definition.flags ?? [];
  return definition.output.paged === true ? [...flags, OFFSET_FLAG] : flags;
}

/** Whether a flag is left out of everything shown to the model or the person (`hidden`). */
export function isHidden(flag: FlagDefinition): boolean {
  return flag.hidden === true;
}

/** The action's flags as the model sees them: `effectiveFlags` without the hidden ones. */
export function shownFlags(definition: ActionDefinition): readonly FlagDefinition[] {
  return effectiveFlags(definition).filter((flag) => !isHidden(flag));
}

/** The actions a namespace's page and the typed tools list: `effectiveFlags`' action counterpart, without the hidden ones. */
export function listedActions(actions: readonly ActionDefinition[]): readonly ActionDefinition[] {
  return actions.filter((action) => action.hidden !== true);
}
