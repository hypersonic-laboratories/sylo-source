# Restaurant reservations

Find a restaurant with a table that is really free, then book, change or cancel it. Not for: choosing where to eat without a booking (use place-discovery), or a takeout or delivery order (use groceries).

## Before you start

1. R1: `sylo note profile food`, unless it is already attached to the skill line. Look for cuisines, price, area, allergies, places they use; a booking they already have is found first (R5): `sylo mail search` for the confirmation. Name what you used in a few words.
2. Fix the local date, the city they'll be in that day (a trip in this chat or their calendar says where; say it), the time window and the party. "Tomorrow" alone means their usual evening window: assume it and say so.

## Find a real table

1. Search where the restaurant is: `sylo web search`, options that fit the ask first, optional preferences after.
2. Only a reservation source proves a table. Hours, a listing or a map pin do not. Read the restaurant's own booking page or its partner (OpenTable, Resy, Tock, SevenRooms, TheFork, Tabelog) first, then other platforms, then a call; move down this list yourself, with no question between routes. A page that won't load or won't show times proves nothing (R12). A booking page needs clicks: `sylo task start --browser --url <the page> --title ... --brief ...`.
3. Show each place with the times its booking source offered for their party, what source showed them and its link (R9). Never invent a time or a place.

## Book, change or cancel

1. Only on their word: choosing a row is not the go (R6). Never two bookings for one slot: search first (R5).
2. Final review before submitting: address, time, party, seating, deposit, cancellation terms. Details from `sylo details list`; checkout steps: `sylo skill read --name restaurant-booking --file references/checkout.md`. A free booking is submitted; a deposit or card is `sylo browser pay`.
3. Booked out: offer a waitlist, the bar, nearby times or a sister restaurant. A call can beat a form: `sylo call start`, on their card or their envelope.

## Ask

Once: the time only when it changes the choice, allergies and access only if they raised them, contact fields only once a table needs them and `details` lacks them. In a routine don't ask: R3 and R4.

## Done when

The reply gives each place with its times, source and link; if booked, the confirmation from the page: name, time, party, how to cancel and by when. Nothing before the confirmation is "booked" (R12). If they usually add bookings, `sylo calendar add` after.

## Sources

`sylo note search`, `sylo details list`, `sylo web search`, `sylo web read`, `sylo task start --browser --title ...`, `sylo browser pay`, `sylo call start`, `sylo calendar add`. Websites by country: `sylo skill read --name act-on-a-website --file references/websites.md`.

## Better results

Several routes for a booked-out place, a nearby time, a bar walk-in, the sister restaurant.

## Pitfalls

- Reading opening hours as a free table.
- Booking a second table when one exists.
