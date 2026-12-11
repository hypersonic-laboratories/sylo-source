# `contacts_export`: every contact as one vCard file

- **PR:** this one
- **Rules:** 126 (new, device host); no new minor, no wire frame, no client protocol minor or capability. Commands rule 262 uses it.
- **Lane:** desktop (the hands), deep-gated: it reads the contact book and writes a file in the person's home folder.

The Mac's `contacts_find` finds up to 10 contacts by name and cannot give the book. `contacts_export` takes no argument, reads every contact through the system's contact store and writes
them as one vCard file at a path the host chooses (`~/Sylo/contacts.vcf`, replaced by each export), so a run can upload the file to another service in one step. Its result says how many and
where, never what a contact holds. It needs the same Contacts permission as `contacts_find` and answers `needs_permission` with `contacts` without it. Mac only.
