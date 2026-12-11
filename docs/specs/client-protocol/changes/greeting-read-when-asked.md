# Who is greeted is read when a device asks

- **PR:** #5843
- **Rules:** 214, 215 and 220 amended in place; no new rule number, no wire change, no capability, no minor

Rule 214 decided once, when the server kept a person's first profile, whether they would ever be greeted: only if it then held nothing else of
theirs (no message, no note, no connected account) in a history it knew to be all they had, and only for a profile from a connection of minor
16 or more. Anything the server's own work wrote first (the starting Mepedia pages and their notes, which are written on the first wake with
keys, before a name), a lost storage's history not read back at that moment, or a first profile kept from the person's words rather than a
device, left the person never offered a greeting: every `greet` after was answered `not_new`, which a client takes as final.

The server now reads it when a `greet` arrives, and again when the turn starts, from the conversation and the marker alone: a person whose
conversation has never held a message, in a history it knows to be all they have, is greeted once, whatever else was kept and whenever their
profile was. A person with no marker is as one offered. While a lost storage's history isn't read back the answer is `unavailable`, so a
client asks again on a later connection, and never `not_new`, which is now said only for a conversation that has held a message.

Nothing about the frames changes: `greet` and `greeting_result` carry the same members and codes.
