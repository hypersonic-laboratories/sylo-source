# Groups: closing one, evidence from one, and no record for someone who isn't a contact

- **PR:** (this PR)
- **Rules:** new rules 242 (closing a group) and 243 (evidence from a group), claimed in #498. Rules 182 and 204 amended in place, and the
  Routes and Errors sections. No new error code. The header stays as it is. Text only
- **Deep-gated:** yes (a new edge route the backend calls with a token of its own, and who may read a person record)

The backend's part of groups (the chats spec, 1.1, rules 38 to 53). It still never holds a chat, a message or a group's name.

**Being in a group relates nobody.** The person record is served as before: to the account itself and to a contact (rule 204). A member who isn't
your contact learns of you only what the group's log carries, which is signed: your line statements, your talk cards, when you joined, and the name
you give yourself in the group, which only the group's people can open. The
backend doesn't learn who is in which group, and nobody reads your newest card after leaving a group with you. This is the narrowest rule the
design allows, since the log already carries all a device needs (the chats spec, rule 48).

**A lock-out still reaches a group** with no new read. The edge reads its own account's record, which rule 204 has always served an account, and
tells the group the new statements, so the others leave that person out of the next key set on a signed statement (the chats spec, rule 44).
These line notes go only to members who joined: a person invited and not yet joined doesn't get them (rule 38 there).

**Closing a group** is a fifth review action, `close`, for a report that carries messages from a group. The reviewer names the group they saw, and
the backend refuses it unless one of the report's entries carries that group's messages with at least one from the reported person, whose card it
checked against that person's line: a reporter can't switch the group while the reviewer reads, nor get a group closed on their own words or a card
they made up. A person with no line at the backend can't have a group closed this way; the reviewer escalates. The backend tells the edge with a token of its own, as for a
purge, and asks again until the group is closed. Nothing opens it again in this version.

**Evidence from a group** carries the reporter's and the reported person's messages alone. The backend can't tell who is in a group, so it refuses
a message of anyone else. Other members never agreed to have their words read by our team.

**Handing on before a deletion** is the app's (the chats spec, rule 47): it signs a new admin in each group where the person is the only one,
before it asks for the deletion. The backend checks nothing of it, and nothing in a group holds up a deletion.

**Order.** The backend goes out before the edge and the review page that use these. Migration: one column for the group to close on a person
report's resolution, written with PR 19.
