# Talk wraps: a browser's talk secrets, held for it, and the browser's record says whether it has chats

- **PR:** the one that adds this file
- **Rules:** new rule 244, claimed in #498. Rules 150, 151, 152 and 153 amended in place, and rule 148's table (by the backend's PR, below), and the Routes and Errors sections. Three new routes,
  `put_talk_wrap`, `get_talk_wraps` and `delete_talk_wraps`; one new member of a web device's sealed `device` record, `talk`. No new error code.
  Text only: the routes and their OpenAPI entries come with the backend's PR (multiplayer phase 3, PR 15c)
- **Deep-gated:** yes (a new store of sealed key material, and what a web device is handed)

From the chats spec's 1.7 a person may give a browser that is one of their web devices their chats (its rule 55), and from the crypto objects
spec's change `web-talk` a full device hands that browser each talk secret as a talk wrap (its rule 389). This change keeps those wraps, as rule
149 keeps scope wraps.

**The routes (rule 244).** `put_talk_wrap` stores one wrap for a web device and a talk number, sent by a full device the newest head lists, never
by a web device, checked as a scope wrap is for its device, its context and its recipient, with the number held to the stored chain's count of
rotations. At most 1024 for a device. `get_talk_wraps` answers every wrap held for the device that asks, and only that device. `delete_talk_wraps`
deletes every wrap of a device, sent by a full device when the person takes that browser's chats back. Each is refused `card_refused`, `closed`, on
`production` and on a standalone deployment, as `put_talk_card` is (rule 236).

**Who reads them (rule 148).** Rule 148's table is a list of what a web device's proof reaches, and a route it doesn't name is out of that
reach. So that a web device can read its own wraps, as rule 244 says, the backend's PR adds a row for `get_talk_wraps` beside
`get_scope_wraps`'s, with the same condition: the path's `device` is the proof's device. It reaches no other route of this change: `put_talk_wrap`
and `delete_talk_wraps` stay a full device's.

**When they go.** When a stored head no longer lists the device, and at its retire (rules 150 and 151). Wraps of earlier rotations stay while
the device does: it opens old chats with them. The backend can't open a wrap, and one it forged opens nothing a web device uses, since the
browser uses a talk secret only where its public keys match a card the account's identity signed (crypto objects rule 390).

**The record's `talk` (rule 152).** A web device's sealed `device` record holds `talk`: whether the person gave this browser their chats. The
approving sheet says so as one line, on unless the person turns it off, and says that the browser can read and send in their chats once
unlocked and that an extension allowed on that page can read them while it is unlocked. A record without it is `talk` `false`. A full device
may set it `false` later on Devices, and then deletes the browser's talk wraps and turns the account's talk card (crypto objects rule 391).
That keeps from the browser only what is sealed after the turn: it stays listed, keeps its passes and keeps the secrets it opened, so removing
it is what ends its reach. Its key page can't read the record, which is of the scope `core`, and learns from `get_talk_wraps` answering none. The
backend can't read the record, and decides nothing by it: a full device decides whom it posts wraps for.

**Removing a browser (rule 151).** After the head that drops a web entry is stored, its talk wraps are deleted, and the device that signed it
turns the talk card and posts wraps of the new card for the browsers still listed with `talk`. The turn holds up nothing of the removal.

**Logs (rule 153).** The talk-wrap routes log the route, the status, the code and how many wraps an answer held; never a wrap, its numbers or a
device id.
