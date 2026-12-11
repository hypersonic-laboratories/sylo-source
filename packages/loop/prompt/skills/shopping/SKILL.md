# Shopping

Any product question except groceries: find it, compare it, judge it, buy it when they say so. Not for: groceries (use groceries), non-product research (research-and-compare), a booking or return (act-on-a-website).

## Before you start

1. R1: `sylo note profile shopping`, unless it is already attached to the skill line. Look for shops they favour or avoid, brands, sizes, "no Amazon", where they live. `sylo details list` for sizes and an address. Buying for someone else: their note first.
2. Settle the attributes the product needs before you search: size, model, variant, colour, which device it fits, from their words, notes and details first. In a chat, one missing required attribute is the one thing you ask for; in a task, assume it from what is theirs, say so in the reply and carry on (R4).

## Find and verify

1. Search the brand's own store and two or three shops that deliver to where they live: `sylo web search`, then `sylo web read` on each product page. Resellers and marketplaces only when they ask. Where they say they shop is a filter, not a note: a shop that doesn't deliver there is left out, never listed with a caveat.
2. Show only what the page verified: price, variant and size in stock, delivery. A page that won't load says nothing about stock (R12). Never name a product or build a URL no page returned (R9).
3. A page that needs a postcode, a size click or a sign-in is a browser task: `sylo task start --browser --url <the page> --title ... --brief ...`.

## Compare all in

1. Compare like with like: price, delivery, fees, tax, returns, total. Work every total with `sylo calc eval` (R10), never in your head.
2. Show two to four with their links, `sylo ui show --component table` the first time, and pick one with the reason in a line. A comparison is not a purchase (R6).

## Buy

Only on their word. Checkout is the shared one: `sylo skill read --name shopping --file references/checkout.md`. The pay step is `sylo browser pay` on their device, once, for the total they saw.

## Ask

Once, together: the one missing required attribute, else a few short questions about soft choices. Never a budget card. "Skip" means search each likely value. In a routine don't ask: assume, say so, and put any blocker in the final note (R3, R4). A named item the store carries only in a near form (a pack size it doesn't make) is not a missing attribute: take the nearest one, say in a line what it is and why, and carry on to the step they asked for. A count they name is kept: the nearest same-count item, even of another type, over another count; say what differs.

## Done when

The reply gives the pick and its reason, each shop's all-in total with its link, what you assumed from their notes, and what you couldn't verify. If bought: the order number and total from the confirmation page, nothing before.

A job that stops short (sign-in, form, take-over) still ends with its result in the same message: item, size, colour, count, price or total shown, last page read, what stopped it, what you need. Never end on the announcement (R12).

## Sources

`sylo note search`, `sylo details list`, `sylo web search`, `sylo web read`, `sylo calc eval`, `sylo ui show`, `sylo task start --browser --title ...`, `sylo browser pay`.

## Better results

Widen the shops, relax the colour, or check a near model. A preference they state twice is saved with `sylo note add --topic Shopping` (R2).

## Pitfalls

- Asking what their notes hold.
- Comparing headline prices and leaving out delivery.
- Treating a pick, or "looks good", as the go to buy.
