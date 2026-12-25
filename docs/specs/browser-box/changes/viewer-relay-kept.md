# A viewer's relay credential is revoked after a restart or a failed revoke too

- **PR:** #6402
- **Rules:** 48 (what the server keeps; no op, code or minor)

The server keeps, with the box's own record, the usernames of the relay credentials it lent to viewers and has not yet revoked, each with when it was lent: usernames and times alone, never a credential. A name leaves the record when its revoke is answered, or once the credential has lapsed by itself (two hours). One left there, by an instance of the server that ended while a view was open or by a revoke that failed, is revoked before the next instance's first view, when another view ends, and at the box's stop with the box's own.
