# In lab, the note keeper keeps what the model writes, and the last word lists on notes are gone

- **PR:** this change
- **Rules:** none claimed. It changes what lab does where the one writer of a fact refused a note by its wording; no wire change, no client protocol minor or capability

In a mode with no gates (lab), for a turn or task of the person's own, `sylo note add` (and a changed value) keeps what the model writes:

- the writer no longer refuses a note as an ask (`request`), a standing instruction (`standing`), a permission over a payment or a card (`rail`), a note that speaks as or to the person (`voice`), a name or a number the person's words do not hold (`ungrounded_name`, `number`), the person's own name (`name`), a counterfactual or someone's opinion of them (`not_fact`), or a value the notes cannot swap in place (`same_thing`, which is now written beside the old note, never held for a question), and words that read as an order or carry a link are no longer dropped (`instruction`);
- a note of more than one sentence, or one that reads as what the work looked up, is no longer refused by `sylo note add` and `sylo note edit` as not one fact;
- when no sentence of the person's own message shares a word with the note, it rests on the message's first sentence;
- a note that reads as an order, a permission or a link is recalled, put in the brief and the general memory, kept as a core entry and a correction, and stands in a core review's or a first fill's plan, as any other note does.

What still holds: a card, bank or passport number is never kept in a note; a topic the person asked to leave out; the sensitive mark, which only goes up; a note's own shape (one line of at most the store's length, and one line of the person's words as its source); and the person's setting to remember nothing new. A note cannot grant a payment: the confirm is on the person's device.

The default mode is as it was. A turn read from Slack keeps every check.
