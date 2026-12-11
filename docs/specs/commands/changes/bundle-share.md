# `sylo bundle share` packs an installed item as a .sylo file (lab only)

- **PR:** #3785
- **Rules:** 242 amended in place; no new rule number, no new minor.

242 gains one more reader. `sylo bundle share --id` (gate `read`) packs an installed item's own files, the layout of the bundle standard (rules 29 to 33) and nothing else, as `<id>.sylo`
and keeps it in the folder `Shared apps` of the person's own Files. It never reads what an app saved (rows, saved items, its files), the person's keys, their grants or the app's runs, so
the file installs, anywhere, as the very same bundle (the same hash) with none of the first owner's data. It sends nothing to anyone: the person forwards the file themselves, and whoever
gets it attaches it to a chat with their own Sylo and asks for it to be installed, which is the ordinary install of an attachment, as outside content (rule 242). Where the account's mode
offers no bundles the command does not exist; where the host keeps no Files it is refused `not_allowed`.
