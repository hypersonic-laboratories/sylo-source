# A purchase with the site's own card is kept and told like an approved one

- **PR:** (this PR)
- **Rules:** 107 and 110 (no rule is renumbered and no new rule number is taken; no action, flag, code or wire changes with this file)

Rule 110's purchase with the site's own card goes with no approval card (changes `lab-no-gates` and `one-loop-default-mode-retired`), and its second step runs at
once. From this change, once that press went or may have gone, the purchase is kept as the client protocol's rule 664 keeps an approved one (with no approval, as
none was given), so rule 107 holds a repeat of it at the same shop, total and currency within the day as it already says it does ("made with the site's own card
(rule 110: pressed, or cut off)"); and the person's journal tells it as an action that went with no card: a `connector.purchase` entry once it went, and, once it
may have gone, the line that your Sylo couldn't tell if it went through. A press that was held (the checkout changed, the person holding the browser) bought
nothing, and keeps and tells nothing. The task's result is the press's, as before.
