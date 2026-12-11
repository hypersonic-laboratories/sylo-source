# A device refuses only the person's own never-fill sites

- **PR:** #3157
- **Rules:** 593 and 739 amended in place (the condition "not a site on the never-fill list" and the social-network condition are gone; the person's own `never-fill` items stay); no new capability, no new minor, no wire change (the client minors stop at 1.273)
- **Deep-gated:** yes (the Vault)

Our own list of sites never filled (the commands spec, rule 105, now "Sites the person never fills") is removed, so a device answers a sign-in request by itself for any site its vault has a login for, except a site a `never-fill` item of the person's own vault names (crypto objects rules 122 and 181).
Rule 593's by-itself answer no longer asks whether `origin` or `top` is on a list of ours; rule 739's `signin_clear` is said when the device's list of the person's own never-fill items is known and names neither site, and its `signin_hold` `never_fill` is the word for a site on that list alone.
A device keeps, offers and seals a login for a bank, a brokerage, a payment provider, an exchange, a password manager, a social network or an identity provider's host like for any other site.
The server's look in the person's mail by itself needs only that `origin` and `top` are one registrable domain and `https`; it is not made for a site a device's `signin_hold` `never_fill` names.
