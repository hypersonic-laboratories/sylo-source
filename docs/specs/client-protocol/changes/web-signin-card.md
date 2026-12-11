# The key page's own sign-in card

- **PR:** #2753
- **Rules:** 592 and 593 amended in place; backend API rule 147 amended in place; no new capability, no new minor, no wire change (the client minors stop at 1.273)
- **Deep-gated:** yes

A web device's key page can answer a sign-in request on its own page, with no phone.
It places a paired Chrome's `signed` and `grant` request by crypto objects rule 206, with its own chain and clock and no cancel records, and seals only to the key that check returns; a plain `key` after a signed one in a run is still refused.
The person's trusted click on a saved login in the page's own card, seen unobscured for 500 milliseconds (or asked from the page's own top-level window), is the tap.
The first pick of a login in a run is checked with the passkey's user verification, and the approval stays in memory for 60 minutes, per run and login, and goes at lock.
At `transcendence` with `actsFirst` the page answers by itself and draws no card.
The app asks with the postMessage op `signin` (member `run`) and gets one code back: `ok`, `locked`, `none`, `level` or `cancelled`.
