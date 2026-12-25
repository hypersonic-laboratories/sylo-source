# Chats with people stay off this protocol, and the lists act on them

- **PR:** (this PR)
- **Rules:** 1113 amended in place. No new rule number, capability, frame, member or code; the minors stay closed. Text only
- **Deep-gated:** yes

A chat between two people (the chats spec, [`../../chats/v1.md`](../../chats/v1.md)) goes between their devices and the chat's own object. No frame of
this protocol carries one, since a frame needs an awake Sylo and neither person's Sylo has a part in it. The name is close to the capability `chats`
([`chats.md`](chats.md)), which is the list of the person's own chats with their Sylo and is untouched.

What changes is the effect of three frames that exist: a block, a removal and a mute in `contacts_set` also act on the chat with that person, in the
same step.
