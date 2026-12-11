// The words of an approved action that went through, as the outcome desk reads them: made from the action object the person approved and from
// fixed words, never from a model's prose, and holding at most what the card showed (who a message went to and its subject, never its body;
// what was paid and to whom; what was removed or shared and with whom), as the journal's entry for it does.
import type { ApprovedAction } from "@sylo/cli/approval";
import { actionWords, connectorDraft, transcendedDraft } from "./journal-actions.ts";

const LABELS = { to: "To", what: "What", when: "When", merchant: "Shop", amount: "Amount", who: "With" } as const;

/**
 * An approved action that went through, as the outcome desk reads it: the kind phrase (`sending an email to a@b.c`) as the item's title, and the
 * words of its result from the values the card showed alone (`To: a@b.c. What: Lunch on Friday.`). A quote is found in the result only, never the
 * title, and the result holds no fixed phrase of ours that an invented sentence could borrow as its quote. An action with no value to show has none.
 */
export function actionOutcome(
  action: ApprovedAction,
  zone: string | undefined,
  transcended = false,
): { readonly title: string; readonly text: string } | undefined {
  // An app's tool has an entry only when it went out at Transcendence with no card (the journal's rule 316).
  const draft = transcended
    ? transcendedDraft({ origin: "turn", id: "x", thread: undefined }, action, zone)
    : connectorDraft({ cardId: "x", thread: undefined }, action, zone);
  const params = draft?.p ?? {};
  const details = (Object.keys(LABELS) as (keyof typeof LABELS)[]).flatMap((key) => {
    const value = params[key];
    return typeof value === "string" && value.trim() !== "" ? [`${LABELS[key]}: ${value.trim()}.`] : [];
  });
  return details.length === 0 ? undefined : { title: actionWords(action), text: details.join(" ") };
}
