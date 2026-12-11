# `sylo memory`: a review on request, what the review took out, the list with a refusal for want of room, and a write of the person's own words beside outside content

- **PR:** #4562
- **Rules:** none added; 245 amended in place (one action and one flag more, one refusal that is now an answer, one gate that reads the person's message); no wire change; lab only, as rule 245 is; deep-gated (the person's words in a background call and in the prompt)

Four changes, each where Hermes Agent's memory did something Sylo's did not.

**`sylo memory review`** (write). The review saves what is worth keeping every ten of the person's messages. This asks it to read the conversation since its last pass as soon as it goes quiet, for when they say "remember all of that". Only in a turn their own message started (`not_allowed` anywhere else), nothing with Remember off (`not_allowed`), `unavailable` while the setting can't be read. It is the same review, held to the same day's calls and checks; it answers in fixed words and saves nothing itself.

**`sylo memory show --removed`.** After the lists, what the review took out or rewrote in the last thirty days, each with its day and its list, and how to put one back (`sylo memory write --add`). Never an entry under a topic the person leaves out. A removal the person's own turn made is not kept, so it is not listed.

**No room is an answer, not an error.** A write the list has no room for used to fail with `memory_full` and a hint to read the list first. It now answers, as output, with the same sentence, the list as it stands (less what a topic left out names) and how to retry in one call, so the model can make room without a second read. After three failed tries in a turn it is the terminal `memory_skipped` error as before, with no list. An error still never carries an entry (rule 30); this is output.

**A write beside outside content.** A turn with content from outside in view could only remove. It may now also add, and patch in, words that say only what the person's own message of that turn said: every word that carries the entry's fact is in that message (plain words between them and a plural's ending are free). "Look this up and remember I prefer the aisle" keeps "Prefers aisle seats"; nothing a page or a mail said passes, and one word the message does not hold is enough to refuse (`not_allowed`, with a hint to say the fact as their message said it). A tapped label, a card's answer and a paste are not their message.

Beside the commands, the review itself now reads more, with no change to what a command answers: a reply of your Sylo's is shown to it as context where the reply's turn had nothing from outside in view (so "yes, always" can be read against the question it answered), a message of theirs that holds a link or an email address is read without them where it was left out whole, and up to 1,200 characters of a message are read where 400 were. A fact still rests only on messages of theirs: a reply is never cited, and one from a turn that read a page or a mail is never shown.
