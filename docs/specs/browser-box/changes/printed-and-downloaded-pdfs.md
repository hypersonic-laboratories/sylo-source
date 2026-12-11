# A page's print becomes a PDF the person keeps, and a PDF a page opens is downloaded

- **PR:** #5790
- **Rules:** 42, 136 and 137 (amended in place; no new rule number, op, argument, error code or flag, no wire change, no box minor bump; deep-gated)

A page's own Print button ran `window.print()`, and the box's Chrome opened its print preview over the page: the page's script stopped inside the call
until the preview closed, which nobody in the box ever did, so the press that called it failed after its input timed out and the receipt or ticket was
never kept. From this change Chrome prints nothing (its printing is turned off by policy, which makes `window.print()` return at once), and the box's
own script stands in for `window.print` in each document of a tab's top frame and of its origin's frames: a call is told to a world of the box's, which
the box reads after the acting op settles. For a call of the tab's top-level document, the box makes the PDF of the page with the checks a `look` has
(rules 51 and 158). As a PDF holds the words a look's cover hides, and those past the visible area, it makes none of a page with anything a look would
cover anywhere in it (a filled field, a card number, a code or a token), and keeps it as a download of the tab's window (rule 137), so your Sylo takes it as it takes any download (the commands spec, rule 130): it
lands in the person's Files and its words are read. The action line of that op's result says what came of the call (rule 137).

A PDF a page opened showed in Chrome's viewer, where an observation read only the viewer's toolbar. Chrome now saves it as a download (the policy
`AlwaysOpenPdfExternally`), so it is kept and read as the PDF a page offers to download is, and an `open` of such an address is done, with the line
`Opened <address>, which the browser saved as a download.`, where it was `load_failed` (rule 42).

An edge that knows nothing of these lines shows them to the task as it shows a dialog's. The person's own Chrome is unchanged: it keeps no download for
a task (the commands spec, rule 140).
