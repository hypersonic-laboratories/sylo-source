// The mark a note the person corrected themselves carries (by `you`, `changed`), in a search's and a list's rows (`sylo note search`, `sylo note list`) and in
// recall's lines (`@sylo/loop/recall`), and what it means, said once under the rows or in the block's marks. One module, so both say the same words. Pure: no
// clock, no store; each reader writes the day as it writes its other days.

/**
 * What a row or line starts with when the person corrected the note's words themselves, with the day they did: `(they corrected this on 10 Dec) `. Without it a
 * search showed a note they had just corrected beside the chat with the old value, and the reply asked which was right or went with the chat (md-edit-correct,
 * Dec 10). The day lets a fact they said after it update it. Words they typed and never changed carry no mark: a note typed months ago must not outrank a newer
 * fact said in chat. A note that has ended never carries it.
 */
export function correctedMark(day: string): string {
  return `(they corrected this on ${day}) `;
}

/**
 * Said once, under the rows or in a recall block's marks, only when a marked note is shown, so what the mark means costs one line, not one per note. The answer
 * line (`@sylo/loop/recall` `LAB_ANSWER_LINE`) names no mark: a sentence there cost BEAM's contradiction questions about 10 points though no BEAM note carries it.
 */
export const CORRECTED_LINE =
  "(they corrected this on <day>) marks a note the person fixed that day: it holds over anything said or noted before then, so answer with it alone, without asking which is right or naming the old value unless they ask what it was before. What they said after that day can update it.";
