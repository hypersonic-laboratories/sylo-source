# A lock-out ends the account's open invites

- **PR:** the one that adds this file
- **Rules:** 198 gains a paragraph; 186 and 234 amended in place. No new rule number, route, member or error code; the header stays as it is and the vectors are unchanged. With the people spec's 1.15
- **Deep-gated:** yes (what a rotation head does to the account's invites)

A rotation head ("Remove and lock out") now ends every unused invite of the account, in the transaction that stores it: each kept invite
that is neither used nor cancelled gets `cancelled`, as `delete_invite` gives it, at the time the head is stored (or the invite's `made`,
where a request that began later stored it). One past `expires` is ended too, so a clock that differs at the 7-day edge leaves none open: it
was refused `invite_invalid` already and still is, and `list_invites` now answers `cancelled` for it. A look and a redemption refuse each
with the one `invite_invalid` and the same reads as any cancelled invite. A used invite is left as it is, with its rows and "Not them".
Nothing undoes the cancel.

**Why.** Every device of the account could read each invite's secret from its sealed `invite` record, the removed ones too. Whoever held a
phone before it was locked out could make an invite, or copy the secret of an open one, and have an accomplice redeem it after the lock-out.
The kept phone checks the join proof against the record's secret, and a rotation leaves the account id as it was, so it would complete the link
and sign a pin under the new identity. The person would see the new contact with "Not them" for 30 days, but the link should never form. Done
at the backend, the cancel is one step with the rotation, and no phone that is offline can skip it. Found by a security review.

**Locks.** A head that carries `!rotate` holds the rows of the account's unused invites, by id, before the user's row, in rule 234's order,
and reads them again once it holds the user's row. An invite stored between the two reads can be held now only out of that order, so
the head's transaction lets everything go and starts again, at most 8 times; it has done nothing yet. It never waits on an invite row while it
holds a user row, so it never waits in a circle with a redemption, which holds its invite's row and then the inviter's. Either the rotation
holds the invite first and ends it, and the redemption after it is `invite_invalid`, or the redemption holds it first and uses it, and the
rotation leaves it used. A head with no `!rotate` holds no invite row and ends nothing.

**A post in flight.** `post_invite` that was waiting for the user's row while the rotation held it is `unauthenticated` and stores nothing
when, once it holds the row, its session is no longer live or the newest stored head no longer lists its request proof's device. The device
counts: a session that never registered a device survives a rotation, and a proof's device need not be its session's.

**What it costs.** A head that carries `!rotate` holds the account's unused kept invites (20 open at most, and those run out or not yet swept)
for its transaction, also when the chain then refuses it: a redemption of one of them waits that long. After 8 starts the request fails
(500); the app keeps the rotation and sends the same head again. A person who locks a device out makes new invites for whoever hadn't joined yet.

**Order.** Backend alone. The app reads cancelled invites from `list_invites` as before.
