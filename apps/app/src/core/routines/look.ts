// What the device checks before it signs a routine without asking the person (crypto objects spec, rules 32 and 67; client protocol, rule 988): the card's own
// shape, never the server's word for it. A routine that can only look has no allowance, no skill and no scope past these four.
/** The scopes a routine that only looks may read with. */
export const LOOK_SCOPES: readonly string[] = ["connectors", "conversation", "core", "profile"];

/** Whether the ask reads as a routine that can only look: no allowances, no skills, and every scope among `LOOK_SCOPES`. */
export function isLookShaped(card: {
  readonly allow?: string | undefined;
  readonly skills?: readonly unknown[] | undefined;
  readonly scopes: readonly string[];
}): boolean {
  return card.allow === undefined && (card.skills === undefined || card.skills.length === 0) && card.scopes.every((scope) => LOOK_SCOPES.includes(scope));
}
