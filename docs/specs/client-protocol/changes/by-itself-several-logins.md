# Sign in by itself at a site with several saved logins, and say which one

- **PR:** #2216
- **Rules:** 592 and 593 amended in place (no new rule number, no wire change, no capability, no client protocol minor)
- **Deep-gated:** yes

At Transcendence a device now answers a sign-in by itself at a site where the person saved several logins, instead of showing the card. It answers with the first login that holds a password and takes in the request's exact origin by one ranking: the login this run already answered with there (every page of one form uses one account, and a run never switches account, not even after a failure), then the site's default login the person chose ("Use this one from now on"), then the login this device last filled there, then the newest the vault wrote, ties by id. What the device remembers only orders the exact-origin logins and can never add one; a sibling or another site's login is never answered with. A login with no password no longer stops the others from answering.
The receipt names the login on the device only ("Filled your saved login for <username> on <site>, as your level allows") and offers "Use another login", which makes the pick the one the next sign-in there starts from; nothing is filled or checked. The username is in no frame, push, log or model word, and not in the chat's record of the fill.
Two device notes, kept in the device's own store and never sent: when it last filled each login or seed (ids and times), and the ids of the logins made a site's default.
The caps count distinct logins and seeds, not pages: 3 distinct and 8 answers for a run, 12 distinct in an hour (was 8 answers), 20 in a day. An item already answered with in a window adds nothing to it. The kept times become `[time, id]`; a bare time kept by an earlier build counts as an item of its own.
Import is untouched: a row with another password for the same account is still its own login.
