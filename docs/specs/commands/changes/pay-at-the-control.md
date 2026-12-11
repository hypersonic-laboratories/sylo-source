# A payment at a plan, seat or add-on confirm is one approval, then the task presses (lab)

- **PR:** #2806
- **Rules:** 107 and 85 (rules 107, 110 and 85's hand-over words amended in place; no new rule, flag, code or operation, no client protocol minor or capability; deep-gated)

`sylo browser pay` on a confirm with no total label (a plan, seat or add-on) answered "the total couldn't be read for sure" and handed the step to the person.
In a loop mode that pays at the control (`LoopMode.payAtControl`, set in lab; the default mode does not):

- a total the page states in a charge phrase (browser-box spec, rule 115) is a certain total, so the purchase approval of rule 110 shows the site and that amount
  on the device in use, and on approve the box reads the page again and presses (rule 117): one approval, then the press. No new action kind, member of the
  approval or wire frame;
- **no `pay` path hands the browser over or marks the task as asking.** A page that states no charge it can read for sure, a page of a site your Sylo never
  pays at, payments the person stopped, a card store that does not pay on the page and a browser that can't pay are each told to the person in one message, which is the
  task's payment ask (the texts are exactly those of rule 107, step 2). Taking over the browser to pay is nobody's way out of `pay` here;
- after the approval, before the press, the edge reads the checkout again (rule 110): the press goes on only when that read is a certain total of the site's own card
  on the approved merchant, at the approved amount and currency, with nothing unsure. A charge label that appears after the approval and does not agree stops it: one
  message, nothing pressed.

The default mode reads a charge phrase's answer and a read with an `unsure` member as `no_total`, and answers as it always did; the edge refuses the members there
(`BrowserTasks`' `checkout` takes `atControl` from the command, which sets it from the context's `payAtControl`). The press judge is as it was. Deploy the edge first: an
edge that does not know `unsure` reads such an answer as no read, which fails closed.
