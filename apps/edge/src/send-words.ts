// The person's own words for a piece of work, as the judges that read them see them (the commands spec rule 72): which of what was said counts. Apart
// from the Durable Object so each source can be tested: a turn's words are read by the object, a task's and a routine's are shaped here.
import type { OfferedKind } from "@sylo/loop/own-words";
import type { Heard } from "@sylo/loop/store";
import type { PlaceExchange } from "./chosen-place.ts";

/** The most characters of the person's words a judge reads, the newest kept when cut. */
const MAX_SAID = 3_000;
/** The most characters of Sylo's own words it reads, the newest kept when cut. */
const MAX_ANSWERED = 1_000;
/** The most characters of the person's earlier words in the chat it reads, the newest kept when cut: enough for the message a "send it" points back at. */
const MAX_EARLIER = 1_000;

/** What the person said to a piece of work, and what of Sylo's they answered. */
export interface SendWords {
  /** The person's own messages to this work (typed, dictated, or an option they chose), oldest first. */
  readonly said: readonly string[];
  /** Sylo's words that they answered, oldest first: the message just before theirs, or a question a task put to them. */
  readonly answered: readonly string[];
  /** The person's own messages a little earlier in the same chat, oldest first: read only for what a "send it" points back at, never as an ask of their own. None for a task and a routine. */
  readonly earlier?: readonly string[];
  /** The offer record the person's newest message answered with a yes and a change (`asksFor`); never read from Sylo's words. */
  readonly offered?: OfferedKind;
}

/** The last `limit` characters of some text. */
function newest(text: string, limit: number): string {
  return Array.from(text.trim()).slice(-limit).join("");
}

/** What a judge reads: the person's words, then Sylo's they answered, each quoted as JSON. Undefined when there are no words of the person's to read. */
export function sendJudgeText(words: SendWords): string | undefined {
  const said = words.said.map((each) => each.trim()).filter((each) => each !== "");
  if (said.length === 0) {
    return undefined;
  }
  const answered = words.answered.map((each) => each.trim()).filter((each) => each !== "");
  const earlier = (words.earlier ?? []).map((each) => each.trim()).filter((each) => each !== "");
  return [
    ...(earlier.length === 0
      ? []
      : [
          'The person\'s earlier words in this chat, oldest first (only what a later "it" points at):',
          JSON.stringify(newest(earlier.join("\n"), MAX_EARLIER)),
          "",
        ]),
    "The person's own words, oldest first:",
    JSON.stringify(newest(said.join("\n"), MAX_SAID)),
    "",
    "Sylo's words they were answering:",
    answered.length === 0 ? "(none)" : JSON.stringify(newest(answered.join("\n"), MAX_ANSWERED)),
  ].join("\n");
}

/** What the person typed or dictated of `heard`: an imported message (another assistant's words) is not theirs. */
const own = (heard: readonly Heard[]): string[] => heard.filter((each) => each.origin !== "imported").map((each) => each.text);

/**
 * A task's words: the messages that started or steered it, and its questions with the answers they gave. Never the brief the model wrote, a command's result or an
 * email's text. After an outside read (`outside`), the label of an option they tapped is words the task wrote (as with a turn's tap on an outside offer), so such an
 * answer is not theirs to count, nor its question.
 */
export function taskSendWords(heard: readonly Heard[], exchanges: readonly PlaceExchange[], seen: readonly string[], outside: boolean): SendWords {
  const counted = exchanges.filter((each) => !(outside && each.viaOption));
  return {
    said: [...own(heard), ...counted.map((each) => each.answer)],
    answered: [...seen, ...counted.map((each) => each.question)],
  };
}

/** A routine's run: the words they signed. None for a routine that can only look, one that is gone, or one whose words are not known. */
export function routineSendWords(
  kept: { readonly look: boolean } | undefined,
  signed: { readonly title: string; readonly instructions: string } | undefined,
): SendWords | undefined {
  if (kept === undefined || kept.look || signed === undefined) {
    return undefined;
  }
  return { said: [signed.title, signed.instructions], answered: [] };
}

/** How many of the person's earlier messages in the chat a turn's words carry: enough for the ask a "send it" points back at (a test send), and no more. */
export const EARLIER_SEND_WORDS = 3;

/**
 * A turn's words: what they typed or dictated that it answers, with the one message of Sylo's they answered (not the messages they quoted), and their own few
 * messages just before (`earlier`), which the judge reads only for what a "send it" points at: a test send asked for there is never made a real one here.
 */
export function turnSendWords(said: {
  readonly heard?: readonly Heard[] | undefined;
  readonly context: readonly string[];
  readonly quoted?: readonly string[] | undefined;
  readonly heardEarlier?: readonly Heard[] | undefined;
}): SendWords {
  const earlier = own(said.heardEarlier ?? []).slice(-EARLIER_SEND_WORDS);
  return {
    said: own(said.heard ?? []),
    answered: said.context.filter((each) => !(said.quoted ?? []).includes(each)),
    ...(earlier.length === 0 ? {} : { earlier }),
  };
}
