# A browser's chats: what its key page does for the app, and nothing more

- **PR:** (this PR)
- **Rules:** new rule 1176, claimed in #498; 917 and 918 amended in place. No new capability, minor, frame, member or code of this protocol: the
  ops are between the app's page and its key page, over `postMessage`. Text only: the key page and the app follow in their own PRs (multiplayer
  phase 3, PRs 15g and 15h)
- **Deep-gated:** yes

From the chats spec's 1.7 a browser the person gave their chats takes part in them (its rule 55), and from the crypto objects spec's change
`web-talk` its key page holds the account's talk secrets (its rules 389 and 390). The chat itself goes on no frame of this protocol; the app's
page in the browser calls the chat's object and the person's own object itself. Rule 1176 fixes what it may ask its key page for, and what never
crosses: the numbers and public keys the page holds; opening key sets, messages, and a group's invite and names, in batches of 100; making key
sets, messages with their alerts, removals and `brought` entries, against the chain and card the page verified itself, and nothing else: no
`own` entry, no chat's first entries and no member entry, whatever scopes the page holds; sealing and opening its
store's device-cache envelopes under `vault`; and a request proof for the four routes of the person's own object under its own account, and no
other target. Nothing of it while the page is locked (rule 917), and never a secret's bytes. When the device ends (rule 918), its chat passes end
too, and a page that learns it was dropped, signs out, or, having held talk secrets, is answered no talk wrap at all wipes its talk secrets and
refuses any wrap for that device's id after (a browser never given chats refuses nothing), and the app wipes its store.
