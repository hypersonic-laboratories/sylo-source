# Sites the person never fills: the built-in never-fill list is gone

- **PR:** #3157
- **Rules:** 105 amended in place (the bullet "Sites your Sylo never fills" is now "Sites the person never fills"), and the rules that name it amended in place (the sign-in handler, the sign-in link, the checkout read and the Chrome extension's floor); no new rule number, action, flag or code; no wire change and no client protocol minor or capability
- **Deep-gated:** yes (the payment path reads more pages)

The fixed list of sites your Sylo never filled is removed on the code owner's decision: the banks, brokerages, payment providers, crypto exchanges and password managers of its categories, the social networks that filled only from a device in use, and the identity hosts of Google, Apple and Microsoft that the level alone decided.
Rule 105 now reads: the sites a person never wants filled are kept with their vault on their devices (crypto objects rule 122), and each device refuses them; your Sylo keeps no list of its own, and every other site is a site like any other.

What the server does, in place of the list, is one check: a sign-in request opens only for a page and an offer's frame whose address is `https` with a host.
That check also stands for the look in the person's mail by itself (client protocol rule 739) and for the person's own email typed on an email-only page.
A page of an identity provider is still the person's own to act on (rule 85, `identity-pages.ts`); only the fill refusal that came from the list is gone, so a saved login of such a host can now be offered.

`sylo browser pay` and the checkout read no longer refuse a bank's or a payment provider's page: the read gives a total like any shop's, outside a mode with no gates it still refuses a page that is not `https`, and the payment still asks the person for its approval (rules 85, 107 and 110), unchanged.
`BY_ITSELF_WHYS` keeps `never_fill`, now the word for the person's own list alone.
The sign-in attempt's own stop `never_fill` is gone with the list: a page that is not `https` ends the attempt as `no_way_in`, and `your_never_fill` reads "<site> is on your never-fill list in Vault, so Sylo didn't sign in there."
