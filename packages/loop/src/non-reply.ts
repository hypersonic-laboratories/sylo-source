import { hasStandingCue, isAcknowledgement, isClaim } from "./standing-cue.ts";

/** Whether a whole reply says nothing: it is empty or white space alone. Read by emptiness, never by its words: any other reply is the model's to write and the person's to read. */
export function saysNothing(reply: string): boolean {
  return reply.trim() === "";
}

/**
 * Where `withoutInstructionEcho` reads a message's sentences apart: after a full stop (or ! ? \u2026) and the space after it, after a full stop, question or exclamation mark
 * of Chinese or Japanese (。｡．！？, which take no space), or after a line break.
 */
const ECHO_PARTS = /(?<=[.!?\u2026])\s+|(?<=[\u3002\uFF61\uFF0E\uFF01\uFF1F])\s*|(?<=\n)/u;

/** Whether `withoutInstructionEcho` cuts `part`, one sentence of a message, for what code did (`mode`). */
function cutsEcho(part: string, mode: true | "claims"): boolean {
  return mode === "claims" ? isClaim(part) : isAcknowledgement(part) || hasStandingCue(part);
}

/**
 * `text` without the sentences that confirm standing behaviour, by what code did for this message. `receipt`: code's own line is the only confirmation, so a sentence that is only an
 * acknowledgement or holds a standing cue phrase is cut. `claims`: the person's message asked for an instruction and code kept none, so only a sentence that claims one was kept or dropped
 * (`CLAIM`) is cut. Every other sentence stays.
 */
export function withoutInstructionEcho(text: string, mode: false | true | "claims"): string {
  if (mode === false) {
    return text;
  }
  const parts = text.split(ECHO_PARTS);
  const left = parts.filter((part) => part.trim() === "" || !cutsEcho(part, mode));
  return left.length === parts.length
    ? text
    : left
        // a sentence of Chinese or Japanese is followed by the next with no space, as it was written
        .reduce((joined, part) => (joined === "" ? part : `${joined}${WIDE_END.test(joined) ? "" : " "}${part}`), "")
        .replace(/[ \t]*\n[ \t]*/gu, "\n")
        .trim();
}

/** A sentence that ends with a full stop, question or exclamation mark of Chinese or Japanese. */
const WIDE_END = /[\u3002\uFF61\uFF0E\uFF01\uFF1F]$/u;

/**
 * Reads a message being written for the instruction cut (`withoutInstructionEcho`), a sentence at a time as its words come: it is `held` while every sentence it has finished is
 * one the cut takes, or it has finished none, since it may yet be cut to nothing. A finished sentence the cut keeps is the same sentence in the whole message, so once one is written
 * the message is never cut to nothing and the hold is over. Each call reads only the sentence still being written with what came since, never the whole message again.
 */
export class EchoHold {
  readonly #mode: true | "claims";
  /** The sentence ends (`ECHO_PARTS`), found one after another. */
  readonly #ends = new RegExp(ECHO_PARTS.source, "gu");
  /** The words since the last sentence end: the sentence still being written, in which no end has been found. */
  #open = "";
  #kept: boolean = false;

  constructor(mode: true | "claims") {
    this.#mode = mode;
  }

  /** Takes the next words of the message: whether it may still be cut to nothing. */
  held(more: string): boolean {
    if (this.#kept) {
      return false;
    }
    // `#open` holds no end, so one can only be found where the new words begin (an end's look back reaches the words before them): the search starts there
    this.#ends.lastIndex = this.#open.length;
    this.#open += more;
    let from = 0;
    for (const end of this.#open.matchAll(this.#ends)) {
      const sentence = this.#open.slice(from, end.index);
      from = end.index + end[0].length;
      if (sentence.trim() !== "" && !cutsEcho(sentence, this.#mode)) {
        this.#kept = true;
        this.#open = "";
        return false;
      }
    }
    this.#open = this.#open.slice(from);
    return true;
  }
}

/** Whether a message written so far may yet be cut to nothing by `withoutInstructionEcho` (`EchoHold`, read in one go). */
export function mayEchoToNothing(soFar: string, mode: false | true | "claims"): boolean {
  return mode !== false && new EchoHold(mode).held(soFar);
}
