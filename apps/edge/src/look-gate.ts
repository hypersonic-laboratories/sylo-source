// A routine's run: the gate it goes through, and whose work it counts as for pre-approvals.
import type { Started } from "./preapprovals.ts";

/**
 * Who a routine's run is working for as pre-approvals read it (commands spec, rule 159): the person, for a routine they signed; but not a look routine,
 * whose input can be outside content, nor a run that follows a skill (rule 184, item 3).
 */
export function startedBy(look: boolean, skilled: () => boolean): () => Started {
  return () => (look || skilled() ? "outside" : "person");
}
