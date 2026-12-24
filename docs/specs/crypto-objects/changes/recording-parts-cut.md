# A recording part holds 2 minutes at most, and a longer one can be cut

- **PR:** (this PR)
- **Rules:** 170 and 173 amended in place (no new rule number, error code or tag; the formats of a part and a segment, and every vector, are unchanged; one new operation, `cut_part`)
- **Deep-gated:** yes

Rule 170 let one part hold a call's whole stream, about 14.4 MB for 15 minutes. The core takes at most 2,162,688 bytes in one call by default, so the
person's Sylo couldn't seal the blob of a part longer than about 2 minutes 15 seconds, no device could have opened one, and the part it could never
seal held back every recording after it. A sealer now ends a part at 24 full segments, 120 seconds, and begins the next, with a key and an id of its
own, at the instant the full one ends, so no audio is lost between them. A part and the envelope around it each fit one call, on the server and on a phone.

Rule 173 adds `cut_part` for the longer parts already kept: the person's Sylo opens such a part's segments and seals them again, a few at a time, in parts of
their own, so none of them is lost. It needs the epoch's secret, which only an intent gives, and the audio never leaves the core. It draws a key and an id,
as sealing does, so it has no vectors: the core's own tests open what it makes with `open_part`.

A reader changes nothing: it already plays the parts a call's record names, in order. The 64 MiB of rule 172 stays what a reader refuses past.
