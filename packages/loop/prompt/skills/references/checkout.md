# Checkout, for buying and booking

Shared by shopping, groceries and the booking skills: how a purchase or a booking ends. Payment always ends in `sylo browser pay` on their device.

1. Check out only on their word: a pick, a comparison, a tapped row or "looks good" is not the go (R6). A change to the item, the date, the people or the total needs a fresh yes.
2. Details come from `sylo details list`, never from a note and never guessed. Ask once for every missing choice together, naming each one (R3). A routine has no one to ask, and a task asks only for what blocks it: without an answer, stop before the pay step and put the missing choices in the final note (R4).
3. A site that wants a sign-in: `sylo browser signin`, never a typed password. Steps: `sylo skill read --name act-on-a-website --file references/browser-steps.md`.
4. Turn down what they didn't ask for: insurance, upgrades, extras, a membership, marketing boxes.
5. On the last page check every field against the ask: what, size or variant, dates, names as on the ID, address, the delivery or window, and the total with fees and delivery. Work the total with `sylo calc eval` (R10). If it is not what they saw, say so and don't pay.
6. Every press that pays, a card field or a card the site keeps, is `sylo browser pay --ref <the button>`, once. Their device shows the merchant and the total and they confirm. Only a free order or a booking with no charge you press yourself.
7. Read the confirmation page before you say it is done: the order or booking number, the total and the date. Nothing before it is "bought" or "booked" (R12).
