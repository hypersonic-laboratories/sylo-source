# A browser's Connect card connects there

- **PR:** #5761
- **Rules:** 293 and 294 amended in place; no new rule number, no wire change, no capability

Rule 293 said a companion has no connect flow, so Chat's `Connect` card in a browser told the person to connect from a phone and drew no tap. Since
rules 1039 and 1040 a browser's companion connects an account for reading, and Settings → Connectors there does. The card now draws the same taps on
a companion as on any device: its connect opens the browser's own connect sheet, which offers reading and says how to let your Sylo do more.

Rule 294's `Connect("email")` card, offered again once the device has read its accounts and holds no mailbox, goes by the accounts your Sylo lists
for a browser (rule 1039) as it does by a device's own, instead of keeping to the marker's outcome on a companion.
