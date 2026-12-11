# A map code builds from the places a search held

- **PR:** #3830
- **Rules:** 1102 added; no new frame, member, capability or minor (the minors closed at 273); lab only; deep-gated (a third party is asked a point, and what it answers is held and drawn)

`sylo web places` (commands spec, change `web-places`) lists real places near an address and holds them, with their coordinates, for the turn or the task that asked. When the reply commits, the loop draws their map itself (rule 1102), so a reply about places has a `Map` whether or not the model
wrote one: with none written, at least 2 held places and no earlier map of the search in the turn, code adds one to the message's first block (or a block at the end), with the spots the words name in order, the search's place as the anchor and every pin from the search. A `Map` the model wrote is pinned
from the held places by name with no lookup; a `Table` that repeats the mapped spots is dropped; a spot with only a neighbourhood or a city for an address is looked up by its name and that address (rule 1098's geocoder, name plus locality), never by the area alone.

Coordinates stay code's alone (rule 1098): the model reads handles, names, kinds, prices, addresses, hours, phones and sites, and a model's own `at` is still dropped as it commits. The held places live in the Durable Object's instance memory under the turn's or the task's own name, at most a few at once, never
persisted and never shared across objects, and are dropped when the work ends. The default mode has no `places` action and no hook: production refuses lab's modes in code.

Who sees what: the places provider (Photon's point-of-interest search, free and keyless, swappable in `apps/edge/src/model/places.ts`) receives the kind of place, a point rounded to three places of a degree and a box around it, from our edge and under no sign of the person; it never receives the address text
the person or the model named for the search, which only the geocoder (rule 1098) sees. A search is asked under the account's day and a cap of 30 a day (3 a turn), booked at no cost; logs hold counts, never a query, an address or a point.
