# A chooser page that has not drawn its rows is read again, never filled, and the look in the mail says how far it got (lab, staging)

- **PR:** the one that adds this file (deep-gated by reach, sign-in)
- **Rules:** none new. No wire op, no client protocol minor or capability (client minors stay at 1.273).

**The cause.** On a sign-in to Perplexity with Google, the attempt read the provider's chooser page the moment it opened, 72 ms after it began, before the page had drawn its account rows. With no row to pick, the attempt went on to the page's fields and asked the Vault for a Google login, which holds none, so it stopped with nothing picked.

**The fix (flow).** At a provider's account chooser (its address, in lab where the level alone decides the sign-in) with no account row yet and nothing pressed so far, the page is read again, 2 seconds apart, up to 6 reads, logged `step=pick_account why=loading`. A page that never draws a row stops the attempt plainly, logged `stopped why=no_way_in:pick_none`; it is never filled as a sign-in. After a row was pressed, a page with no row is the page's as before.

**The record.** A look for a link or a code that ends with none (`mail_none`) now also says, in whole numbers, `seen` (messages from the site that could hold the link), `refused` (those the model judged not to be the sign-in email) and `links` (the most links one of them held), so a look that read a message and took no link is told from one that read none. No address, subject or text.

**Default mode and production** are unchanged.
