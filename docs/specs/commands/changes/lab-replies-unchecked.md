# In lab, no check reads, rewrites or sends back a reply, and a task ends when it ends itself

- **PR:** this change
- **Rules:** none claimed. It changes what lab does where the loop reads a reply's words; no new flag, no wire change, no client protocol minor or capability

In lab (and so the modes spread from it, and any way that does without reply checks and does not name the claim check), a chat turn's reply and a task's closing reply stand as the model wrote them. Nothing reads them to hold, rewrite or send them back:

- the claim check (a reply that tells of something made or sent that no command shows is not held, taken back or sent back for a step that reads only), including the one that reads a task's reply beside the acts of the request's other tasks;
- the outcome check at a task's end (done, blocked, continue or wait), with the page it read; a task ends when it ends itself;
- the ask after a turn that ran no command, the guard on a reply that says a fact or a watch is kept with nothing written, and the ask after a turn whether its reply promised to keep watching;
- the cut of an optional offer a closing reply ends on;
- the one send-back of a travel task whose answer holds no list, in any way that does without reply checks.

A watch's reply claim is no longer cut in a task, and the edge's wait to open a watch's card until the task's first look, which keyed on the same flag, no longer applies: a watch's card opens at intake. A status answer is still held for its facts check (sentence cap, a denied send), which is not part of this change. A reply is still written through the one reply boundary (plain links and dashes) and still carries the lines code adds after it (a note's receipt, an offer's line). The default mode reads every one of these as before, and a mode that sets the claim, outcome or doing flags still gets them. The prompt's plain lines that tell the model to claim only what its commands did stay, as advice.
