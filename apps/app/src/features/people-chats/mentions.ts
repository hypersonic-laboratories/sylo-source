/**
 * Mentions in a group (the chats spec, rule 50): typing "@" offers the members, a pick writes "@Kim " into the box, and the message names whom it mentions by
 * account, for each pick whose "@Kim" is still in the words when it is sent. A message's mentions are highlighted where its words name them. Pure: tested
 * without a screen.
 */

/** A member picked while typing: who, and the words written for them after "@". */
export interface Picked {
  readonly account: string;
  readonly token: string;
}

/** What is typed after an "@" at the end of the words, which the picker filters by; undefined where the words don't end in one. */
export function mentionQuery(words: string): string | undefined {
  const typed = /(?:^|\s)@([^\s@]{0,32})$/u.exec(words);
  return typed?.[1];
}

/** The words with the "@…" they end in turned into the picked member's "@Kim ". */
export function withMention(words: string, token: string): string {
  return words.replace(/@([^\s@]{0,32})$/u, `@${token} `);
}

/** Whether `words` hold "@token" as a whole: nothing of a word goes on right after it. */
function holds(words: string, token: string): boolean {
  const at = `@${token}`;
  let from = words.indexOf(at);
  while (from >= 0) {
    const after = words.slice(from + at.length, from + at.length + 1);
    if (after === "" || !/[\p{L}\p{N}_]/u.test(after)) return true;
    from = words.indexOf(at, from + 1);
  }
  return false;
}

/** The accounts a message mentions: each pick whose "@token" it still holds, once each, in the order they were picked. */
export function mentionsIn(words: string, picked: readonly Picked[]): readonly string[] {
  return [...new Set(picked.filter((each) => holds(words, each.token)).map((each) => each.account))];
}

/** Members the picker offers for what was typed after "@": those any of whose names' words begin with it. */
export function pickable<T extends { readonly name: string | undefined }>(members: readonly T[], query: string): readonly T[] {
  const looked = plain(query);
  if (looked === "") return members;
  return members.filter((member) =>
    plain(member.name ?? "")
      .split(/\s+/u)
      .some((word) => word.startsWith(looked)),
  );
}

/** Words as the picker compares them: no case, no accents. */
const plain = (words: string): string => words.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();

/** A run of a message's words: a mention, highlighted, or the words between. */
export interface MentionSpan {
  readonly text: string;
  readonly isMention: boolean;
}

/**
 * A message's words cut where they name a mention. `names` are what the members it mentions may be called after "@" (the sender wrote the name they know
 * them by, which may not be the person's): the longest that fits is taken. With mentions and no name that fits, an "@" and the word after it is.
 */
export function mentionSpans(words: string, names: readonly string[], hasMentions: boolean): readonly MentionSpan[] {
  if (!hasMentions || !words.includes("@")) return [{ text: words, isMention: false }];
  const known = [...new Set(names.map((name) => name.trim()).filter((name) => name !== ""))].toSorted((a, b) => b.length - a.length);
  const spans: MentionSpan[] = [];
  let plainFrom = 0;
  let at = words.indexOf("@");
  while (at >= 0) {
    const startsWord = at === 0 || /\s/u.test(words.charAt(at - 1));
    const rest = words.slice(at + 1);
    const name = startsWord ? known.find((each) => rest.startsWith(each) && !/[\p{L}\p{N}_]/u.test(rest.charAt(each.length))) : undefined;
    const word = startsWord && name === undefined ? /^[\p{L}\p{N}_]+/u.exec(rest)?.[0] : undefined;
    const taken = name ?? word;
    if (taken === undefined) {
      at = words.indexOf("@", at + 1);
      continue;
    }
    if (at > plainFrom) spans.push({ text: words.slice(plainFrom, at), isMention: false });
    spans.push({ text: `@${taken}`, isMention: true });
    plainFrom = at + 1 + taken.length;
    at = words.indexOf("@", plainFrom);
  }
  if (plainFrom < words.length) spans.push({ text: words.slice(plainFrom), isMention: false });
  return spans;
}
