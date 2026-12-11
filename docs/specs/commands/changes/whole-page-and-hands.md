# `sylo browser` reads all of a page and acts on it as a person's hands do

- **PR:** #pending
- **Rules:** 250 to 254 new; 83, 84 and 85 amended in place; no client protocol minor or capability; a browser-box minor (42, change `whole-page-and-hands` of the browser-box spec, its rules 199 to 203)

The new flags and actions are in a browser task's catalogue in every loop mode, with their pages in `sylo help`. None of them adds a gate, a hold or
an ask of its own: a look gates nothing, and what acts is judged as rule 85 judges the press it is. A browser of an earlier minor (a Chrome of theirs
that has not updated) is never sent any of them: the answer is `unavailable`, `This browser can't do that yet.`, with a hint naming the commands
every browser has. A browser that speaks the minor and does not run an op (their Chrome lists its own ops) answers the same words.

250. **Reading all of a page.** `sylo browser observe` takes four more flags (the browser-box spec, rule 199), none of them hidden:
     - `--outline`: only the page's headings, landmarks, dialogs and forms, each with a ref.
     - `--ref <ref>`: only that part of the page, with every text in it whole: the section under a heading, or any other element's own subtree. The
       ref is one a look or the outline listed (rule 84), and the call names its role and name, so a part the page changed since is `page_changed`.
     - `--from <n>` (1 to 100000): go on after `n` lines, with any of the other flags.
     - `--links`: each link's address after its name, `http` and `https` alone, masked as an address is.

     At most one of `--ref` and `--outline` (and of lab's `--section`): `invalid_flag_value` otherwise. A look with `--ref`, `--from` or `--outline`
     is narrowed as one with `--find` is (rule 84): its refs are remembered, and it is not the page the task is taken to be on, so it starts no check,
     no judging and no move to another browser. A ref of a heading, a landmark, a dialog or a form names a part to read: `click`, `type`, `select`,
     `press` and `scroll` refuse it as `invalid_flag_value` before anything reaches the browser. Rule 84's line about a page that did not fit names
     `--from <n>`, where `<n>` is the look's own `--from` plus the lines it showed. Default mode and lab: the same.

251. **Acting as a person's hands do.** New actions and flags of `sylo browser` (the browser-box spec, rule 200), all `write`, none hidden:
     - `click --ref <ref> --double` and `click --ref <ref> --right`: a double click and a right click, with `--ref` alone and never both
       (`invalid_flag_value`). A right click is the press a click on that node is: on a node of rule 85's press roles it is judged before it
       goes, exactly as `click --ref` is, and held, sent to `pay` or let go by the same verdicts. A double click is two presses, and a
       judgement is of one, as rule 85 says of `--times`: on a node of rule 85's press roles it is refused before anything is judged or sent,
       `invalid_flag_value`, `A double click presses that control twice, and a press goes once at a time. Nothing was clicked.` On any other
       node (a row, a cell, an option, a tab, a text field) it is the gesture a double click is, and presses as a click does there.
     - `hover --ref <ref>`: the pointer over the node, nothing pressed, nothing judged. On a page only the person acts on it is refused as a click
       is (rule 85's identity pages).
     - `forward`: forward one page in the tab's history; `not_found`, `This tab has no page to go forward to.`, when there is none.
     - `reload`: the page loaded again. Nothing is judged, because the browser refuses to send a form again by itself: for a page that came from a
       form the answer is `invalid_flag_value`, `This page came from a form, so loading it again would send the form again. Nothing was loaded.`,
       with a hint naming `--resend` and `sylo browser open`. The browser refuses every reload of such a page, the first and each one
       after, however the page was loaded again in between. `reload --resend` is the press Enter in that form is (rule 85): the handler has
       it judged first, with the page's buttons and links and its filled fields before the judge as for Enter, and it goes, is held, or is sent
       to `pay` by the same verdicts, and a judge that can't answer holds it.
     - `type --text` with line breaks: each kind of line break is made one line feed, and the call says `multiline`. The browser inserts the text
       into a text area or an editable region without a key, so nothing is sent; a field of one line answers `invalid_flag_value`, `That field
       takes one line, so text with line breaks can't go in it. Nothing was typed.` The sign-in typing boundary, the one-time code rule and the
       check of private details a text carries are those of every `type`.

     Default mode: no gate here is weaker than today's for the same effect. A right click is judged as the click it is, and a double click never presses a control that acts; a form sent again
     is judged as the Enter that sends it; a hover, a step forward and a reload that sends nothing commit nothing, as `back` and `scroll` do not.
     Lab: each press is judged, held or let go exactly as lab does a click, with no hold or ask of its own.

252. **Waiting on a condition.** `sylo browser wait` takes `--gone <words>` (stop once the page no longer shows them) and `--ref <ref> --until
     enabled|gone|visible` (stop once that element can be used, shows, or is no longer on the page), beside `--text` (the browser-box spec, rule
     201). At most one of `--text`, `--gone` and `--ref`, and `--until` exactly with `--ref`: `invalid_flag_value` otherwise. The element is named
     to the browser by the role and name the task last read for it (rule 84); a ref the task never read is told as rule 84 tells one. `--seconds`
     is the bound it always was (1 to 30, default 5). The action is `read`: it acts on nothing, nothing is judged, and its answer is the page as
     it is then, which the task takes for its page as after any `wait`. Default mode and lab: the same.

253. **Answering a page's own confirm or prompt.** `sylo browser click --ref <ref>` takes `--dialog accept|dismiss` (the browser-box spec, rule 202);
     with a point, or another value, `invalid_flag_value`. The browser still answers every dialog at once. Without `--dialog`, and with `dismiss`, it
     answers Cancel as it always did. With `accept` it answers OK to one confirm or prompt: the question, by its kind and exact words, that this same
     element's click on this same page was answered Cancel for before. So the way to an OK is two clicks: the first is answered Cancel and its result
     says what the page asked; the second, the same click with `--dialog accept`, answers OK, and its result says `and the browser answered OK, as the
     call asked.` A prompt is answered with the text it came with.

     **The gate.** A click that says `accept` is a press whatever the node's role, and it is judged by **what it says OK to**, not by the control
     that opened the dialog: a button named Save may ask `Send $2,000 to J. Doe?`. The command line keeps the question the browser told when this
     element's click was last answered Cancel (read from the browser's own sentence, with every quoted text of the line taken out first, so a
     page's words that copy the sentence are not it). The handler has the accept judged before the call (rule 85) as a press of a `button` whose
     name is the question's words, with the name of the control clicked first among the page's words around it, and with the question's words
     counted in whether the page shows money; so it is never judged less strictly than a press of a control with those words as its name. It
     goes, is held for the person (the same card or question a held click gets, `NOT_ASKED` or `HELD_PRESS`), or is sent to `pay`, by the same
     verdicts; a judge that can't answer holds it, and the judge's own rule for what it can't place ("when unsure, yes") is what makes an
     unclear question consequential in the default mode. The call then names the question (`asked`), and the browser says OK to that question
     alone. With no question kept for that element (a first click, another element's question, one with no words, one already answered OK),
     the accept is refused before anything is judged or sent: `invalid_flag_value`, `There is no question of that element's to answer OK to.
     Nothing was clicked.` In lab it is judged, held or let go exactly as lab does a click, with no hold or ask of its own. The judge's
     instruction and its code are not changed: the question reaches it as the name of the control it judges.

     Rule 84's line after a dialog answered Cancel is, after a click by ref: `The browser answered Cancel, so nothing was confirmed. If OK is what
     they asked for, run the same click again with --dialog accept: it answers OK only to this same question from this same element on this page,
     once.`; and after any other command: `The browser answers Cancel to a page's own confirm or prompt. Only sylo browser click --ref with --dialog
     accept can answer OK, and only to a question that same click was answered Cancel for: do it with a click on the page, or tell them what is
     left.` A result whose line says the browser answered OK carries neither.

254. **A picture the model can read.** `sylo browser look` asks the browser for its picture in parts (the browser-box spec, rule 203), takes the
     parts in order with the browser's own `look_part`, puts them together, and attaches the picture to its answer only when the bytes are exactly
     as many as the browser said and are a JPEG of the size it said; anything else is `unavailable`, `The browser couldn't show the page just now.`
     The picture may so be up to 150000 bytes where it was 14000, enough to read a page's words in it. Its words, its pixels and how points in it
     are turned into the page's are rule 83's. A browser that has no parts yet (an earlier minor) is asked again for the picture it has always
     given, and the task is told nothing of it.
     - `look --ref <ref>`: a picture of that element alone, the ref one a look or the outline listed (rule 84), named to the browser by its role and
       name; with none of `--x`, `--y`, `--width`, `--height` (`invalid_flag_value`). The answer starts `A picture of element <ref>`. An element
       with no part in view is `invalid_flag_value`, `That element has no part in view, so there is nothing to picture.`, with a hint naming
       `sylo browser scroll --ref`: a look does not scroll. A browser of an earlier minor answers `unavailable`.
     - What is never shown is unchanged, for every picture: a page with a password, card or code field is `not_allowed` and not pictured; any
       other field that holds something, and any card number, code or token the page shows as text, is blacked out (rule 83).
     - The small picture the lab shows by itself after an action (`autoLook`) is asked without parts and stays what it was.

     **What the model keeps of pictures.** A picture taken in parts weighs 40,000 characters in the trim of a browser task's pages and pictures
     (`HEAVY_WHOLE_CHARS`, 100,000), where a small one weighs 6,000 as before: a task reads its latest two full-size pictures whole, and a third
     leaves only the newest, each one cut being left out with rule 83's line. Two is what lets a task read a page beside a part of it, or a page
     before and after an action; it is also what a checkpoint holds (two pictures of 150000 bytes are 400,000 characters of base64), and each
     picture kept is sent again with every later call of the task. The action is `read` and gates nothing. Default mode and lab: the same.
