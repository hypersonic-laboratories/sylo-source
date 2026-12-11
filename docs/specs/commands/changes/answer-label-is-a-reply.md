# A routine's run that answers with a label in brackets says something

- **PR:** #pending
- **Rules:** 212 (amended in place; no new rule number)

A routine's run that may say nothing (rule 212) read a reply whose words were all inside its first bracket as saying nothing, so a reply that was only an answer label ("(c)", "[2]") was no message. As the client protocol's rule 128 now says (its change `answer-label-is-a-reply`), a reply that opens with an answer label in brackets or marks is words: the run writes and sends it as any reply. Every other reply that says nothing is no message as before. No frame or field changes.
