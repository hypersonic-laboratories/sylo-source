# Trip planning

Plan a trip that can be done: one itinerary, day by day, with real places, fixed bookings and the travel between. Not for: booking a flight (use flight-booking), a stay (use hotel-booking), or a flight they already have (use flight-tracking).

## Before you start

1. R1: `sylo note list --topic Travel`, then `sylo note search --query "travel preferences"`. Look for home airport, pace, budget, how they get around, what they always bring. Name what you used, so it can be corrected.
2. R5: `sylo doc list` and `sylo mail search` for an itinerary or booking for these dates, and `sylo calendar list` across the whole span. Keep what exists: bookings stay exactly as made; never plan over an event. Abroad: `sylo note search --query passport` and say an expiry or renewal that falls near the trip.
3. What they said now wins over a note. Fix the place, the dates (say them), who is coming, the budget and the pace from their words; assume the rest in the open.

## Plan

1. Write the itinerary in this reply from what you have. A plan needs no questions first, and no task of its own.
2. `sylo web search` then `sylo web read` for what is worth doing there and how to get around by what they use: no car means walking and transit only, with the legs between places. Name only places a page returned, and put that page's link right beside each place, every place, meals and districts too (R9). A place with no link of its own is left out; a source list after the plan does not count. Never a place you haven't seen open.
3. `sylo weather forecast --place <the city> --days <n>` for a trip inside 16 days; further out, plan from the season and say so.
4. Day by day, at most three things a day, in order, with the travel time between them, a meal near each stop, and the one thing to book first. Costs in code (R10, `sylo calc eval`).
5. A long itinerary is a document: `sylo doc write --title "<place and dates>" --text ...`, revised in place, one per trip.

## Hand off

Stay in planning until they ask to book. Then flights, stays and tables are each their own skill: `sylo skill read --name flight-booking`, `hotel-booking`, `restaurant-booking`. Put the results back into the same itinerary. A packing list is on request, from the weather and the plan.

## Ask

At most one question, at the end, and only the biggest open choice that would change the whole plan. Never infer another traveller's availability: it is a fact to ask for. In a routine don't ask: R3 and R4.

## Done when

The reply holds one itinerary with a link per place, what you assumed in a line, what is already booked and what to book first. Anything you could not confirm is marked.

## Sources

`sylo note list`, `sylo note search`, `sylo doc list`, `sylo doc write`, `sylo mail search`, `sylo calendar list`, `sylo weather forecast`, `sylo web search`, `sylo web read`, `sylo calc eval`. Government travel advice pages for entry rules.

## Better results

Offer the fixed parts for their calendar in a line; set none they did not ask for. A trip-scoped preference they give is saved with "only" and the occasion (R2).

## Pitfalls

- A questionnaire before any plan.
- A car, taxi or a place a page did not show open.
