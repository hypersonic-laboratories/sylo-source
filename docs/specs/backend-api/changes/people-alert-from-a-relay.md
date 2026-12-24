# A home account's relay asks for the `people` alert

- **PR:** the one that adds this file
- **Rules:** 161 amended in place, and the row of `post_notify`'s `kind` in the members table. No new rule number, route, member or error code; no vector changes
- **Deep-gated:** yes (a service caller is let through where it was refused for a home account)

Rule 111 and the people spec's rules 46 and 48 have the relay of a home account ask for the `people` alert, since the relay is what stores
another person's item. Rule 161, step 1, is older and refused every `post_notify` of a service caller for such an account, so its person was
never told. The kind `people` is now taken; every other kind is still `home_account`, since what the person's Sylo itself has to say is asked
for by the computer (rule 164). The home spec's rule 12 says the same from its 1.51.

**What the edge's key gains.** One notification with fixed words that name nobody, for an account that lives on a computer. It reads and
writes nothing by it.
