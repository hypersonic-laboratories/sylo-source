# A listed routine tells when its last run now ended done

- **PR:** #2869
- **Rules:** none amended; it adds to what rules 116 (the routines list) and 132 to 136 (run now) already say, no new rule number, no client protocol minor
- **Deep-gated:** no (a content-free time, touches no key, receipt, release or Unlock Log entry)

Capability `routine_ran_now`. In the staging-only lab loop mode, when a run now of a routine (rules 132 to 136) ends `done`, your Sylo keeps the time it ended and lists it on that routine in the next `routines` frame (rule 116) as `ranNow`, a time and nothing else.
A run now is made under the session's keys and takes no key release, so it leaves no signed receipt; the Last run tile of the routine's page read receipts alone and did not move after one. A device that speaks the capability shows the later of its newest receipt run and `ranNow`, worded as a run is ("Run now" for `ranNow`); a press on the tile opens the run list as before.
`ranNow` is a marker, not a record: it holds no text, no count and no outcome beyond `done`, is never signed, and nothing reads it as a release.
A connection that does not say the capability is sent the list without it: its lowering in `CAP_LOWERINGS` removes `ranNow` from every listed routine. The default mode and production never write the marker, so they never send it.

No minor changes: the minors closed at 1.273.
