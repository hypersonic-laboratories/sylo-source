# The account at a provider's chooser is always Sylo's pick, by a longer order (lab, staging)

- **PR:** the one that adds this file (deep-gated by reach, sign-in)
- **Rules:** none new. No wire op, no client protocol minor or capability (client minors stay at 1.273). Builds on "Lab: no gates", which opens a provider's pages to presses.

**The cause.** With the provider's page open to presses, nothing stopped the task pressing a row of an account chooser itself, on a page read with the person's details wiped from it, and so possibly picking the wrong account. The flow's own pick knew only the account their words name, their primary own email, and a lone row.

**Routing, not a gate (command line).** Lab, at a provider's page where the level alone decides the sign-in: a `click`, `select` or `press` on a node that is an account row of the chooser (a link, button, list item, option, menu item or row whose name holds an address; one definition, `accountRowAddress`, shared with the flow) does not reach the page. The command runs `sylo browser signin` for it and the task is given that answer, in a single command and in a step of `sylo browser act`. A control with no address in its name ("Use another account") and every other page are the page's as before. Typing at a provider's field is refused as it was. Residual: a press by point (`click_at`) is not mapped to a row.

**The pick, in order (flow).** The account their words name (`--as`; one not listed is never swapped); the account that last signed in to this site through a chooser; their primary own email when listed; the only listed row that is one of their Personal Info emails; the only row. Two or more rows and none picked: the attempt ends with one line naming the rows by handle, and the task asks the person one plain question, then runs `sylo browser signin --as`. Logged `step=pick_account why=<named|before|own|only_own|only|ambiguous>`.

**What is remembered.** For the site the chooser returns to (its `redirect_uri`, by registrable domain), the number of the Personal Info email that was picked (`@email.n`), kept in the object's storage for the 64 newest sites. Never an address. It is set when the sign-in is back at the site or signed in, not for a pick that led elsewhere.

**Default mode and production** are unchanged: the routing needs lab and the level that signs in by itself, and the pick runs only there.
