# A confirm that states what it charges in a charge phrase is read from it

- **PR:** #2806
- **Rules:** 112, 115, 116 (amended in place; steps 4 and 5 of rule 116 and the charge labels of rule 115 are new; no new rule number, op or `hello.minor` change; deep-gated)

`read_total` and `checkout_read` read a page with a total label, or whose paying control's name holds an amount, as before. A page with neither (a plan, seat
or add-on confirm) was `no_total`, so a payment there was the person's to make. The amount such a page charges is computed by the site and usually is not written
beside the button, so nothing is read from the button's neighbourhood. Only the page's own statement of the charge is: rule 115 gains charge labels (`you'll be
charged`, `due now`, `payment due`, `pay today`, `charged today`, `today's charge` and three Spanish phrases), each read in one of two strict shapes (the phrase,
one money text and at most `today` or `now`; or the phrase alone and then one money text and nothing else). In both shapes the node right after the amount, at any
depth, is no text, link or heading node (so a unit one level deeper than the amount, as text, as a link or as a heading, and a count in the next text are unreadable). A charge label of any other
shape (a unit such as `/ user`, a period, a count, a second number, small print after the amount) is unreadable.

- **A total a charge phrase states** (step 4) counts only when the old rule left `no_total`. It says `"from": "charge"` (the new optional member of a certain
  `checkout_read`, and of `read_total`'s answer), so a reader that does not take it can treat it as `no_total`.
- **A read beside a charge label that does not agree with it** (step 5) stands as it was but says `"unsure": "charge"` (a second optional member, never with `from`): a
  page that reads `Pay $8.00` beside `You'll be charged $8.00 / user` is a button holding an amount that its own charge label says is not all of it. A reader that takes
  the charge labels treats it as `no_total`; any other reader reads the total it always did.

The edge takes each only for `sylo browser pay` in a loop mode that pays at the control (`LoopMode.payAtControl`, lab): `from` for the site's own card (a card typed from
the person's store never takes it) and `unsure` as `no_total`. Everywhere else each is read as the default read it always was, as `no_total`, or, for `unsure`, dropped. The
box's press is unchanged (rule 117): it reads the page again just before it presses, at the control the pending checkout names, and holds at any change of the amount or the
currency. In lab the edge also reads the checkout again after the approval, before the press (the commands spec, rule 110), and presses only when that read is the approved one
with nothing unsure, so a charge label that appears after the approval stops the press.

The cloud box and the extension run the same code. An edge that does not know `from` or `unsure` reads such an answer as no read at all, which `pay` treats as
no total and fails closed, so the edge ships first. A box or an extension that predates this change never says them.
