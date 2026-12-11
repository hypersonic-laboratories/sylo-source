# What a dying connection held back is weighed again when it turns silent

- **PR:** #5737
- **Rules:** client protocol 44 and 591, backend API 111 amended in place; no new rule number, no wire change, no capability, no minor

A client connection on which nothing has been heard for 75 seconds counts as no one watching (rule 44). A reply that landed sooner, while the phone's
connection had just died with no close, was held back as watched, and nothing looked again once that connection's silence reached 75 seconds: the person
was never told. A sign-in request (rule 591) was held back the same way, and the server counted a silent connection as a device in front.

Now a silent connection is in front of nothing for a sign-in request, as it is no one watching for a notification.

When a message or a task done is held back because a client connection counts as watching, the server wakes when the last such connection would turn
silent. What was held is dropped, as the app had it in front, when after it was held any client connection of the person's that is not hidden (rule 1018)
sent a frame or closed cleanly, a client connection opened, or a keepalive was answered on a connection that is not hidden; each held message or task is
weighed by its own time, so only what came before that is dropped, also when a later message or task done goes out before the server looks and takes
what is held with it. What is left, once every connection that counts as watching has gone silent, is asked for once as if it had just come: with its words when your Sylo still holds them, and with its kind alone, the strongest held, when it was evicted meanwhile.
An alarm that comes before then wakes the object again when they would turn silent.

A sign-in request held back only because a device is in front keeps waiting on the person: the server wakes when the devices in front would turn silent,
and again after each wake while the request stays open and one of them is still heard, so a device that goes silent later still leaves the request to the
phones (rule 591). One wake at a time, for as long as the request stays open and its card was not asked of the phones yet: once it was, it is not asked again.

Nothing about the frames changes. Clients that ping every 30 seconds, as the apps do, are never affected while alive.
