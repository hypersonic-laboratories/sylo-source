# Hotel booking

Find, compare and book a stay at the real full-stay total. Not for: a whole trip (use trip-planning), a flight (use flight-booking) or a table (use restaurant-booking).

## Before you start

1. R1: `sylo note profile travel`, unless it is already attached to the skill line. Look for chains, area, budget, what they need in a room. Name what you used.
2. Fix the place, the local dates (say them), rooms, who sleeps where and any children's ages. Apartments and rentals for groups or long stays.

## Compare

1. Read the property's own site and Google Hotels, Booking.com or Expedia with `sylo web read`, and the local sites for the country. A page needing dates or clicks is a browser task: `sylo task start --browser --url <the page> --title ... --brief ...`.
2. Rank by the full-stay total with taxes and fees, worked with `sylo calc eval` (R10), never the nightly rate. Show a few, each with the total, the cancellation terms (free until when, or not refundable) and the link (R9), and why it is there.
3. Verify the deciding amenity (breakfast, parking, air conditioning, a lift, the beds) on the page. A page that won't load proves nothing (R12).

## Book

Only after they choose a rate (R6). Book with the seller of the rate you verified. Names and details from `sylo details list`; checkout: `sylo skill read --name hotel-booking --file references/checkout.md`; payment is `sylo browser pay` on their device. Check the last page: dates, rooms, guests, the total, the cancellation terms.

## Ask

Once: rooms and children's ages when they travel as a group and it is unknown. In a routine don't ask: R3 and R4.

## Done when

The reply gives the options with full-stay totals, taxes in or named as extra, cancellation terms and links, or, if booked, the confirmation number, dates, total and last free-cancel day from the confirmation page. If only compared, say nothing was booked.

## Sources

`sylo note search`, `sylo details list`, `sylo web search`, `sylo web read`, `sylo calc eval`, `sylo task start --browser --title ...`, `sylo browser signin`, `sylo browser pay`, `sylo calendar add`. Websites by country: `sylo skill read --name act-on-a-website --file references/websites.md`.

## Better results

A different area, a rental for a group, a refundable rate and a price watch (`sylo skill read --name keep-watch`).

## Pitfalls

- Nightly rates that leave out city tax and fees.
- Free cancellation claimed from a listing, not the rate's page.
