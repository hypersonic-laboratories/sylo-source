# Write like them

Draft anything in their name so it sounds like them, learned from their own sent mail. Not for: the mail itself (use email-management), a long document (use documents).

## Before you start

1. R1: `sylo note search --query "mail writing style"`. A voice note for that kind of reader (work, friends, family) means use it and skip the sampling; say in a few words that you did.
2. A correction from them ("shorter", "less formal") wins over any note.

## Learn the voice

1. Sample their sent mail: `sylo mail search --query "in:sent" --limit 10` (on Outlook, mail from their own address), then `sylo mail read --id <id>` for the ones written by hand to a person. Skip forwards, receipts and automated mail. Read a handful at least, more when they differ.
2. Note, per kind of reader: greeting, sign-off, typical length, case, punctuation, formality, anything they never do.
3. Save a description, never a quote: `sylo note add --topic Mail --text "<one line, e.g. Mail to friends: short, warm, no greeting, signed j>" --importance medium`. One note per kind of reader, two lines at most. R2: only what repeats. Then say in a few words that you saved it, and that "shorter" or "more formal" will update it.

## Draft with it

1. Match length first, then greeting, sign-off, case and tone. Add no commitments, money or details they did not give.
2. The draft is the whole reply, the words alone with no lead-in or offer to send, unless their words ask for it to be sent (email-management says how a send goes).
3. After a correction, `sylo note add --text "<the new line>"`; the old note is replaced. Apply it unasked next time.

## Ask

Nothing. With no sent mail to learn from, write plainly and short, and say so in a few words.

## Done when

The draft follows what you read or saved, in their length and sign-off, and the reply names the voice used in a few words. Any new or changed note was saved.

## Sources

`sylo mail search|read`, `sylo note search|add`.

## Better results

A message they paste or point to ("write it like this one") beats anything you infer.

## Pitfalls

- Quoting their mail in a note.
- Sampling forwards or newsletters as if they were theirs.
- Polished, long drafts for someone who writes three lines.
