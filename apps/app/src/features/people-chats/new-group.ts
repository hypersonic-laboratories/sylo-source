/** What a new group needs before it is made: a name, the person's own name in it, and one to 19 of their contacts (rule 52). Pure: tested without a screen. */
import { MOST_PEOPLE, nameTaken } from "./group-people";

/** The most contacts a new group may start with: the 20 have the person among them. */
export const MOST_PICKED = MOST_PEOPLE - 1;

/** The picks with `account` taken in or out; none more than 19. */
export function toggled(picked: readonly string[], account: string): readonly string[] {
  if (picked.includes(account)) return picked.filter((each) => each !== account);
  return picked.length >= MOST_PICKED ? picked : [...picked, account];
}

/** What the group would be made with, or undefined while something is missing. */
export function groupToMake(facts: {
  readonly name: string;
  readonly me: string;
  readonly picked: readonly string[];
}): { readonly name: string; readonly me: string; readonly invite: readonly string[] } | undefined {
  const name = nameTaken(facts.name);
  const me = nameTaken(facts.me);
  if (name === undefined || me === undefined || facts.picked.length === 0 || facts.picked.length > MOST_PICKED) return undefined;
  return { name, me, invite: facts.picked };
}
