# A computer that stopped sending is dropped, and a send is never left Checking

- **PR:** this change's pull request
- **Rules:** none added or amended; no capability, no minor and no new rule number. Behaviour the edge and the device already share, made bounded.

**Silent computers.** A computer's connection on which the server has heard no frame and no answered ping for 75 seconds (a computer pings every 30 seconds, so two missed pings and a margin) is let go of the way a close is: the computer is listed offline, the calls waiting for it fail, and the connection is closed with 1001, so the computer connects again at its ordinary pace. The server looks when a device syncs, when a call is about to go to the computer (the call is answered `not_connected` at once rather than sent into the silence), and once after a call has gone out. Nothing is stored.

**Unsent words.** A message of a Remote thread that has gone out and has not been taken within 5 seconds says "Not sent", with Retry and Delete, whatever the computer is doing; the app keeps the words and the request key, so Retry goes under the same key and the computer answers from its record, and a block that carries the key still settles the row. While the device has no link to the server the words wait for it and the 5 seconds start over. No frame changes.
