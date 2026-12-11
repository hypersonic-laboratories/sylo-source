# Custom connectors: one record per account, told apart by the subject its sign-in names

- **PR:** #5833
- **Rules:** 119, 129 and 130 amended in place; no new rule number, no wire change, no new record member (`ext` carries the subject), no vector change

**Rule 119.** A `custom` record's `ext` may hold `subject`, the stable id of the account its sign-in named (1 to 255 code points, no control character). A reader that doesn't know it ignores it, as rule 9 says of every `ext` member.

**Rule 129.** A custom connection was taken to be its endpoint, so a second account signed in at one server replaced the first account's record and its tokens. The account is now the endpoint and the subject the exchange's answer names (the `sub` of a JWT access token, else of the `id_token`, read with no request of its own), labelled by that claim set's `email` or `preferred_username`, else the label it had, else the server's title, and numbered as rule 11 numbers equal labels. The same account signing in again replaces its own record and keeps its id, level, `connectedAt` and `added`; another account is a record of its own. A record with no subject to read (one written before this change, or a server that names none) is the first account: the next sign-in takes it when it has lapsed, adding the address again takes it when it is live, and "connect another account" makes a new record. No record is rewritten in bulk: a record gains `ext.subject` at its account's next sign-in.

**Rule 130.** Removing a server with one of its connections named removes that connection alone; a call may name the connection it goes through, and one that is not the server's is `not_found`.
