# A guest device shows Code alone

- **PR:** #5478
- **Rules:** none new; capability `guest_view` (`CAPS`), no new minor, no new frame or member; deep-gated

Where a deployment marks guests (the dev deployment and local only; staging and production never mark, and production refuses guests in code), a browser login is a guest when the person's own full device marked its grant, naming the grant's id and a label, before it released the grant to the browser (the edge's `/dev/guest` route, which takes a full session of the account and never a browser's).
The `welcome` of a guest connection names `guest_view`, and no other connection's `welcome` ever does. A guest whose `hello` did not name the capability is closed `refused`.

Beyond that word a guest is a full browser login, by the person's own decision: it is synced, hears every broadcast and may send every frame a browser login may, and the edge cuts nothing. A page that reads `guest_view` narrows only what it draws: it shows Code alone, starts new sessions in one folder, and lists the sessions its own page started. Those are the sessions whose id the page made with the guest mark (the last twelve hex digits of the UUID), so the list survives a refresh with nothing kept for it. The mark is a convention of the page and protects nothing.

A page that reads `guest_view` sends no `profile`. The account is the person's, not the guest's: a name, a look, custom words or a personality set on a guest's page would become the person's own, and every fact kept with their name would read under the guest's. So the client's session writes no `profile` on a connection whose `welcome` named `guest_view`, whether the change was made on that connection or waited from before it (a new guest's first page, before its `welcome`), and the page keeps nothing waiting for one. This too is the page's own rule: the edge still takes a `profile` from any browser login, and writes `profile.kept` with the kind of connection that sent it (`device`, `browser`, `guest`, `chat` or `sylo`) and which parts moved, never a name.
