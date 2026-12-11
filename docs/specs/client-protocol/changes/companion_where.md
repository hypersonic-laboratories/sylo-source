# A browser says which computer it runs on

- **PR:** #3907
- **Rules:** 1103 (new); 256 and 825 read with it; crypto objects rule 109 and backend API rule 138 amended in place; capability `companion_where` (`CAPS`), no new minor
- **Deep-gated:** no

Settings, Devices named every Sylo signed in on the web by its browser alone ("Chrome on Mac"), so two browsers on two Macs could not be told apart. With the Sylo extension in the same Chrome, the page now asks the extension, which asks the Mac's app through Chrome's native messaging (rule 825), for the id the app keeps for the account and the name the Mac has in System Settings.

**The frame.** On a companion's connection that said `companion_where`, `companion_where` carries `machine` (an id) and `computer` (optional, a host's `label`). Rule 1103 says who may send it and what the server keeps: the id with the grant's row, the name only while a connection is open.

**The `devices` frame.** Each entry of `logins` may carry `machine` and `computer` for a client that said the capability; for any other the members are left out, as `machine` is left out of `hosts` below `HOST_MACHINE_MINOR` (rule 826).

**Naming.** Crypto objects rule 109 allows a browser's offer a name read from the computer it runs on (as a hands offer's), distinct from a name the person gave it; backend API rule 138 lets a full device write that name, and the computer's id, into the login's sealed record, never over a name the person gave, which a rename marks (`own`).

**Vectors.** `companion_where` with and without `computer`, with an id that is not an id, a name with a control character and a member of another name, refused as a server frame and on a connection without the capability; `devices` with `machine` and `computer` on a login, written for a client that said the capability and without them for one that did not.
