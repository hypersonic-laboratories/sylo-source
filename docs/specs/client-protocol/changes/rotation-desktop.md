# The desktop app is signed out by a rotation as a phone is

- **PR:** (this PR)
- **Rules:** 258 (amended in place; no new rule number, no capability, no wire change)
- **Deep-gated:** yes (when a device erases the account's keys)

Change `rotation-signs-out` left the desktop app with the confirmation: a computer a rotation removed showed that another device removed it and kept the account's keys until the person said to erase them, because its host and a Sylo it may host held state of their own that nothing ended yet.

That state is now ended on each part's own verified chain, so the desktop app does what a phone does. It reads its own chain: the identity moved, and the one entry the rotation keeps carries none of this device's keys. It shows the notice that it was signed out, erases the account's keys and what it kept at once, without asking, and offers pairing again only once the erase finished. Before the keys go, and at each look until they have, the window unlinks its host (rule 78): the link was made under the identity the rotation replaced, and your Sylo ended its side when it pinned the head (crypto objects rule 341). Unlinking only takes away, so the window's word is enough for it.

A computer that hosted the person's Sylo is wiped by its own keeper, on the rotation head once the keeper verified it (the home spec, rules 42 and 67), not on the window's word. A keeper whose device keys the window already erased answers `not_home`, so the runtime reads the chain from the relay (the home spec, rule 68).

A plain removal is unchanged: the desktop app keeps its keys until the person confirms. The desktop app starts no rotation, and says to do it from a phone: its native core doesn't sign one yet.
