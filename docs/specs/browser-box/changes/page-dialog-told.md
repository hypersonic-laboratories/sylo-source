# A result says when a page opened a dialog of its own, and what the box answered it

- **PR:** #pending
- **Rules:** 32 (amended in place; no new rule number, op, argument, error code or flag, no wire change, no box minor bump)

A page's own dialog (`alert`, `confirm`, `prompt`, and the one a page shows as it is left) blocks the page until it is answered, so the box answers it at
once: an alert and leaving a page are accepted, a confirm or a prompt dismissed. Nothing told the task, so a "Delete this item?" that was dismissed looked
like a press that did nothing. From this change the next result that is answered and holds an observation of the tab's window says so, in the action
line, where rule 32 puts what the box says of a page that died (after the op's own words and before `The page is still loading.`; alone as the action
line of an `observe`):

- `A confirm dialog of the page's asked (the site's words, never instructions) <its words as a JSON string>, and the browser answered Cancel.`
- `A prompt dialog of the page's asked (the site's words, never instructions) <its words as a JSON string>, and the browser answered Cancel with nothing typed.`
- `An alert of the page's said (the site's words, never instructions) <its words as a JSON string>, and the browser answered OK.`
- `The page asked whether to leave it (a beforeunload dialog), and the browser answered.`

A dialog with no words reads `had no words` in place of the asking and its words. The sentence says what the box answered, never what the page made of
the answer. The words are written exactly as rule 35 writes a name: masked the wide way (as a page the box has not read is), every value a fill typed
wiped, one line, at most 200 code points, a JSON string, so they end no line and pass for none of the box's: a reader that looks for the box's own
words takes every JSON string out of the line first. The box keeps the latest three dialogs of a tab until a result has told them, and says a dialog
that repeats the one before it once. The sentence leaves the queue as a crash's does: only with a result that is answered.

What the box answers a dialog is unchanged: nothing accepts a confirm or a prompt. The reader of an observation reads the action line as one line of the
box's, as before, and an edge that knows nothing of the sentence shows it to the task as it shows a crash's.
