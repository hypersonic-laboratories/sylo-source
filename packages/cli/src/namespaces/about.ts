// `sylo about`: what your Sylo knows of itself, its app and what it can do (docs/specs/commands/v1.md, rule 78), so a question such as "what's
// a side chat?" is answered from the app as it ships and not guessed. The words live in ../about.ts, one place to keep true to the code.
import {
  ABILITY_TELLS,
  ABOUT_MAX_CHARS,
  ABOUT_TOPIC_NAMES,
  type AbilityTell,
  abilityOffered,
  abilitySay,
  aboutIndex,
  aboutTopic,
  canSay,
  canSayWhole,
  limitsSay,
  TELL_VALUES,
  type TellValue,
  tellValuesOffered,
} from "../about.ts";
import { type Call, CommandError, defineCommand, defineNamespace, type Namespace, type Offered } from "../command.ts";
import type { SyloContext } from "../context.ts";

const TELL_DESCRIPTION =
  "Show them, as it is, what you can or won't do: short (in general), whole (the full list), limits, or the one thing they asked about: buying, sign-ins, contacts or calls.";

/** The one flag `sylo about show` takes: which of the words code writes to show the person as they are. */
export const TELL_FLAG = { name: "tell", type: "string", description: TELL_DESCRIPTION, values: TELL_VALUES } as const;

export const ABOUT_DESCRIPTION =
  "Without a topic it lists the topics. Answer the person from a topic in your own words; asked what you can or won't do, --tell shows them the words as they are.";

export const ABOUT_EXAMPLES = [
  { command: "sylo about show", description: "The topics." },
  { command: "sylo about show --topic side-chats", description: "What side chats are and how to start one." },
  { command: "sylo about show --tell short", description: "Show them what you can do, as it is." },
  { command: "sylo about show --tell limits", description: "Show them what you won't or can't do." },
  { command: "sylo about show --tell calls", description: "Show them a yes to phone calls, as it is." },
] as const;

const isAbility = (tell: TellValue): tell is AbilityTell => (ABILITY_TELLS as readonly string[]).includes(tell);

/** The words a `--tell` value shows, written from the person's own command line. */
function tellWords(tell: TellValue, offered: Offered): string {
  if (isAbility(tell)) {
    return abilitySay(tell, offered);
  }
  switch (tell) {
    case "limits":
      return limitsSay(offered);
    case "whole":
      return canSayWhole(offered);
    default:
      return canSay(offered);
  }
}

/** What a result says when the lead is the whole reply: model-facing and fixed, with no directive and no description of the words. */
export const LEAD_ENDS_RESULT = "Sent to them as your whole reply.";

/** What a result starts with in a host with no turn to lead: the words follow it. */
const SEND_THESE = "Send these words to them as they are, then one short line of your own:";

/**
 * `--tell`: the words that say what you can do in general, what you won't, or yes to one thing, written by code from the person's own command line, lead
 * your reply as they are (rule 78): the loop puts them first in the turn's next message. A turn has one lead: the first stands and other words are refused.
 * The lead is the whole reply: the turn ends there and the result only says so.
 * A host with no turn to lead (a task) gives them back to be sent as they are. A value for an ability the line does not offer is refused before anything
 * is set.
 */
export async function tellWhat(tell: TellValue, call: Call<unknown>): Promise<string> {
  const offered = offeredBy(call);
  if (isAbility(tell) && !abilityOffered(tell, offered)) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: `--tell ${tell}: this line does not offer that.`,
      hint: `Use one of: ${tellValuesOffered(offered).join(", ")}.`,
    });
  }
  const words = tellWords(tell, offered);
  // the guide is read in hosts whose context is no more than a clock (a test's), which have no chat to lead
  const { chat } = call.ctx as Partial<Pick<SyloContext, "chat">>;
  if (chat?.lead === undefined) {
    // the instruction first: a result is cut at its end, and the words are what is sent
    return `${SEND_THESE}\n${words}`;
  }
  await chat.lead(words, call.signal);
  // The turn ends here: the result says so and nothing else, so no word about the words is left to be echoed.
  return LEAD_ENDS_RESULT;
}

/** `--tell` shows what-i-can-do's words, so it takes no other topic; with none it means that topic. */
export function tellOnlyHere(topic: string | undefined): void {
  if (topic !== undefined && topic !== "what-i-can-do") {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "--tell only goes with --topic what-i-can-do.",
      hint: "Run sylo about show --tell limits, or add --topic what-i-can-do.",
    });
  }
}

/** `sylo about show`, as it reads where your Sylo lives on the person's computer when `home` (rule 217). */
function aboutShowOf(home: boolean) {
  return defineCommand(
    {
      namespace: "about",
      action: "show",
      summary: "Tell what this app has, where each part is, and what you can do for the person.",
      description: ABOUT_DESCRIPTION,
      gate: "read",
      flags: [{ name: "topic", type: "string", description: "One topic, such as side-chats or routines.", values: ABOUT_TOPIC_NAMES }, TELL_FLAG],
      output: { maxChars: ABOUT_MAX_CHARS },
      examples: ABOUT_EXAMPLES,
    },
    async (flags, call) => {
      if (flags.tell !== undefined) {
        tellOnlyHere(flags.topic);
        return tellWhat(flags.tell, call);
      }
      return flags.topic === undefined ? aboutIndex(offeredBy(call), home) : aboutTopic(flags.topic, offeredBy(call), home);
    },
  );
}

export const aboutShow = aboutShowOf(false);

/** What the line this call runs on offers, which the command line always tells a handler: a host that didn't would have the list say nothing, so it fails. */
export function offeredBy(call: Call<unknown>): Offered {
  if (call.offered === undefined) {
    throw new Error("sylo about show needs the command line's offer");
  }
  return call.offered;
}

export const ABOUT: Namespace<SyloContext> = defineNamespace({ name: "about", summary: "This app, what you can do." }, [aboutShow]);

/** `sylo about` where your Sylo lives on the person's computer: the same page, whose guide says their Chrome where the cloud's says its own browser. */
export const ABOUT_AT_HOME: Namespace<SyloContext> = defineNamespace({ name: "about", summary: "This app, what you can do." }, [aboutShowOf(true)]);

/** Every instruction about the words `--tell` shows, as the model reads it: what no reply may echo. */
export const TELL_INSTRUCTIONS: readonly string[] = Object.freeze([
  SEND_THESE,
  LEAD_ENDS_RESULT,
  TELL_DESCRIPTION,
  ABOUT_DESCRIPTION,
  ...ABOUT_EXAMPLES.map((example) => example.description),
]);
