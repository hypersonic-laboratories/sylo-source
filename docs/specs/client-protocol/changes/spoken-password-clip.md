# A voice message a password was said in keeps no recording

- **PR:** #6367
- **Rules:** 536 (amended in place; no new rule number, no wire change, no capability, no client protocol minor)

A password said in a voice message was cut out of its words before the message was kept, and the sealed clip beside it still held the audio, which any of the person's devices could play. Such a message is now made without `clip`, as one past the clip cap already is: it is heard, sent and answered as before, with the cut words as its `text`, and every client shows it as a spoken message with no play button. The clip is never written, so there is nothing to remove from a device or the store. It is so for every password the server cuts out, one told only by its place in the sentence included. A clip kept before this change stays until its message is deleted. The line under such a message is now "The recording wasn't kept. Your words were sent.", true of both causes.
