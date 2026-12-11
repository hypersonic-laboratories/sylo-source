# `sylo mac contacts-export`: the whole contact book as a file

- **PR:** this one
- **Rules:** 262 (new, commands); the device-host spec's rule 126 (new). No new minor, no client protocol minor or capability.
- **Lane:** desktop (the `mac` namespace), deep-gated as all of that lane is: it reads the contact book.

262. **The whole contact book.** `sylo mac contacts-export` is the one device-host op `contacts_export` (the device-host spec, rule 126), gate `read`, no flag. A Mac that offers the op writes every
     contact as one vCard file, `~/Sylo/contacts.vcf` (replaced by each export), and the result says how many contacts and the path, never what one holds. With no Contacts permission it is
     `needs_permission` with the words `Their Mac lacks the Contacts permission this needs.` and the hint `Only the person can grant it, on the Mac: System Settings, Privacy & Security, Contacts,
     Sylo.`; a Mac that does not list the op is `unavailable`, as for every `mac` action. The file reaches a page through `sylo browser upload --ref <file field> --mac-file "~/Sylo/contacts.vcf"`
     (rule 131), and `--mac-file` is named by the person for that one path when the person's own words for the work ask about their contacts (their brief holds the word `contact` or `contacts`);
     in lab the upload has no gates as before. In lab, the help page of `sylo mac contacts-find` and of `look` tell the model that every bulk contact ask (all contacts, export, sync to another
     account) goes through `contacts-export` and an upload, never through the Contacts window.
