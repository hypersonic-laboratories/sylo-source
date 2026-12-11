/**
 * The Soul editor's rules, with no screen in them: what a typed text becomes, what Save sends, and what the editor says under the field.
 * The limits are the wire's (client protocol, rule 615): a text of at most `MAX_PERSONALITY_TOKENS` estimated tokens (the measure Sylo's prompt
 * holds it by, so what the person sees is what Sylo reads, in any script), line feeds the only control characters, nothing hidden.
 */
import { HIDDEN, MAX_PERSONALITY, MAX_PERSONALITY_TOKENS } from "@sylo/protocol/client/frames";
import { estimateTokens } from "@sylo/protocol/tokens";

export { MAX_PERSONALITY_TOKENS };

/** From this share of the limit the editor says how full the text is; before it there is nothing to say. */
export const FULL_FROM = 0.7;

/**
 * The text as typed or pasted, made one the wire takes: line feeds for every break, spaces for tabs, nothing hidden. Never trimmed (a space typed at
 * the end stays) and never cut to the limit: a text over it is shown as too long (`soulView`), not silently shortened. Only a runaway paste is bounded,
 * at the frame's own limit in code points.
 */
export function typed(text: string): string {
  const plain = text
    .replace(/\r\n?|\u2028|\u2029/gu, "\n")
    .replace(/\t/g, " ")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the point is to take them out
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/gu, "")
    .replace(new RegExp(HIDDEN.source, "gu"), "");
  const points = [...plain];
  return points.length > MAX_PERSONALITY * 4 ? points.slice(0, MAX_PERSONALITY * 4).join("") : plain;
}

/**
 * What Save sends for `draft`: the text, trimmed; `null` when it is the default (a person on the default stays on it, whatever it later becomes);
 * `undefined` when there is nothing to send (blank).
 */
export function toSend(draft: string, defaultText: string): string | null | undefined {
  const text = draft.trim();
  if (text === "") return undefined;
  return text === defaultText.trim() ? null : text;
}

export type SoulView = {
  /** How full the text is, in percent of what Sylo reads, once it is past `FULL_FROM`; else none. */
  full: number | undefined;
  /** By about how many characters the text is past what Sylo reads, when it is; else none. */
  over: number | undefined;
  /** Save is on: there is something to send, it fits and it is not what is held. */
  canSave: boolean;
  /** Reset to default is on: the draft is not the default. */
  canReset: boolean;
  /** Why Save is off when the field is blank, in words. */
  blank: boolean;
};

/** What the editor shows for `draft` against `held` (what Sylo holds now) and `defaultText`. */
export function soulView(draft: string, held: string, defaultText: string, saving: boolean): SoulView {
  const text = draft.trim();
  const used = estimateTokens(text);
  const share = used / MAX_PERSONALITY_TOKENS;
  const send = toSend(draft, defaultText);
  const changed = text !== held.trim();
  const long = used > MAX_PERSONALITY_TOKENS;
  // The characters to take out, by this text's own average weight: a text of curly quotes or Korean loses fewer than one of plain English.
  const over = long ? Math.max(1, Math.ceil(((used - MAX_PERSONALITY_TOKENS) * [...text].length) / used)) : undefined;
  return {
    full: share >= FULL_FROM && !long ? Math.min(100, Math.floor(share * 100)) : undefined,
    over,
    canSave: !saving && send !== undefined && changed && !long,
    canReset: !saving && text !== defaultText.trim(),
    blank: text === "",
  };
}

/** One block of the card's preview: a paragraph, or one item of a list (`marker` is its number, absent for a bullet). */
export type SoulBlock = { readonly kind: "p"; readonly text: string } | { readonly kind: "li"; readonly text: string; readonly marker?: string };

/**
 * The blocks the card shows of a text: one per non-blank line of it, a list dash (or a number) made an item of a list with its own marker so a long
 * item wraps under its words and not under its bullet, at most `shown` of them, and how many more the editor has. A line is never cut short.
 */
export function previewOf(text: string, shown = 9): { readonly blocks: readonly SoulBlock[]; readonly more: number } {
  const blocks = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line): SoulBlock => {
      const dash = /^[-*•] +(.*)$/.exec(line);
      if (dash) return { kind: "li", text: dash[1]?.trim() ?? "" };
      const number = /^(\d{1,2})[.)] +(.*)$/.exec(line);
      if (number) return { kind: "li", marker: `${number[1]}.`, text: number[2]?.trim() ?? "" };
      return { kind: "p", text: line };
    });
  return { blocks: blocks.slice(0, shown), more: Math.max(0, blocks.length - shown) };
}
