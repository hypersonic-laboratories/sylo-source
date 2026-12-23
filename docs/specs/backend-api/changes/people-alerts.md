# The `people` alert: someone sent you something

- **PR:** #6305
- **Rules:** 108, 109, 111 and 189 amended in place; a paragraph in the Security considerations. No new rule number, route or error code; the header stays as it is and the vectors come with the code. Text only
- **Deep-gated:** yes (the backend learns something new of what passes between two people)

`post_notify` takes the kind `people`, reserved since 1.50. A Sylo asks for one when it stored an item from another person's Sylo (the
people spec, [`../../people/v1.md`](../../people/v1.md), rule 46). The words are fixed, "Someone sent you something", the collapse key is
`sylo-people`, and a `notice` beside it is `invalid_request`: the Sylo can't open the item then, so it has nothing to say.

**When it is asked.** After the sender had its answer, once for what 2 seconds stored, never for a muted sender or one past 10 items in the
hour. The answer to the sender is the same with and without it, and an item from a blocked sender is never stored, so it asks for none.

**What the backend learns.** That this account was sent something, about then. It is told no sender. With the writes of `peer-item` records
it stores for Sylos in the cloud, it can guess at pairs by their times.

**Order.** The backend goes out before the edge that asks, since a backend without this change refuses the kind.

**Vectors** (with the code): `post_notify` of `people` alone; with a `notice` (`invalid_request`); of `ask`, `group` and `keys` (refused as
before); and the alert on APNs and on FCM.
