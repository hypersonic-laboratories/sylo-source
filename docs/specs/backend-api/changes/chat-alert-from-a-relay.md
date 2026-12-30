# A home account's relay asks for the `chat` alert

- **PR:** the one that adds this file
- **Rules:** 161 and 238 amended in place. No new rule number, route, member or error code; no vector changes
- **Deep-gated:** yes (a service caller is let through where it was refused for a home account)

From the chats spec's 1.6 and the home spec's 1.55 the relay of a home account serves the person's chats whole, with the computer on or off
(the home spec, rule 79): it takes a chat's bells and asks for the `chat` alert, as a person's own object in the cloud does (the chats spec,
rule 32). Rule 161, step 1, refused every `post_notify` of a service caller for such an account but the kind `people`, and rule 238 said a home
account's chats took no message. The kind `chat` is now taken from the edge for a home account too. Every other kind is still `home_account`,
and so is a host request for `chat`: the alert is sealed by the sender's device and passed on by our edge, and a computer can't put one of its
own making on the person's phones.

**What the edge's key gains.** A notification that carries a sealed alert it can't open, with fixed words that name nobody, for an account that
lives on a computer. It reads and writes nothing by it, and the backend keeps nothing of it (rule 238).

The "re-read now" ask that a device sends after a block while the computer is away is no backend route: it is a `set` to the person's own
object at the edge (the chats spec, rules 25 and 37), which then asks `get_people_self` (rule 239) as it already may.
