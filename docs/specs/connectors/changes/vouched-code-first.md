# An emailed code the provider vouches for is taken before a newer one it doesn't

- **PR:** #6396
- **Rules:** 34 amended in place, and what rule 35 and the client protocol's rule 739 say of it; no new rule number, no wire, record or vector change
- **Deep-gated:** yes

**Rule 34.** Of the messages from the site in the look's window, the newest holding one code was taken, whatever its provider's own `Authentication-Results` header said. Anyone can write a site's name in a `From` header, so a later mail that only said it was from the site took the place of the site's own, and the sign-in failed on its code. Now a message the provider vouches for (`dmarc=pass`, or `dkim=pass` under the site: rule 35's own test for spam) goes first.

This holds for messages read in one look: a forged one read before the site's own arrives is still taken.

Nothing is refused that was taken before: with no vouched-for message that holds a code, the newest of the rest is taken as it was.
