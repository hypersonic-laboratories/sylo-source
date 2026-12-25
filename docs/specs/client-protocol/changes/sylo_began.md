# The routines list says when your Sylo's own storage began

- **PR:** #6425
- **Rules:** 116 amended in place; crypto objects rules 52, 66 and 100 amended in place; no new rule number, no client protocol minor
- **Deep-gated:** yes (cancel statements)

Capability `sylo_began`. Devices keep the cancel statements they signed for good, and send them again to an object that may have lost its storage, and its cancel
records with it. A device knew that of the key-release Worker's object alone, whose storage start `routines` lists (`releases.since`). Of your Sylo's own object nothing told
it: the crypto objects spec had `welcome` report both starts, and `welcome` has a member for neither.

`routines` now carries `began`, a time and nothing else: when the storage of your Sylo's own object began, which the object has always recorded. It is 0 for an object older than
that record. A device that sees another start than the one it saw last sends every statement it kept to both objects again, once for each new start.
A device also sends a statement until both objects have recorded it; it stopped before once the key-release Worker had.

A connection that does not say the capability is sent the list without it: its lowering in `CAP_LOWERINGS` removes `began`.
