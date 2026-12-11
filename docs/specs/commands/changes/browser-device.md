# Their Chrome is never asked about: with several connected and none named, the one a task used last, else the most recent, is used

- **PR:** #2480
- **Rules:** 140 (amended in place; no new rule number, action, flag or code; no wire change and no client protocol minor or capability; deep-gated)

**Rule 140.** A task that names no browser and has none of its own goes to, in this order: the Chrome on the computer the person's message came from (several there: the one chosen in their settings among them, else the next two); the one chosen in their settings while it is connected; the only one connected; the connected Chrome a task worked in or used last (a Chrome some other task works in now counts first, as the one Chrome line serves one browser at a time); the Chrome connected most recently. More than one connected is no refusal and nothing asks the person which: the refusal `More than one of their browsers is connected, and none is the one they chose.` and its hint are gone, and `chromeRefusal` has no `several`. Only none connected is a refusal (`not_connected`). A name that fits two browsers still fails `unavailable` (`More than one of their browsers goes by that name.`), as the model wrote a name that does not tell them apart.

**The listed browsers.** The browsers the settings line and a refusal list are one row for one computer: hosts that say the same `machine` (client protocol, rule 825) are one Chrome, shown once, the connected link, else the one seen last. A Chrome is listed under the id of the grant that paired it, so a Chrome paired again (its older grant still standing) was listed twice, under two labels.

**The settings line** no longer says `(if that answers that it can't tell which, ask them)`. Which Chrome a task chose is told to the client as the `hostId` of its updates (client protocol, rule 766), from its first update: this change makes the pick and that prospect one rule (`#resolve`), so they name the same Chrome; the client words it.

**Caveat.** The listing has nothing but `machine` to join on, so two Chrome profiles on one computer (two extensions, one `machine`) read as one row in the settings line and in refusals.
