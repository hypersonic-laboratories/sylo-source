# A browser's key page reads the account's newest talk card itself

- **PR:** the one that adds this file
- **Rules:** rule 1176 amended in place (its first item's make). No new capability, minor, frame, member or code of this protocol: the read is
  the key page's own, of the backend (backend API change `web-own-talk-card`, rules 148 and 237; multiplayer phase 3, PR 15c2)
- **Deep-gated:** yes

Rule 1176 has the key page make a chat's objects under the account's newest card "as the page itself verified them, never as the app says
them". The page checked the card the app named on its own chain and kept the highest it had checked, so it never went below one it had seen;
but a page that had never seen the newer card could be handed an older one. From this change the page reads the account's newest talk card
from the backend itself (`get_person` for its own account), at the unlock and before each make, reusing a read for the makes in the
10 seconds after it began, checks it on its own chain, and refuses
`stale_card` a card the app names that is older than it or than the highest it checked before; either raises that mark, which only goes up.
A read that fails (the network, or a refusal such as `rate_limited`) or a card that doesn't pass the check changes nothing, and
the page goes by the mark alone, as before this change: never further. A failed read is tried again at the next make.

The reuse keeps a busy browser within the backend's count of a web device's own reads (backend API rule 204). A card turned within those 10
seconds can pass until the next read: that takes the turn and a script's make to land inside the window, and the mark still refuses
anything older than a card the page has seen.
