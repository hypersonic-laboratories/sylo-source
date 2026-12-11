# Flight booking

Find, compare and book a flight at the real total. Not for: a flight they already have (use flight-tracking) or a whole trip (use trip-planning).

## Before you start

1. R1: `sylo note profile travel`, unless it is already attached to the skill line, for home airport, airline, seat, bags, budget; `sylo mail search` for credits or loyalty. Abroad: `sylo note search --query passport` and say an expiry or renewal that falls near the trip.
2. Fix the route, the local dates (say them), the passengers, the cabin, nonstop or one stop and the bags. Work a named day out from `sylo time now`; each day they offer ("the 28th or 29th") is searched, fares on one list; a flexible date, a few days either side; nearby airports only if their notes name them.

## Compare

1. Read the airline's site and one or two comparison sites with `sylo web read`; a page needing clicks is a browser task: `sylo task start --browser --url <the page> --title ... --brief ...`. Name no browser: theirs is used when connected, else yours.
2. Compare the total with the bag, seat and fees (R10, `sylo calc eval`), never the headline fare. Show up to five as cards: times, stops, all-in price, link (R9), and a pick with a reason. A fare whose bag price shows only at checkout is read to the bag step in a browser task (stop before pay), or left out and said so; never rank a fare-only figure against totals with the bag. Never end on an offer to do that read.
3. A blocked page is dropped. When the airlines' sites block, add the airline's cabin-bag fee per fare class to a fare read elsewhere and say the total is that sum; always end on a total with the bag per option.
4. Count a fare only when read on the seller's page (R12).
5. Nothing under budget: widen (a day either side, a noted airport) and say so.

## Book

1. They asked to book and gave the route and day (or days): start the booking task for your pick across those days in the same turn as the cards, and say its day and time. Only find or compare: wait for their choice (R6).
2. Book on the airline's own site unless they named a seller: one browser task, the fare's address as `--url`, every fact in the brief (passengers as in `sylo details list`, fare, bag, seat, frequent-flyer number).
3. In the task: `sylo browser signin`, the frequent-flyer number into its field, add-ons turned down. Checkout: `sylo skill read --name flight-booking --file references/checkout.md`.
4. On the review page check passengers, dates, airports, bags and the total against the ask, in one message. No separate confirm round: `sylo browser pay` on their device, for the total they saw, is the one yes. A changed total is shown before it.

## Ask

Once, after the choice: the passenger facts `details` lacks. In a routine don't ask (R3, R4).

## Done when

The reply gives the confirmation code, the times, the total and the last day to cancel free, read from the confirmation page, and in one line that seats, bags and name changes are the airline's and that you can do those and the check-in; or, if they only compared, the options with links and that nothing was booked. Offer `sylo calendar add` (R5 first).

## Sources

`sylo note search`, `sylo details list`, `sylo mail search`, `sylo web search`, `sylo web read`, `sylo calc eval`, `sylo task start --browser --title ...`, `sylo browser signin`, `sylo browser pay`, `sylo calendar add`. Sites by country: `sylo skill read --name act-on-a-website --file references/websites.md`.

## Better results

A price watch.
