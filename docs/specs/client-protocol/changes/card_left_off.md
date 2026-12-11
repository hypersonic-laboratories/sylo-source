# A reply's card says who it left off

- **PR:** #2275
- **Rules:** 748 (amended in place; no new rule number, no client protocol minor); commands spec rule 72 (a reply's card)

Capability `card_left_off`. An open approval card for a reply (`sylo mail send --reply`, edit card) may carry `leftOff`, a list of 1 to 40 plain addresses. The server fills such a card's To and Cc as a mail client's Reply All would, from the mail provider's headers on the message answered, and leaves off any address the model added that is neither on that thread nor named by the person in their own words (in practice, an address only the original email's text mentions). `leftOff` names those addresses. It is not a member of the signed action object, so a device shows it and never signs it: "Left off: x@y" under the recipients, with one tap that sends a `revise` with the address added to Cc. A revised card keeps `leftOff` without the addresses now on the card. Only an open card carries it, and a connection that did not say `card_left_off` in its `hello` is sent the card without it.

A known choice, not a gap: anyone who writes into a thread becomes one of its people for Reply All, as in any mail client. An outside sender who emails into a thread is prefilled on the reply's card; the person still checks the card, and a send still goes only when they asked for it (rule 72).
