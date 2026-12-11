# The cloud tells the steps of a move back

- **PR:** #3128
- **Rules:** 995 and 997 amended in place, the new server frame `home_back_progress`; capability `home_back_progress` (`CAPS`), no new minor and no new rule number; deep-gated

A Sylo held for a move back from a computer told devices nothing until it let go of the hold, and then only `home_back`: a device could say the
Sylo was moving, then that it was back, and nothing between, and a computer's window said "in the cloud" when its own keeper verified the head,
before the cloud had imported anything.

On a connection whose `hello.client` carries `+home-back` and that speaks `home_back_progress`, the server now tells the move back's steps with
`home_back_progress` (rule 997): while it holds, right after the connection's `hello`, since a held Sylo sends no sync, and to every such connection
when its stage, which package it took, the scopes it asks a device for or whether it is trying again change, and when only its counts change at
most once a second; after the hold, in the sync beside `home_back` and when the counts change, for as long as it sends `home_back`. `stage` is
`importing`, `putting_back` or `done`; from `putting_back` it carries `taken` (`move`, `other` or `none`, which package it imported) with `left`
and `aside`; at `putting_back`, `asked`, the scopes it waits on a device's sub-intent for; before `done`, `retrying` when its last step didn't
reach the backend and it tries again by itself. Stages, counts and scope names only, nothing of the person's.

A client shows the move back's steps from it, and says the Sylo is in the cloud with everything only at `done` with `taken` `move` and both counts
at 0. The desktop app's window still passes on `home_back` alone to its agent (the home spec, rule 67). A cloud whose copy stayed whole sends none,
and a connection that does not speak `home_back_progress` is never sent one.
