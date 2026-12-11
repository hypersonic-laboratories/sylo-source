# Groceries

Turn a list or a recipe into a grocery list, and order from a store that delivers or has pickup when they ask. Not for: non-food products (use shopping) or a table at a restaurant (use act-on-a-website).

## Before you start

1. R1: `sylo note profile food`, unless it is already attached to the skill line. Look for diets, allergies, household size, the store they prefer and the guests. Their own list comes first: `sylo todo list` for what they keep, with its quantities and notes.
2. A request for a list is not a request for a cart: build the list, touch no store, and say so. Shop only when they ask to order.

## The list

1. Recipes become quantities with units: the amounts for the people eating, minus what they already have. Say the need, then the pack size to buy ("500 g of pasta, one 500 g pack").
2. Work quantities and unit prices with `sylo calc eval` (R10). Group by aisle. Keep an item the same as it was said, never invent a brand.

## Order

1. There is no grocery cart connection: an order is a browser task on the store's own site, `sylo task start --browser --url <the store> --title ... --brief ...`, and say so plainly. Pick a store that delivers to their address or offers pickup near it, their preferred one first. Don't split stores when fees cancel the saving.
2. Substitute known equivalents; stop before one that changes an allergen, an essential ingredient or the budget, and ask about all of them together.
3. Read the cart from the cart page before you describe it. Check the address, the window and the total. Checkout is the shared one: `sylo skill read --name groceries --file references/checkout.md`; the pay step is `sylo browser pay` on their device.

## Ask

Once, together, only substitutions that change an allergen, an essential ingredient or the budget. Nothing else. In a routine, don't ask: choose the safe option, say so and put it in the final note (R3, R4).

## Done when

A list: the items with amounts and units in the reply, and nothing added to a cart. An order: the store, the delivery window, the total and the confirmation read from the order page, and every substitution named.

## Sources

`sylo todo list`, `sylo note search`, `sylo web search`, `sylo web read`, `sylo calc eval`, `sylo task start --browser --title ...`, `sylo browser pay`. Websites: the stores where they live (Tesco, Ocado, Walmart, Instacart), takeout apps for prepared meals.

## Better results

A different store or window, a larger pack where the unit price is lower, pickup in place of delivery, or the list handed over for them to order.

## Pitfalls

- Putting things in a cart when they only asked for a list.
- Describing a cart from memory instead of a fresh read.
- Swapping an ingredient that touches a diet.
