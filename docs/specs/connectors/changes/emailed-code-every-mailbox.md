# The emailed code's look reads Outlook too

- **PR:** #5822
- **Rules:** 35 amended in place; no new rule number, no wire, record or vector change
- **Deep-gated:** yes

**Rule 35.** The look already read "every connection serving `mail`", but only Gmail's were read. It now also reads Outlook's: Microsoft Graph's Inbox and Junk Email (its spam) from the window's start, newest first, at most 25 of the two together, each message read with its `internetMessageHeaders`. Exchange's own `Authentication-Results` header is the message's first of that name, which names no authentication server and opens with its first result; a header in another provider's form vouches for nothing.
