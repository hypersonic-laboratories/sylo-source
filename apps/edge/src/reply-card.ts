// How a reply's edit card is addressed (the commands spec, rule 72), apart from the desk so a live eval reads the same rule: To and Cc are the people Reply All would
// use for the message answered, as the mail provider's headers on it name them; an address the model added that is on the thread, or that the person named in their own
// words, stays on the line it was put on; any other address, one only a message's text names, is left off and listed. Never an address from a message's text.
import type { Proposal } from "@sylo/cli/context";
import { handleOf, unnamedIn } from "./correspondents.ts";

/** The most people a card holds on its To line, and on its Cc line (client protocol, rule 748). */
export const MAX_CARD_PEOPLE = 20;
/** The most addresses a card frame says it left off (client protocol, rule 748). */
export const MAX_LEFT_OFF = 40;

/** A reply's proposal as its card shows it, and who the card left off; none for a proposal that is not a reply the provider described. */
export function addressedAsReplyAll(proposal: Proposal, words: readonly string[]): { readonly proposal: Proposal; readonly leftOff: string[] } | undefined {
  const all = proposal.kind === "send" ? proposal.replyAll : undefined;
  if (all === undefined || all.to.length === 0) {
    return undefined;
  }
  const listed = (name: string): string[] => {
    const value = proposal.members[name];
    return Array.isArray(value) ? value.filter((each): each is string => typeof each === "string") : [];
  };
  const onThread = new Set([...(proposal.thread ?? []), ...all.to, ...all.cc].map(handleOf));
  const added = [...listed("to"), ...listed("cc")].filter((each) => !onThread.has(handleOf(each)));
  const unnamed = new Set(unnamedIn(added, words).map(handleOf));
  const kept = (name: string): string[] => listed(name).filter((each) => onThread.has(handleOf(each)) || !unnamed.has(handleOf(each)));
  const seen = new Set<string>();
  const line = (people: readonly string[]): string[] =>
    people.filter((each) => {
      const handle = handleOf(each);
      const fresh = !seen.has(handle);
      seen.add(handle);
      return fresh;
    });
  const to = line([...all.to, ...kept("to")]);
  const cc = line([...all.cc, ...kept("cc")]);
  // A line holds at most 20. Who does not fit is on the thread, so it is not "left off" for being named only by a message's text: the person adds the rest on the editor.
  to.splice(MAX_CARD_PEOPLE);
  cc.splice(MAX_CARD_PEOPLE);
  const leftOff = [...new Set(added.filter((each) => unnamed.has(handleOf(each))).map(handleOf))].slice(0, MAX_LEFT_OFF);
  const { cc: _cc, ...rest } = proposal.members;
  return { proposal: { ...proposal, members: { ...rest, to, ...(cc.length === 0 ? {} : { cc }) } }, leftOff };
}
