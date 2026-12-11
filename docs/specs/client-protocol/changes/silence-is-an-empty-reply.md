# A reply says nothing only when it is empty, never by its words

- **PR:** #pending
- **Rules:** 128 (amended in place; no new rule number, no wire change, no capability, no client protocol minor)

Where a reply that says nothing is no message (rule 128 and the places that read it: a reaction turn, a turn whose first line went out, a follow-up, a quiet routine run, the step a check sent back), the server read the reply's words against a list: a stock word ("Nothing.", "None", "No reply"), a line that only says there is nothing to add, reply, say or send, words wholly in brackets, a lone capitals token such as `SILENT`, or a reply with no letter or digit. A model's real answer that was one of those words, such as "Nothing." after a search of the notes that found nothing, was dropped, and the turn ended with the notice that it lost its thread. A reply now says nothing only when it is empty or white space: it is read by emptiness and never by its words, and every other reply is delivered as the model wrote it. The turn's prompt no longer offers "Nothing to add." as a last line; a turn with nothing new to say writes no text. No frame or field changes.
