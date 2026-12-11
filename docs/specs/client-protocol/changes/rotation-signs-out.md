# A device removed by a rotation erases its keys at once

- **PR:** (this PR)
- **Rules:** 258 (amended in place; no new rule number, no capability, no wire change)
- **Deep-gated:** yes (when a device erases the account's keys)

Rule 258 had every removed device keep the account's keys until the person confirmed the erase, since the one holding it may be the person and needs to know why. That stays for a plain removal, and such a phone now also offers to lock the other devices out while it keeps its keys, where its own trusted signer or the recovery words can sign that rotation (crypto objects rules 331 and 340): a thief who removes the owner's other devices doesn't take that from them.

A rotation is another case (crypto objects rules 338 and 343). A device that finds its verified chain moved to an identity it doesn't hold, with a kept entry that carries none of its keys, erases the account's keys and what it kept at once: the root key it held opens nothing the account writes from then on, and it pairs again with new keys. It shows a notice that it was signed out, at that launch and the next, and offers the way on to pairing only once the erase finished; an erase that failed is tried again at each look. A rotation head whose one entry carries this device's own keys is its own rotation, and is never read as its removal.

The desktop app keeps the confirmation for a rotation too until its own part is built. No frame changes: the notice is the device's own, set only by a chain it verified.
